# Cloudflare 배포

공개 화면·인증 Worker와 내부 API Worker를 분리하고, 기록은 D1에 저장합니다. 내부 API에는 공개 주소가 없으며 화면 Worker의 Service Binding으로 호출합니다. 서버는 Mac과 무관하게 실행됩니다.

- 주소: https://cmo-agent-workbench.jip-search.workers.dev
- 공개 Worker: `cmo-agent-workbench`
- 내부 API Worker: `cmo-agent-workbench-api` (JavaScript)
- DB: `cmo-workbench` (D1)
- OpenAI 모델: `gpt-6.1-sol`. 글 작성·독립 검토·질문 근거 선택·Action 비교·페르소나 평가에 같은 모델을 사용합니다. 공통 기본값은 `config/openai-runtime.v1.json`에서 관리하며, 기존 출력 검증 후 D1에 저장합니다. 자동 상품 패턴·이미지 분석은 명시적으로 지정한 Gemini 모델을 유지합니다.
- OCR: Tesseract.js 한국어·영어. 접속한 브라우저에서 처리하고 D1에 결과 저장.

`/workbench`에서 최신 수집본의 Top3·Case·Action 후보와 Jev·GPT 비교 결과를 조회합니다. `/content/lab`은 A·B·C·C+·D 지침 편집·문안 생성·페르소나 평가·실행 이력을 제공합니다. `/workbench/content-experiments`의 이전 실험 보고서는 로컬 자료가 있는 빌드에서 포함됩니다. 게이트웨이의 접속 코드가 화면과 API에 적용됩니다.

## 팀 개발 환경

