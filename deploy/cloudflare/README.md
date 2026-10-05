# Cloudflare 배포

공개 화면·인증 Worker와 내부 API Worker를 분리하고, 기록은 D1에 저장합니다. 내부 API에는 공개 주소가 없으며 화면 Worker의 Service Binding으로 호출합니다. 서버는 Mac과 무관하게 실행됩니다.

- 주소: https://cmo-agent-workbench.jip-search.workers.dev
- 공개 Worker: `cmo-agent-workbench`
- 내부 API Worker: `cmo-agent-workbench-api` (JavaScript)
- DB: `cmo-workbench` (D1)
- 모델: Gemini 데모. 내부 API Worker에서 호출하고 공통 출력 검증 후 D1에 저장.
- OCR: Tesseract.js 한국어·영어. 접속한 브라우저에서 처리하고 D1에 결과 저장.

기존 Python API의 계산 코드는 유지합니다. 배포할 때 Python으로 지표·기간별 집계를 생성하고, 클라우드 API는 고정된 분석 자료에 판매자 조건을 반영해 입력을 구성합니다. Cloudflare 무료 CPU 한도에 맞추기 위한 구성입니다. `as_of`는 배포 자료의 날짜만 허용합니다. 입력 자료·정책을 변경하면 다시 빌드·배포해야 합니다.

OCR 처리 중에는 브라우저 탭이 열려 있어야 합니다. 중단한 작업은 저장된 이미지 이후부터 이어서 실행할 수 있습니다. OCR 문구는 추출 후보로 두고, 수동 확인한 항목만 상품 사실 자료에 추가합니다. 기존 로컬 Apple Vision OCR과 엔진이 달라 인식 결과가 동일하지 않을 수 있습니다.

## 준비와 재배포

Python 3.11 이상과 Node.js 22 이상을 사용합니다. 프로젝트 루트에서:

```sh
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
cd deploy/cloudflare
npm ci
cd ../..
CMO_PRODUCT_EXPORT=/absolute/path/products.zip .venv/bin/python scripts/build_cloudflare.py
cd deploy/cloudflare
node build-validators.mjs
npm test
```

상품 ZIP, 생성된 배포 자산, 기존 로컬 DB는 Git에 포함하지 않습니다. 상품 ZIP이 없으면 목 입력·출력 화면만 구성되므로 상품 전처리 화면을 유지하려면 같은 상품 ZIP을 지정합니다. 검증기는 Python의 DTO JSON Schema에서 생성합니다. 도메인·출력 정책을 바꾸면 빌드와 테스트도 다시 실행합니다.

처음 사용하는 Cloudflare 계정에서는 `wrangler login` 후 설정 파일의 D1 이름·ID를 해당 계정의 DB로 지정하고 마이그레이션을 적용합니다. 현재 계정에는 DB와 Secret이 설정돼 있습니다.

```sh
node node_modules/wrangler/bin/wrangler.js d1 migrations apply cmo-workbench --remote --config wrangler.jsonc
node node_modules/wrangler/bin/wrangler.js deploy --config wrangler.jsonc
node node_modules/wrangler/bin/wrangler.js deploy --config wrangler.gateway.jsonc
```

현재 Secret은 재배포 시 유지됩니다. 최초 Secret 설정·변경에만 `--secrets-file ../../var/deploy/cloudflare-secrets.json`을 사용합니다. 파일 형식은 `{"WORKBENCH_PASSWORD":"충분히 긴 임의 접속 코드"}`입니다. 접속 코드는 로컬 `var/deploy/접속안내.txt`에 있습니다. 코드·API 키를 README나 Git에 붙여 넣지 않습니다.

`--config`를 생략하지 않습니다. 상위 폴더의 별도 배포 설정과 구분하기 위한 옵션입니다.

배포 후 프로젝트 루트에서:

```sh
CMO_DEPLOY_URL=https://cmo-agent-workbench.jip-search.workers.dev .venv/bin/python scripts/check_cloudflare.py --live-model
```

이 검사는 실제 D1에 검증용 생성 기록을 추가합니다. 인증, 상품 목록, 입력 구성, 생성·출력 검사, 저장 후 재조회, 이미지와 ERD 경로를 확인합니다. 브라우저 OCR·수동 확인은 화면에서 추가 확인합니다.

## 저장과 범위

D1에는 입력 Context, 생성 결과, 호출 시도, 상품 전처리 작업, 검토한 상품 정보 버전을 저장합니다. 재배포해도 기존 기록을 지우지 않습니다. 기존 Mac의 SQLite 및 OCR 기록은 자동으로 옮기지 않습니다.

네이버 실시간 수집, 판매자 실행·마케팅 성과 추적은 아직 연결하지 않았습니다. Gemini 호출·출력 검증·재작성·생성 기록 저장은 연결합니다. 주문·광고 화면은 합성 목 자료이며, 상품 전처리 화면에는 아임우드 내보내기 자료를 사용합니다. 원본 ZIP·API 키·로컬 DB를 업로드하지 않습니다.

접속 코드로 8시간 세션을 발급하며 화면·API·상품 이미지 모두 인증 뒤 접근합니다. Cookie는 Secure·HttpOnly·SameSiteStrict로 설정합니다. 외부 원본 페이지로 이미지 요청을 보내지 않고 배포한 이미지 파일을 사용합니다.

## 무료 한도

Workers Free: 하루 100,000 요청, 호출당 CPU 10ms. D1 Free: 하루 읽기 5,000,000행·쓰기 100,000행, 총 저장 5GB. 정적 파일은 파일당 25MiB, 최대 20,000개입니다. 무료 한도를 넘으면 요청이 실패할 수 있습니다. Cloudflare 유료 플랜은 사용하지 않습니다. Gemini는 사용자가 확인한 Free tier 프로젝트의 키로 연결하며, 무료 호출 한도를 넘으면 생성이 실패할 수 있습니다. Google 프로젝트의 요금제를 변경하면 같은 키의 호출이 과금될 수 있습니다.

- [Workers 요금·무료 한도](https://developers.cloudflare.com/workers/platform/pricing/)
- [D1 요금](https://developers.cloudflare.com/d1/platform/pricing/)
- [정적 파일 한도](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

## Gemini 설정과 목 모드 전환

`wrangler.jsonc`의 `CMO_LLM_PROVIDER`, `CMO_LLM_MODEL`로 모델을 선택합니다. API Worker에만 `GEMINI_API_KEY` Secret을 설정합니다. 접속 코드는 화면 Worker의 별도 Secret입니다.

```sh
node node_modules/wrangler/bin/wrangler.js secret bulk ../../var/deploy/gemini-secrets.json --config wrangler.jsonc
node node_modules/wrangler/bin/wrangler.js deploy --config wrangler.jsonc
```

키 파일 형식은 `{"GEMINI_API_KEY":"발급한 키"}`이며 `var/`는 Git에서 제외합니다. API 키나 접속 코드가 포함된 파일은 공개 자산에 복사하지 않습니다. 재배포 시 Secret이 유지됩니다. 목 응답으로 전환하려면 provider를 `mock`으로 바꾸고 API Worker를 재배포합니다. 호출 오류에서 자동으로 목 모드로 전환하지 않습니다.

실제 모델 검사에는 `--live-model`을 명시합니다. 한 요청은 검증 재작성까지 최대 두 번의 모델 호출이 발생할 수 있습니다. 무료 한도 오류(429), 인증 오류, 응답 중단은 DB에 실패로 저장하며 사용자가 결과와 시도를 확인할 수 있습니다.
