'use strict';
window.runBrowserOCR = async function(job, images, receive, progress) {
  if (!window.Tesseract) await new Promise((resolve,reject)=> {
    const script=document.createElement('script');script.src='/ocr-assets/tesseract.min.js';
    script.onload=resolve;script.onerror=()=>reject(Error('OCR 엔진을 불러오지 못했습니다. 다시 실행해 주세요.'));document.head.append(script);
  });
  const worker=await Tesseract.createWorker('kor+eng',1,{
    workerPath:'/ocr-assets/worker.min.js',corePath:'/ocr-assets/core',langPath:'/ocr-assets/lang',gzip:true,workerBlobURL:false,
    logger:m=>progress(m.status+(m.progress!=null?' · '+Math.round(m.progress*100)+'%':''))
  });
  try {
    const completed=new Set(job.images.map(i=>i.image_id));
    for (const image of images.filter(i=>job.coverage.selected_image_ids.includes(i.image_id)&&!completed.has(i.image_id))) {
      let result,bitmap;
      try {
        progress('상세 이미지 불러오는 중');
        const response=await fetch(image.preview_url);if(!response.ok)throw Error('이미지 조회 실패: '+response.status);
        bitmap=await createImageBitmap(await response.blob());
        const scale=Math.min(1,1600/bitmap.width),width=Math.round(bitmap.width*scale),height=Math.round(bitmap.height*scale);
        if(height>100000)throw Error('이미지가 너무 깁니다.');
        const lines=[];let index=0;
        for(let y=0;y<height;y+=1650){
          const h=Math.min(1800,height-y);const canvas=document.createElement('canvas');canvas.width=width;canvas.height=h;
          canvas.getContext('2d').drawImage(bitmap,0,y/scale,bitmap.width,h/scale,0,0,width,h);
          progress('이미지 구간 '+(++index)+' 인식 중');
          const {data}=await worker.recognize(canvas,{}, {blocks:true});
          for(const block of data.blocks||[])for(const paragraph of block.paragraphs||[])for(const line of paragraph.lines||[]){
            const text=line.text.trim();if(!text)continue;
            const box=[line.bbox.x0/scale,(line.bbox.y0+y)/scale,line.bbox.x1/scale,(line.bbox.y1+y)/scale];
            if(lines.some(l=>l.text===text&&Math.abs(l.box[1]-box[1])<35/scale))continue;
            lines.push({text:text.slice(0,2000),confidence:Math.max(0,Math.min(1,line.confidence/100)),box});
          }
        }
        if(lines.length>1500)throw Error('인식 문구가 너무 많습니다.');
        result={image_id:image.image_id,status:'completed',width:bitmap.width,height:bitmap.height,lines};
      }catch(e){result={image_id:image.image_id,status:'failed',lines:[],error:String(e.message).slice(0,300)};}
      finally{bitmap?.close();}
      // A failed save must leave the job resumable, rather than silently skipping this image.
      job=await receive(result);
    }
    return job;
  }finally{await worker.terminate();}
};