로컬 화면은 [루트 README](../../README.md#팀-개발-시작)의 합성 데이터 준비 절차로 실행합니다. 각 Worker의 설정은 예시 파일을 복사해 만듭니다.

```sh
cp wrangler.example.jsonc wrangler.jsonc
cp wrangler.gateway.example.jsonc wrangler.gateway.jsonc
cp wrangler.mvp-v2.example.jsonc wrangler.mvp-v2.jsonc
cp wrangler.kakao-pilot.example.jsonc wrangler.kakao-pilot.jsonc
cp wrangler.collector-archive.example.jsonc wrangler.collector-archive.jsonc
```

| 서비스 | 사용하는 저장소 | 자격 증명·연결 |
|---|---|---|
| gateway | 정적 자산 | WORKBENCH_PASSWORD, MVP_V2_SERVICE_KEY, API·MVP_V2_API 서비스 |
| 내부 API | DB, COLLECTOR_ARCHIVE | OPENAI_API_KEY, CMO_TRACKING_SECRET, COLLECTOR_SYNC_TOKEN. 패턴·이미지 분석 사용 시 GEMINI_API_KEY |
| MVP ver2 API | 수집 DB, WORKBENCH_RUNS | MVP_V2_SERVICE_KEY, OPENAI_API_KEY, OPENCODE_API_KEY |
| 카카오 Skill | 수집 DB, 별도 PILOT_DB, 콘텐츠 큐 | KAKAO_SKILL_TOKEN, KAKAO_BOT_ID, KAKAO_PILOT_USER_HASH, 선택적 KAKAO_PILOT_TEST_USER_HASH, CONTENT_API 서비스 |

DB 이름·ID와 서비스 바인딩은 환경별 설정 파일에, 키와 토큰은 Worker Secret에 넣습니다. gateway와 MVP ver2 API의 MVP_V2_SERVICE_KEY는 같아야 합니다. 카카오 작성·검토는 CONTENT_API의 OpenAI 키와 추적 링크 설정을 사용합니다.

### 빈 DB 초기화

먼저 설정 파일의 각 바인딩이 개발용 DB를 가리키는지 확인합니다. 아래 명령은 로컬 D1을 준비합니다.

```sh
node node_modules/wrangler/bin/wrangler.js d1 migrations apply DB --local --config wrangler.jsonc
node node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config wrangler.mvp-v2.jsonc --file mvp-v2-forecast.sql
node node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config wrangler.mvp-v2.jsonc --file chat-pilot.sql
node node_modules/wrangler/bin/wrangler.js d1 execute WORKBENCH_RUNS --local --config wrangler.mvp-v2.jsonc --file content-lab.sql
node node_modules/wrangler/bin/wrangler.js d1 execute WORKBENCH_RUNS --local --config wrangler.mvp-v2.jsonc --file content-lab-persona.sql
node node_modules/wrangler/bin/wrangler.js d1 execute WORKBENCH_RUNS --local --config wrangler.mvp-v2.jsonc --file mvp-v2-compare.sql
node node_modules/wrangler/bin/wrangler.js d1 execute PILOT_DB --local --config wrangler.kakao-pilot.jsonc --file chat-pilot.sql
node node_modules/wrangler/bin/wrangler.js d1 execute PILOT_DB --local --config wrangler.kakao-pilot.jsonc --file kakao-pilot.sql
node node_modules/wrangler/bin/wrangler.js d1 execute COLLECTOR_ARCHIVE --local --config wrangler.jsonc --file collector-archive.sql
```

원격 환경에 적용할 때는 대상 DB를 확인하고 `--local`을 `--remote`로 바꿉니다.

수집 DB에는 collector가 게시한 스냅샷이 있어야 합니다. 새 DB는 스키마만 생성되므로 먼저 합성 로컬 화면에서 기능을 개발하고, 실데이터 연결은 [수집 서버 문서](../collector/README.md)를 따릅니다. 공개 자산 → 검증기 생성 → DB 초기화 → 내부 API·MVP ver2 API → gateway → 카카오 Skill 순서로 배포합니다. 카카오 관리자센터의 Callback 설정은 [별도 안내](../../docs/kakao-pilot.md#초안-자동-전달)를 따릅니다.

내부 `cmo-mvp-v2-api`의 `DB`는 상품 수집본과 기존 비교 결과를 읽고, `WORKBENCH_RUNS`에 새 콘텐츠 실행·페르소나 평가·모델 비교 결과를 저장합니다. 워크벤치 자산만 갱신할 때는 프로젝트 루트에서 `.venv/bin/python scripts/build_workbench_assets.py`를 실행합니다. 이전 실험 보고서까지 포함할 때는 `--require-report`로 원본 파일이 있는지 확인합니다.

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

네이버 수집 서버가 게시한 스냅샷에서 상품·주문·검증 광고 지표를 읽습니다. 판매자 적용·의견은 카카오 전용 DB, 콘텐츠 게시·추적 링크·클릭은 내부 API의 저장 경로에서 관리합니다. 새 환경에서는 합성 자료로 시작하고 실데이터 수집·배포는 환경별로 연결합니다.

접속 코드로 8시간 세션을 발급하며 화면·API·상품 이미지 모두 인증 뒤 접근합니다. `/mvp-v2`는 같은 코드를 받는 전용 로그인 화면과 MVP 범위의 별도 세션을 사용합니다. MVP 세션으로 워크벤치·관리자에 접근할 수 없습니다. Cookie는 Secure·HttpOnly·SameSiteStrict로 설정합니다. 외부 원본 페이지로 이미지 요청을 보내지 않고 배포한 이미지 파일을 사용합니다.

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

실제 모델 검사에는 `--live-model`을 명시합니다. 출력 검증 후 재작성은 최대 한 번입니다. Cloudflare 호출 중 일시 서비스 오류(502·503·504)는 2초·4초에 무작위 지연을 더해 최대 두 번 재시도합니다. 동일한 입력을 유지하며, 각 재시도 오류·대기 시간을 D1의 호출 시도 내 `transport_retries`에 별도로 저장합니다. 서비스 재시도는 출력 재작성 횟수에 포함하지 않습니다. 검증 재작성까지 모두 발생하면 최대 여섯 번의 HTTP 호출이 가능하고, 한 생성 단계의 서비스 재시도 포함 대기·호출 시간은 최대 60초입니다.

무료 한도 오류(429), 인증 오류, 타임아웃·응답 중단은 자동 재시도하지 않습니다. 재시도 후에도 서비스가 응답하지 않으면 DB에 실패로 저장하고 잠시 후 다시 실행하도록 안내합니다. Google 측 서비스 장애 자체를 복구하는 기능은 아닙니다.

실행 기록 기능 추가 시 `wrangler d1 migrations apply cmo-workbench --remote --config wrangler.jsonc`로 0002 마이그레이션을 적용한 뒤 API → 게이트웨이 순서로 배포합니다. 기존 생성 기록은 유지합니다. `/mvp`도 워크벤치와 동일한 접속 코드 세션으로 보호됩니다. 상품·판매분석 데이터는 인증된 API에서만 제공하고 Git에 원자료를 포함하지 않습니다.

### 모델 호출 실패 처리

배포 기본 모델은 `gemini-3.5-flash-lite`, 대체 모델은 `gemini-3.1-flash-lite`입니다. 기본 모델에 대한 503이 재시도 후에도 지속되면 같은 입력·스키마로 대체 모델을 한 번 호출합니다. 모델 응답을 얻는 한 시도당 호출은 최대 네 번, 전체 시간 한도는 60초입니다. 출력 검사 재작성은 별도 시도로 기록합니다. 429·인증 오류·출력 검사 실패에는 모델 전환을 적용하지 않습니다. 실제 사용한 모델은 생성 및 시도 기록에, 전환 경로는 `transport_retries`에 저장합니다. 두 모델 모두 호출되지 않으면 실패 상태로 남기며 목 응답으로 대체하지 않습니다.

MVP의 모델 호출 실패 화면에서는 저장된 Context로 바로 재시도할 수 있습니다. 운영 조건을 다시 입력할 필요가 없습니다.
## Gemini 서버 호출 위치와 거절 사유

백엔드 `wrangler.jsonc`의 `placement.region`은 `aws:ap-northeast-1`로 설정한다. Cloudflare 기본 실행 경로에서 Gemini가 `400 FAILED_PRECONDITION / User location is not supported for the API use.`를 반환한 사례가 있었으며, 도쿄 인근 배치 설정 후 동일 목 입력으로 생성·검증·저장을 확인했다. Placement는 인근 데이터센터를 선택하는 힌트이며 특정 IP나 국가를 보장하는 기능은 아니다. AWS 서버를 생성하는 설정도 아니다.

HTTP 실패 시 Gemini의 `status`·`message`·HTTP 코드만 `provider_error`로 생성 및 시도 JSON에 저장한다. 키를 제거하고 길이를 제한하며, 원본 요청·헤더·오류의 `details`는 보관하지 않는다. 400은 자동 재시도하거나 다른 모델로 전환하지 않는다. 이전 실패 기록에는 상세 사유가 없다.

### 공유 도메인 기준

배포 전 `0003_domain_settings.sql`을 D1에 적용한다. `/domain/*`는 기존 게이트웨이 접속 코드·Origin 검사를 거친다. 편집 기준은 D1에 저장하고 서버가 매 요청에서 읽어 새 신호·점검 순위·Context에 적용한다. 기존 분석·생성 기록은 그대로 보관한다. 정책 저장은 revision 조건 갱신과 버전 이력 추가를 하나의 D1 batch로 처리한다. GET/미리보기는 정책 DB를 갱신하지 않는다.

### 출력 하네스 기준·시험

워크벤치 상단의 **하네스 기준·시험**(#harness)에서 원문 수치·필수 표현 보존, 별도 LLM 검토 사용·최소 점수·검토 지침, 재작성 횟수, 실행 계획 요구, 행동별 필수 조건·광고 자료 요구, 추가 생성 지침을 공유 수정한다. 기준 저장은 새 요청부터 적용하며 이전 생성 기록은 당시 정책과 원응답을 보존한다.

입력 지표·기간·임계값·질문은 **도메인 기준**에서, 가게 목표·상품 역할·광고 연결은 **가게 판단·광고 연결**에서 관리한다. JSON 규격·수치 대조·예산 제한·인증·저장 등 고정 로직은 확인 가능하고 코드 변경이 필요하다. 기본 프롬프트와 마케팅 지식 원본은 읽기 전용; 추가 지침은 편집 가능하다.

생성 → 코드 검사 → 별도 모델 호출로 품질 검토 → 실패 이유를 전달해 제한된 재작성 → DB 기록. 원문 보존·사실 근거·변경 필요성·실행 구체성을 각각 평가하고 인용을 입력·제안과 대조한다. 문구 변경은 선택 원문을 조건별 source_facts로 나누어 fact_checks와 실제 replacement_text의 인용 구절을 대조한다. 조건 대조가 빠졌거나 증정 혜택이 누락되면 전체 점수가 높아도 차단한다. 실행 확인 항목에만 혜택을 적는 것으로 보존을 인정하지 않는다. 낮은 점수에는 구체적 이유가 필요하다. 검토 실패·호출 불가를 통과시키지 않는다. 목 모델·보류 응답은 미평가·해당 없음으로 표시한다. 별도 LLM 검토는 사람 검토를 대체하지 않으며 추가 호출·할당량이 발생한다.

API: GET/POST /harness/settings, POST /harness/preview, GET /harness/history, POST /harness/test, GET /harness/tests. 기존 세션 인증 적용. 저장 필드: settings, expected_revision, author, change_note. 시험 필드: context 또는 context_id, raw_output, 편집 중인 settings·expected_revision(선택), run_quality_review. 시험은 판매자 실행 기록을 만들지 않고 검사 이력에 저장한다. D1 migration 0008_harness_settings.sql 적용 후 배포한다.

Cloudflare 화면에서 저장한 설정은 Cloudflare 서비스에 적용하며 로컬 Python 설정 파일은 수정하지 않는다. 로컬 Python Gemini/OpenAI 어댑터에도 별도 품질 검토 단계가 있다.

생성 프롬프트 `decision-0.9.1`은 근거 경로 목록을 `available_context_refs.format=json-pointer-tree-v1` 트리로 전달한다. `paths` 아래의 이스케이프된 키를 `/`로 연결하면 기존의 전체 JSON Pointer를 복원할 수 있다. 중간 객체와 `true`인 말단 모두 기존 참조 경로이며 배열 내부는 기존 목록과 동일한 범위만 포함한다. 상품 원문·지표·판매자 답변·정책을 잘라내지 않고 공통 경로 접두어의 반복만 제거한다. 검증은 압축 목록이 아니라 저장된 원본 Context의 전체 경로·값으로 진행한다. 워크벤치 프롬프트의 `prompt_budget`은 전송 UTF-8 크기와 `reference_catalog_bytes`를 표시하며 120,000바이트 제한을 유지한다. 과거 생성 기록의 프롬프트는 다시 작성하지 않는다.

`decision-0.9.2`부터 수정 위치 `target`의 따옴표 인용은 검증된 `current_text` 안의 연속 구절인 경우에만 원문 숫자를 허용한다. 원문 연결값·현재 문구를 실제 Context와 대조하며 인용 밖의 숫자와 다른 자유 문장은 기존 검사를 유지한다. 번호로 시작하는 원문도 삽입 위치의 식별 근거로 사용할 수 있다. 조합 소개·독립 구매 답변이 미확인이면 변경안은 계속 차단하며 생성 지침은 남은 조건만 보류 응답에 요청하거나 현재 조건에서 가능한 다른 작업을 선택하도록 한다. 원문 숫자 인용 허용은 판매 조건 확인을 대신하지 않는다.


### 크모 실험실

MVP의 **크모 실험실**(`/mvp#lab`)은 실행 기록에서 실제 적용일을 읽어, 적용 당일을 제외한 전후 7·14·28일을 비교한다. 네이버 API 스냅샷의 날짜별 최초 주문 수량·최초 상품주문 결제금액과 상품별 광고 클릭·비용을 집계한다. 최초 주문 기준은 취소·환불 반영 순매출과 다르다. 같은 상품의 겹치는 실행과 판매자가 기록한 동시 변경을 표시한다.

- `GET /mvp/lab?days=7`: 최근 100개 실행, 반영 확인, 관측 결과와 검토된 사례를 연결한다. 조회는 DB를 읽고, 기록을 쓰거나 LLM을 호출하지 않는다. 일별 수집 완료·필드 확보가 모두 확인된 기간만 비교하며, 미래·누락·중복 날짜를 0으로 간주하지 않는다. 자료 갱신 후 다음 조회에 새 관측이 반영된다.
- `POST /mvp/lab/{execution_id}/review`: `days`, `snapshot_id`, `execution_revision`, `confirmed=true`, `concurrent_changes`, `note`, `idempotency_key`. 수치는 브라우저에서 받지 않고 서버가 스냅샷을 다시 집계한다. 오래된 스냅샷·실행 revision과 미완료 기간은 저장을 거절한다.
- 확인 시 `execution_verifications`에 판매자 반영 확인, `performance_reviews`에 `source=collector_snapshot`·수치·스냅샷·기간·동시 변경, `cases`에 검토된 사례를 저장한다. 기존 동일 상품의 다음 Context·프롬프트 연결을 재사용한다. 별도 DB 마이그레이션은 필요 없다.
- 적용 전·관측 중·자료 부족·결과 확인·저장한 기록을 구분한다. 주문이 적은 경우 가게 판단 설정의 `minimum_previous_quantity`를 사용해 안내한다. 변화율은 효과나 성공률로 해석하지 않는다. 오래된 스냅샷에서 벗어난 실행도 저장 당시 수치는 계속 조회할 수 있다.

실행 반영 확인은 판매자 확인이며 API 변경 교차 확인은 별도 남은 범위다. 광고 연결·일별 자료가 부족하면 광고 지표를 계산하지 않는다. 게시 채널 반응은 이 API 집계에 포함되지 않는다. 브라우저 검증에는 별도 메모리 테스트 DB를 사용하며 운영 DB에 가짜 실행·성과를 추가하지 않는다.

### 하네스 맵과 저장 전 실험

`/workbench#harness`에서 입력·생성·출력 단계를 선택해 목적, 오류 위험,
실제 프롬프트와 구현 위치를 확인한다. 도메인 지침·계산 설정·질문과 출력 정책은
각각 기존 `/domain/settings`, `/harness/settings`의 버전 충돌 검사와 이력을 유지하며 저장한다.
고정 검사와 JSON 계약은 UI 지침 추가로 변경되지 않는다.

`POST /harness/experiment`는 `mode` (`preview`, `validate`, `generate`),
`variant` (`baseline`, `draft`), 고정 `context` 또는 `context_id`, `settings`,
`expected_revision`, `input_settings`, `input_revision`을 받는다.
검사 비교에는 `raw_output`을 추가한다. 생성 또는 `run_quality_review: true`에는
`allow_model_call: true`가 필요하다. 실제 생성은 운영 `generate` 파이프라인을
메모리 저장소에서 실행하고 시도별 기록을 `harness_check_runs`에만 보관한다.
운영 `generations`, `decisions`, `executions`, `cases`를 만들지 않는다.

기간·계산·지표 기준을 바꾸는 실험에는 동일 시점의 `source` (MarketingData)가 필요하다.
추가한 원자료는 현재 기준과 수정안 양쪽에서 동일하게 재계산한다. 원자료가 없으면
기존 관측값을 보존하고 수정 가능한 신호·질문·지침만 반영한다. 기존 Context를
덮어쓰지 않으며, 모델 생성 두 번의 차이는 모델의 응답 변동도 포함한다.
코드 통과는 마케팅 성과나 전반적인 정확도의 증명이 아니다.

`GET /harness/prompts`는 실제 품질 검토 기본 프롬프트를 제공한다.
`GET|POST /harness/requests`는 맵 노드의 추가 개발 요청을 같은 보호된 DB에 저장한다.
`POST /harness/requests/{id}/archive`는 요청을 보관 상태로 바꾸며 삭제하지 않는다.
요청은 지침·코드를 자동 변경하지 않는다. 일반 검사 이력에서 개발 요청을 제외한다.

## 서비스 ERD 마이그레이션

0011_service_erd.sql은 초기 33개 테이블과 기존 원본 기록을 연결합니다. 백업 → 사본에서 원본 일치·외래키 검증 → 운영 마이그레이션 → API → 게이트웨이 순서로 적용합니다. 기존 JSON 기록과 ID는 유지됩니다. 상세 API와 남은 자동화는 [서비스 데이터 안내](../../docs/service-data.md)를 참고하세요.

## GPT 전환 검증 (2026-10-14)

`OPENAI_API_KEY`는 내부 API Worker의 Secret으로 관리합니다. 키 값은 저장소·정적 자산·브라우저 응답에 포함하지 않습니다. `CMO_LLM_PROVIDER=openai`, `CMO_LLM_MODEL=gpt-6.1-sol`를 명시하고 Responses API의 `store:false`와 Structured Outputs를 사용합니다. HTTP 인증·한도 오류는 자동 재전송하지 않습니다.

OpenAI 전송용 스키마는 객체의 모든 필드를 required로 만들고 선택 필드는 nullable로 변환합니다. 정규식 제약은 전송 스키마에서 제외합니다. 실제 상품 실험에서 정규식이 포함된 규격은 0토큰·max_output_tokens 중단이 반복됐고, 정규식 제외 후 응답을 수신했습니다. 원래 Ajv 스키마·근거·수치·상품 정체성·문구·독립 품질 검토는 그대로 적용하며, 전송 형식 통과를 품질 통과로 취급하지 않습니다.

`CMO_PATTERN_PROVIDER/MODEL/FALLBACK_MODEL/MAX_OUTPUT_TOKENS`와 `CMO_VISUAL_PROVIDER/MODEL/MAX_OUTPUT_TOKENS`는 대화형 모델과 분리합니다. 현재 새벽 분석을 GPT로 일괄 전환하지 않습니다. OpenAI 생성에는 API 사용량이 발생하며, 모델 변경만으로 품질 향상을 보장하지 않습니다. 동일 실제 상품 비교 기록은 로컬 `var/deploy/openai-comparison-20261013/`에 보관합니다.

GPT 독립 검토 실험에서는 원문·교체 문구의 실제 인용이 아닌 재서술을 인용으로 반환해 차단된 사례가 있었습니다. 현재 배포는 `CMO_REVIEW_PROVIDER=gemini`, `CMO_REVIEW_MODEL=gemini-3.1-flash-lite`로 기존 검토를 유지합니다. 생성은 GPT로 전환하지만 검사 실패 응답을 통과시키지 않습니다. 검토 모델은 역할별 설정으로 별도 전환·실험할 수 있습니다.

## MVP 실행안 진행 표시 (2026-10-14)

MVP는 `POST /generations?stream=1`의 NDJSON을 읽습니다. `connected → started → progress(generating/reviewing/rewriting) → result`로 진행을 표시하고, 검사 전 원문 응답은 전달하지 않습니다. 긴 모델 호출은 응답 스트림이 열려 있는 동안 실행합니다. 연결이 끊기면 저장된 생성 ID로 읽기만 재시도하며 유료 POST를 자동 반복하지 않습니다. 페이지 자체를 닫아도 무조건 완료되는 내구성 작업 큐로 설계한 것은 아닙니다.

동일 Context·모델·추론 설정·검토 모델·정책·프롬프트·파이프라인 버전의 진행 중 요청은 D1 부분 유니크 인덱스로 하나만 실행합니다. 검사 통과한 proposals만 다시 사용하며 실패·보류 결과는 완료 실행안 캐시로 사용하지 않습니다. 명시적인 다시 생성은 `fresh=1`로 요청합니다. 모델·고정 검사 로직이 바뀌면 파이프라인 버전도 갱신합니다. 3분 이상 단계 갱신이 없는 미완료 기록은 다음 명시적 요청에서 중단 상태로 남긴 뒤 새 요청을 시작할 수 있습니다.

선택한 `ad_review` 주간 작업에서 광고비 집계가 있는 경우, `REVIEW_AD_SETTINGS`의 `mode=check`, 교체 문구·가격·예산 변경액이 모두 없는 읽기 전용 확인은 목표가 비어 있어도 수행할 수 있습니다. 가격·예산 변경과 일반 광고 변경의 조건은 유지합니다. 정상적인 원문 소재 추가를 factual defect로 평가하지 않도록 독립 검토 지침을 보완했습니다.
