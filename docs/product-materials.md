# 상품 상세 정보 전처리

워크벤치: http://localhost:8010/workbench#materials

## 구현 흐름

상품 API 내보내기 → HTML 본문·이미지 블록 → 로컬 상세 이미지 OCR → 항목별 후보 추출·대조 → 수동 확인/제외 → 표준 상품 사실 JSON.

아임우드 ZIP의 `products.json`은 원상품 52개 목록이다. 개별 채널 파일 98개를 각각 다른 상품으로 세지 않는다. 상품 연결에는 `binding.originProductNo`를 사용하고 P003 등은 내보내기 내 선택값으로만 사용한다.

- 내보내기의 `detail.text`·`detail.blocks`는 이미 HTML을 파싱한 결과다. 원본 HTML을 다시 파싱했다고 표시하지 않는다.
- 원본 `detailContent`가 제공되면 `material_parser.py`로 같은 블록 형식으로 변환한다.
- 다운로드된 상세 이미지만 읽는다. 서버가 임의 URL을 요청하는 기능은 추가하지 않았다.
- 본문과 이미지의 표현을 규칙에 따라 정규화하고 대조한다. 현재 항목은 소재, 규격, 제작 기간, 배송 안내, 각인·맞춤 제작이다.
- OCR 신뢰도 미달 값은 후보로 남긴다. 단위 없는 규격에 mm 등 단위를 임의로 붙이지 않는다.
- 일치 여부가 사실 정확성을 보장하지 않으므로, 상세 정보는 검토한 후보만 최종 데이터에 넣는다. 수동 확인 출처는 `workbench_manual`로 기록한다.
- 상품명·판매가는 수집 당시 API 내보내기 값으로 고정한다. 현재 파일을 다시 읽어 과거 값을 바꾸지 않는다.
- API/본문 출처, OCR 이미지·좌표·원문·신뢰도, 정책 버전·해시, 적용된 확인 기록, 이미지 처리 범위를 보존한다.

## 기존 코드 활용

팀원이 제공한 `cmo-main.zip`의 `decision_agent/material_content.py`에 있는 `TextOnly`·`clean` 로직을 바탕으로 `material_parser.py`를 구성했다. 스크립트·스타일·임베드 내용 제외, Unicode 정리, 연락처·이메일 제거를 유지하고, 줄과 텍스트·이미지 블록 순서를 보존하도록 확장했다. 의존 모듈을 포함한 팀원 프로젝트 전체를 가져오지는 않았다.

기존 `html_content.py`와 상품·주문·광고 Context API는 유지한다. 새 상품 사실 규격은 주문·광고 분석 Context와 분리되어 있으며, 실제 상품 식별값과 근거 규격을 맞춘 뒤 연결할 자료다. 데모 상품 ID 1001과 실제 아임우드 상품을 자동으로 연결하지 않는다.

## OCR 실행

현재 어댑터는 macOS Apple Vision의 `VNRecognizeTextRequest`를 사용한다. 한국어·영어, accurate 모드로 실행하며 긴 이미지는 겹치는 구간으로 나눈다. OCR은 외부 API에 이미지를 전송하지 않는다.

Apple 공식 문서: https://developer.apple.com/documentation/vision/vnrecognizetextrequest

Swift 컴파일러와 macOS Vision이 필요하다. 최초 실행에서 프로젝트의 Swift helper를 컴파일한다. OCR 결과는 이미지 SHA-256과 엔진 버전으로 캐시한다. Python의 `NativeVisionOCR.recognize()` 인터페이스를 교체하면 다른 OCR 엔진도 연결할 수 있다.

제한된 실행 환경에서는 Vision 이미지 버퍼 생성이 실패할 수 있다. 이미지별 실패를 표시하며 전체 실패를 성공으로 처리하지 않는다. 일반 로컬 uvicorn 실행에서 실제 표본의 14개 상세 이미지 처리를 확인했다.

## API

| 경로 | 역할 |
|---|---|
| `GET /materials/products` | 원상품 목록 |
| `GET /materials/products/{ref}` | 본문 블록·상세 이미지·정책·최근 작업 |
| `POST /materials/products/{ref}/prepare` | 선택한 상세 이미지의 OCR·대조 작업 시작 |
| `GET /materials/jobs/{job_id}` | 진행률·OCR·후보·검토·최종 자료 조회 |
| `POST /materials/jobs/{job_id}/review` | 후보 확인 또는 항목 제외 |
| `GET /materials/jobs/{job_id}/facts` | 표준 상품 정보 JSON |
| `GET /materials/schema` | 표준 상품 정보 JSON Schema |
| `POST /materials/parse-html` | 원본 HTML 파서 검사 |

추출 항목·키워드·별칭·신뢰도 기준은 `config/product-facts.v1.json`에서 관리한다. 수치 단위 처리 등 추출 유형별 로직은 `product_facts.py`에서 관리한다. 전체 상품 사실 규격은 `material_contract.py`에 정의한다.

## 저장

- `var/materials/jobs`: 단계별 작업 기록과 수동 검토 이력
- `var/materials/ocr`: OCR 캐시
- `var/materials/images`: 처리에 사용한 로컬 이미지
- `var/materials/artifacts`: 표준 상품 정보 버전

작업·자료는 로컬 JSON 파일로 저장하며 SQL 테이블을 새로 만들지 않았다. `var/`는 Git에서 제외된다. 실제 상품 자료·OCR 원문을 공개 저장소에 넣지 않는다.

## 검증 범위

파서의 숨김 내용 제외·블록 순서·연락처 처리, cm/mm 대조, 불일치·저신뢰도·단위 미확인 처리, 검토 전 후보 제외, 잘못된 후보 ID와 이미지 경로 거부, 버전·근거·캐시 저장, OCR 실패 표시, 수집 당시 상품 기본값 유지, API 연결을 테스트한다. 실물 정보를 모두 정확하게 읽거나 옵션별 의미를 자동 해석하는 모델까지 구현한 것은 아니다.
