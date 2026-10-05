import Foundation
import Vision
import ImageIO
import CoreGraphics

struct OCRLine: Codable {
    let text: String
    let confidence: Float
    let box: [Double]
}
struct ImageResult: Codable {
    let path: String
    let status: String
    let width: Int?
    let height: Int?
    let lines: [OCRLine]
    let error: String?
}
let input = FileHandle.standardInput.readDataToEndOfFile()
let paths = try JSONDecoder().decode([String].self, from: input)
var outputs: [ImageResult] = []
for path in paths {
    autoreleasepool {
        do {
            guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
                  let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
                throw NSError(domain:"CMO.OCR", code:1, userInfo:[NSLocalizedDescriptionKey:"이미지 디코딩 실패"])
            }
            if image.width * image.height > 80_000_000 {throw NSError(domain:"CMO.OCR",code:2,userInfo:[NSLocalizedDescriptionKey:"이미지 픽셀 제한 초과"])}
            var lines: [OCRLine] = []
            var seen = Set<String>()
            let tileHeight = 1800
            let step = 1650
            for top in stride(from:0,to:image.height,by:step) {
                let h = min(tileHeight,image.height-top)
                guard let tile = image.cropping(to:CGRect(x:0,y:top,width:image.width,height:h)) else {continue}
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                let supported = try request.supportedRecognitionLanguages()
                request.recognitionLanguages = ["ko-KR", "en-US"].filter { supported.contains($0) }
                request.usesLanguageCorrection = true
                request.automaticallyDetectsLanguage = true
                try VNImageRequestHandler(cgImage:tile,options:[:]).perform([request])
                for observation in request.results ?? [] {
                    guard let candidate = observation.topCandidates(1).first else {continue}
                    let b = observation.boundingBox
                    let y = Double(top) + (1-b.origin.y-b.height)*Double(h)
                    let box = [Double(b.origin.x)*Double(image.width), y, Double(b.width)*Double(image.width),Double(b.height)*Double(h)]
                    // Overlapping tiles may read the same line. Position separates repeated text elsewhere.
                    let key = candidate.string + "|" + String(Int((y+box[3]/2)/12))
                    if seen.insert(key).inserted {lines.append(OCRLine(text:candidate.string,confidence:candidate.confidence,box:box))}
                }
                if top+h >= image.height {break}
            }
            lines.sort { abs($0.box[1]-$1.box[1]) > 8 ? $0.box[1] < $1.box[1] : $0.box[0] < $1.box[0] }
            outputs.append(ImageResult(path:path,status:"completed",width:image.width,height:image.height,lines:lines,error:nil))
        } catch {
            outputs.append(ImageResult(path:path,status:"failed",width:nil,height:nil,lines:[],error:error.localizedDescription))
        }
    }
}
let result = try JSONEncoder().encode(outputs)
FileHandle.standardOutput.write(result)
