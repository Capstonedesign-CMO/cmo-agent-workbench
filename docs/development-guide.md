# CMO — 스마트스토어 데이터 기반 운영 파트너

상품·주문·검색광고 자료를 같은 상품과 기간으로 정리하고, **먼저 확인할 상품과 실행할 작업 후보를 근거·조건·다음 확인 지표와 함께 제공**하는 프로젝트입니다.

## 팀 개발 시작

Python 3.11 이상과 Node.js 22 이상을 사용합니다. 저장소 루트에서 합성 데이터 기반 로컬 화면을 준비합니다.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[dev,collector]'
npm ci --prefix deploy/cloudflare
.venv/bin/python scripts/build_catalog_v05.py
.venv/bin/python scripts/build_cloudflare.py
node deploy/cloudflare/build-validators.mjs
node scripts/prepare_demo_workbench.mjs
```

마지막 명령은 합성 자료를 로컬 미리보기 입력으로 저장합니다. 기존 `var/mvp-v2/catalog.json` 또는 `records.json`이 있으면 중단하므로, 수집본을 가진 개발자는 생략합니다.

화면별 서버를 별도 터미널에서 실행합니다.

| 화면 | 실행 명령 | 주소 |
|---|---|---|
| 기본 API·콘텐츠 지침 편집 | `.venv/bin/python -m uvicorn cmo_context.api:app --app-dir src --host 127.0.0.1 --port 8010 --reload` | `http://127.0.0.1:8010/content/lab`, API 명세 `/docs` |
| 의사결정 MVP ver2 | `node scripts/preview_mvp_v2.mjs` | `http://127.0.0.1:8800/mvp-v2` |
| 카카오 판매자 화면 미리보기 | `CMO_KAKAO_OWNER_MVP=1 CMO_CHAT_PORT=8813 node scripts/preview_chat_mvp.mjs` | `http://127.0.0.1:8813/kakao-mvp` |

기본 API는 mock 모델, 채팅 미리보기의 홍보글은 테스트 문안을 사용합니다. 로컬 콘텐츠 지침 실험은 `OPENAI_API_KEY`를 환경변수에 넣고 화면에서 실행할 때 유료 호출합니다. OpenAI 작성·검토·평가의 공통 기본 모델은 `config/openai-runtime.v1.json`의 `gpt-6.1-sol`이며 reasoning effort는 `low`입니다. 기존 실행 기록의 모델명과 결과는 보존합니다. 환경변수 이름은 [.env.example](../.env.example)에 있으며 애플리케이션은 파일을 자동 로드하지 않습니다.

운영 워크벤치는 gateway → 내부 API / MVP ver2 API, 카카오는 Skill Worker → Queue → 내부 콘텐츠 API → Kakao Callback으로 연결합니다. 운영 DB·배포 설정·키는 각 환경에 주입합니다. [Cloudflare 배포·DB 초기화](../deploy/cloudflare/README.md), [네이버 수집 서버](../deploy/collector/README.md).

## 현재 기능

- **의사결정** — 수집·정제·지표 계산 → Case 판정 → 코드 기반 Top3 → Action 후보와 적용 조건. Prophet 주간성 단순화 결과를 저장해 기대 판매량과 이상 징후를 함께 확인합니다. 같은 후보의 코드·Jev·GPT 결과를 비교하고 저장합니다.
- **콘텐츠 생성·평가** — A·B·C·C+·D 지침 편집, 상품·채널별 문안 비교, 같은 페르소나를 이용한 게시글 열기·링크 클릭 의향 평가와 실행 기록을 제공합니다. C+는 출처가 있는 같은 채널 원문 발췌를 입력에 추가합니다.
- **카카오 MVP** — 상품 이미지·추천 근거·작업 안내, 적용 여부·의견·날짜 기록, 상품·채널 선택 후 홍보글 작성과 완성본 자동 전달을 연결합니다. 운영 계정·팀 테스트 계정·개발 DB를 구분합니다.
- **데이터 운영** — 최신·직전 정상본과 업로드 중 자료를 보호하고, 보관본의 내용 일치를 확인한 뒤 정리하는 수집본 보관·복원 경로를 제공합니다.

Top3 선정은 코드가 담당합니다. Jev·GPT는 조건 검사를 통과한 Action 후보를 비교합니다. 예측은 수집본이 갱신될 때 별도 Python 배치에서 계산합니다.

## 전체 계층 흐름

```mermaid
flowchart TD
    N[커머스 API · 검색광고 API] --> R[1 수집: 비식별 원형 + manifest + 수집 상태]
    R --> P[2 정제: 상품 ID 연결 · 기간 정렬 · 중복과 누락 처리]
    P --> F[3 계산: 주문·광고 지표 · 기간 비교 · 근거 참조]
    F --> C[DecisionInput: 사실 팩 · 자료 가용성 · 선택적 예측]
    C --> D[4 문제 탐지: 코드 규칙 · 게이트]
    X[Prophet 배치 · 평균 비교] --> C
    D --> T[Top3 우선 검토 상품]
    T --> A[5 Action Catalog: Case 연결 · 적용/제외 조건]
    A --> G[코드로 후보 필터링]
    G --> S[6 코드 후보 정렬]
    G --> M[GPT · Jev 후보 비교 · 결과 저장]
    S --> V[7 최종 검사: ID · 상품 · 근거 · 조건 · 결과 규격]
    M --> V
    V --> U[8 화면: 작업 · 이유 · 위치 · 조건 · 다음 지표]
    U --> L[카카오 · 기존 MVP의 적용·의견·성과 기록]
    L --> K[검토된 사례]
    K --> C
```

의사결정 입력과 후보·결과 규격을 공유하며, 선택기·예측기를 같은 경계에서 교체합니다. 단계별 구현과 평가 범위는 아래 표에 정리했습니다.

## 계층별 개발 내용과 설계 이유

| 계층 | 해결하는 문제 | 현재 구현 | 주요 코드·검증 |
|---|---|---|---|
| 1. 수집 | 요청 실패·페이지 누락을 판매 0으로 오해 | 원형 응답과 manifest, 요청 단계·상태·수집 시각 보존. 고객 식별값 제외. 추가 자료는 API 권한·수집 상태에 따라 구분 | `collector/capture.py`, `collector/extended.py`, `collector/clients.py` · `test_collector.py` |
| 2. 정제·연결 | 다른 상품·광고·기간의 값 혼입 | 원상품·채널상품 ID 대응, 주문 변경·중복 처리, 광고 연결의 검증 상태와 유효 기간 확인, 상세 HTML 텍스트 추출 | `adapters.py`, `html_content.py` · `test_adapters.py`, `test_ad_mapping.py` |
| 3. 지표·입력 | 원형 필드 의미 오해, 과도한 입력, 분모 혼동 | 기간 합계로 CTR·CPC·CVR·ROAS 계산. 최초·잔여 주문 구분. Decimal·단위·기간·출처·누락 상태를 포함하는 Context와 DecisionInput | `metrics.py`, `service.py`, `source_details.py`, `source_enrichment.py`, `decision_input.py` · `test_source_details.py`, `test_context.py` |
| 4. 문제·상품 선정 | 작은 표본·큰 주문 1건·등록 재고를 과해석 | 게이트와 수집 조건을 먼저 확인. MVP ver2는 지원하는 Case의 확인 가능한 조건과 임시 코드 우선순위 사용. Prophet 주간성 단순화의 일별 예측 구간 이탈(H01/H02)을 보조 점검 신호로 연결 | `deploy/cloudflare/mvp-v2.mjs`, `scripts/compare_forecast_top3.py` · `mvp-v2.test.mjs`, `test_forecast_top3.py` |
| 5. 작업 정의·조립 | 자유형 문장에서 행동을 다시 추출, 부적절한 실행 조건 | Case와 Action ID·연결·대상·후속 지표를 버전 관리. 공통 결과 아래 설정·운영·콘텐츠·관찰 등 서로 다른 작업 내용을 표현 | `config/decision-v2/`, `decision_pipeline.py`, `web/action-lab/engine.mjs` · `test_decision_pipeline.py`, `action-composition.test.mjs` |
| 6. 후보 선택 | 명확한 조건 판정과 맥락 선택이 한 모델에 혼재 | 조건 검사는 코드, 여러 후보의 비교는 교체 가능한 선택기가 담당. ver2의 코드 정렬과 GPT·Jev 비교 결과를 같은 화면에서 확인 | `decision_pipeline.py`, `mvp-v2-compare.mjs`, `experiments/decision_workflow/` · 선택기 계약·게이트 테스트 |
| 7. 최종 검증 | 없는 Action·다른 상품 근거·범위 밖 결과 수락 | ID·중복·출처·필수 조건·최대 선택 수·결과 구조 검증. 생성 경로는 출력 하네스와 별도 검토·재작성·호출 실패 기록 | `decision_pipeline.py`, `output_harness.py`, `deploy/cloudflare/harness.mjs` · 관련 Python/JS 테스트 |
| 8. 화면·기억 | 단발 답변 뒤 실행과 후속 확인 단절 | MVP ver2의 Top3·작업 카드. 기존 MVP의 선택·적용·반영 확인·게시·클릭·성과·검토 사례 저장 | `web/mvp-v2/`, `execution.py`, `deploy/cloudflare/tracking.mjs`, `service-data.mjs` · 실행/성과/추적 테스트 |

위 표의 Python 파일은 별도 경로가 없으면 `src/cmo_context/` 기준입니다.

### 관측·판단·실행의 경계

- **관측**: API·판매자 확인·검토된 사례에서 확보한 사실과 근거입니다. `null`과 확인된 0을 구분합니다.
- **판정**: 수치 계산·Case 임계값·게이트는 코드와 버전 있는 설정으로 관리합니다. 임계값은 프로젝트 가설이며 업종별 검증이 필요합니다.
- **선택**: 같은 사실과 후보를 규칙/GPT/Jev에 전달할 수 있습니다. 평가용 허용 행동 집합은 선택 요청에 넣지 않습니다.
- **작업 내용**: 선택된 Action의 대상·조건·절차·문구·후속 지표를 조립합니다. 선택 ID만으로 변경을 실행하지 않습니다.
- **기록**: 제안 수락과 실제 적용, 반영 확인과 성과 관측을 별도로 저장합니다. 전후 차이를 인과 효과로 자동 확정하지 않습니다.

## 현재 연결과 실험 범위

| 항목 | 현재 상태 | 남은 확인 |
|---|---|---|
| 수집·정제·Context | 코드와 합성 회귀 테스트, 저장 스냅샷 경로 구현 | 확장 API별 권한·응답·기간·실제 수집 완료 확인 |
| 확장 판단 입력 | 19개 자료 영역의 가용성·한계·출처와 선택적 예측 계약 | 자료가 추가돼도 해당 영역 전체가 수집됐다고 가정하지 않음 |
| MVP ver2 | 지원 Case 판정 → 코드 Top3 → Action 후보 → 코드·Jev·GPT 비교 UI | 미지원 Case와 순위·추천 작업의 판매자 평가 |
| Case / Action | Case v0.5: 51개 / Action v0.3 계승: 50개, CT03 안내 로컬 보완 | 정식 새 Action 수신본 통합·임계값 검증 |
| 예측 | Prophet 주간성 단순화 배치·저장·H01/H02 연결, 평균 기준 표시 | 업종·기간 확장과 장기 시즌 평가 |
| 선택기 | 공통 Context/Candidate/Selector/검사 경계, 같은 후보의 GPT·Jev 실제 비교·저장 | 복잡한 실제 사례와 독립 평가 |
| 실행 이력·콘텐츠 | 카카오 적용·의견 기록, 콘텐츠 지침·페르소나 평가, 초안 자동 전달·추적 링크 | 판매자 시범 사용과 실제 작업·게시물 성과 검증 |

### Case v0.5와 SEO 점검

- 수신한 v0.5는 **케이스 목록**입니다. 새 액션 카탈로그를 받은 것으로 취급하지 않습니다.
- 51개 Case의 ID와 기존 50개 Action의 연결은 유지하며 Case와 Action 버전을 별도로 반환합니다.
- **G03**: ‘태그 10개 미만’ 조건 삭제. 확보한 등록 필드와 동일한 태그, 한정된 홍보 표현, 출처가 있는 제한 태그 확인값을 점검합니다.
- **G02**: 정확한 어절 반복과 한정된 홍보·장식 표현을 점검합니다. 의미상 무관한 단어·임의 길이 기준을 자동 확정하지 않습니다.
- **CT03**: 태그 개수 채우기나 상품명에서 뺀 표현의 무조건 이동을 권하지 않습니다.
- 출처와 숫자 가설을 구분합니다. 내부 점검은 네이버의 공식 순위 점수·감점 수식·노출 개선 실측이 아닙니다.
- 제한 태그 API 실조회와 의미 관련성 모델 검토는 현재 ver2에 연결되지 않았습니다.

공식 근거: [적합도 안내](https://help.sell.smartstore.naver.com/faq/content.help?faqId=4815), [상품명 등록 도움말](https://join.shopping.naver.com/faq/list.nhn?catgCd=H00015&dtlCatgCd=H00017), [상품 정보·태그 가이드](https://join.shopping.naver.com/faq/list.nhn?catgCd=H00015&dtlCatgCd=H00051).

## 데이터 보관과 다음 판단 반영

| 자료 | 관리 원칙 |
|---|---|
| API 원형·manifest | 로컬/수집 서버 전용 경로. 조회 범위·페이지·성공/실패·수집 시각 보존. Git 제외 |
| 정제된 상품·주문·광고 | ID·기간·단위·가용성·출처 보존. 이름으로 상품 연결을 추정하지 않음 |
| Context / DecisionInput | 자료·정책·조건·사례 버전이 반영된 입력. 이전 생성에 쓴 입력은 변경하지 않음 |
| 예측 결과 | 상품·스냅샷·학습 종료일·목표 기간·지표·모델·근거를 검사한 결과만 연결 |
| 후보·판단·검증 기록 | 적용·제외 조건과 선택 결과, 검사 오류를 구분. 평가 정답과 모델 입력 분리 |
| 선택·적용·관측·사례 | 기존 MVP DB에 관계로 저장. 검토된 사례만 다음 Context에서 재사용 |
| 실험 결과 | 요청·응답·사용량·시간·프로토콜 해시를 로컬 `output/`에 보관. Git 제외 |

상품의 현재 상태를 과거 상태로 복원하지 않으며, 비식별 고객 키가 없는 자료에서 동일 고객 재구매를 추정하지 않습니다. 재구매 기간·유효 구매·취소 반영·동일 관찰 기간은 지표 정의에서 확인해야 합니다.

세부 입력 계약: [확장 판단 입력](../docs/decision-context/IMPLEMENTATION.md), [JSON Schema](../docs/decision-context/schema.json), [합성 입력 예시](../docs/decision-context/example.fixture.json). 스키마는 확보 가능한 데이터의 형식이며 모든 필드가 운영에서 수집 완료됐다는 뜻은 아닙니다.

## 계층을 나눈 과정

1. **원형 입력 해석**: 원형 필드만 전달하면 광고비·매출·주문 항목의 의미와 기간을 혼동할 수 있어 필드 의미, 코드 집계, 근거를 가진 입력으로 분리했습니다.
2. **집계의 한계**: 동일 증감률도 주문 규모·희소성·대량 주문 영향이 다릅니다. 절대 변화와 최소 표본을 함께 보고 예측 방식도 같은 관측값에서 비교했습니다.
3. **생성 후 검사 비용**: 큰 자연어 응답을 만든 뒤 행동·근거를 검사하면 예외와 재작성이 늘어납니다. 작업 후보와 조건을 먼저 정의하고 선택·설명·검사를 나눴습니다.
4. **교체와 평가**: 같은 입력·후보·결과 규격을 고정하고 예측기와 선택기를 교체합니다. 비교 대상이 달라지면 새 실험 버전을 사용하고 과거 결과를 덮어쓰지 않습니다.

이 과정에서 사용한 발표자료·실제 상품 사례·고객/주문 자료·모델 원응답은 저장소에 포함하지 않습니다. 공개 가능한 알고리즘·계약·합성 테스트를 공유합니다.

## 개발 환경과 실행

Python 3.11 이상, Cloudflare 코드·독립 UI 확인에는 Node.js 22 이상을 사용합니다.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[dev,collector]'
.venv/bin/python -m uvicorn cmo_context.api:app --app-dir src --host 127.0.0.1 --port 8010 --reload
```

- 개발 워크벤치: `http://127.0.0.1:8010/workbench`
- API 명세: `http://127.0.0.1:8010/docs`
- 기본 자료: `fixtures/demo`의 합성 상품·주문·광고
- 기본 모델: `mock`. 환경변수로 유료 모델을 명시한 경우에만 실제 모델을 호출합니다.
- `.env`를 자동 로드하지 않습니다. 환경변수는 로컬 실행/배포 환경에서 주입합니다.

MVP ver2는 Cloudflare Service Binding과 수집 스냅샷을 사용하는 별도 경로입니다. Python 기본 mock 화면에 동일한 운영 자료가 자동 연결되지는 않습니다. [MVP ver2 구조](../docs/mvp-v2.md), [수집 서버](../deploy/collector/README.md), [Cloudflare 배포](../deploy/cloudflare/README.md)를 참고하세요.

### 주요 API

| API | 역할 |
|---|---|
| `GET /products`, `GET /issues` | 상품과 우선 검토 후보 |
| `GET /products/{id}/context`, `POST /products/{id}/context` | 사실·판매자 조건·검토된 사례로 입력 생성 |
| `GET /contexts/{id}` | 생성 당시 입력 조회 |
| `GET /products/{id}/decision-input` | 사실 팩·가용성·선택적 예측 계약 |
| `POST /generations` | 기존 LLM 생성·검토·검증·저장 |
| `POST /output/preview`, `POST /output/validate` | 모델 호출 없는 입력/정책 미리보기·수동 검사 |
| `POST /decisions`, `POST /executions` | 기존 MVP 선택·실행 기록 |
| `POST /executions/{id}/performance` | 관측 전후 비교·대기 상태 기록 |
| `GET /mvp-v2/overview` | Cloudflare 전용: Case·Top3·Action 읽기 전용 결과 |

정확한 요청·응답과 나머지 엔드포인트는 실행한 서버의 OpenAPI에서 확인합니다. 출력 계약은 [v1.1](../contracts/output-v1.1/README.md), 실행·게시 관계는 [서비스 데이터 구조](../docs/service-data.md)에 있습니다.

## 검증과 재현

```sh
# 기본 Python 검증: 유료 API·실제 스토어 없이 실행
.venv/bin/python -m pytest -q

# 버전 관리된 JSON에서 Worker용 카탈로그 생성
.venv/bin/python scripts/build_catalog_v05.py

# JavaScript 의존성 설치 후 전체 검증
npm ci --prefix deploy/cloudflare
.venv/bin/python scripts/build_cloudflare.py
cd deploy/cloudflare
node build-validators.mjs
npm test
```

Prophet 학습은 선택 의존성입니다. 필요한 개발자는 `.venv/bin/python -m pip install -e '.[forecast]'` 후 `CMO_FORECAST_PYTHON`을 해당 Python 경로로 지정합니다. 기본 테스트에서는 Prophet 미설치 시 실제 학습 테스트 1개를 건너뛰며, 설치된 환경에서는 함께 실행합니다. 작업 안내 이미지 재생성은 assets extra와 한글 폰트가 필요합니다.

Cloudflare 전체 테스트는 빌드 단계에서 생성한 스키마/fixture 모듈을 사용합니다. 빌드에서는 로컬 입력 경로에 실제 자료를 두었는지 먼저 확인하세요. 모델 호출·배포는 수행하지 않습니다. 생성 파일은 Git에서 제외합니다.

선택기 요청·허용 집합 검증은 기본 테스트에 포함되어 있습니다. 프로토콜 생성은 네트워크 호출 없이 가능하며 실제 유료 호출은 별도 `--run`과 환경별 자격 증명을 요구합니다. 합성 사례는 임시 정책의 소프트웨어 검증용이며 전문가 정답·실제 매출 효과를 뜻하지 않습니다.

| 평가 대상 | 확인할 항목 |
|---|---|
| 입력 | 필드 의미·숫자·기간·단위 일치, 누락/0 구분, 토큰·대기·비용 |
| 예측 | 시간 순서 검증, 일별 MAE/RMSE, 기간 합계 오차, 검증 구간만으로 방법 선택 |
| 상품 선정 | 근거 충족·게이트 위반, 이후 판매자 기준의 Precision@3·순위 일치 |
| Action 선택 | 사전 허용 집합 포함, 금지 행동·조건 위반, 미확인 상태 보류, 반복 안정성 |
| 결과 | 근거·대상·절차·다음 지표, 판매자 이해·수정·실행 의향 |
| 운영 효율 | 공급자 HTTP 시간과 서비스 전체 시간 구분, 실제 사용량 기준 비용, 코드 우회 비율 |

예측의 실제값을 모델에 맞춰 이상치 보정하지 않습니다. 큰 실제 주문은 정답 시계열에 남기며 결측을 0으로 채우지 않습니다. 선택기 점수·확률을 행동의 성공 확률로 표시하지 않습니다.

## 코드 위치

```text
src/cmo_context/
  collector/                 API 수집·manifest·확장 리소스
  adapters.py                원형 정제·식별자 연결
  metrics.py                 주문·광고 계산
  source_details.py          확장 자료 정의·상태
  source_enrichment.py       자료별 상품 귀속·범위
  decision_input.py          pre-selector 판단 입력
  decision_pipeline.py       공통 후보·선택·검증·결과 계약
  forecast_evaluation.py     학습 라이브러리 없는 예측 평가
  web/action-lab/            코드 기반 작업 조립 실험 UI
  web/mvp-v2/                Top3·Action 미리보기 UI
config/decision-v2/           Case·Action v0.3/v0.5 정규화 정의
config/action-eval*/          합성 평가 사례·정책
experiments/decision_workflow/ GPT·Jev 비교 요청·평가
scripts/                     생성·검증·로컬 재생 도구
fixtures/demo/               합성 API 원형
contracts/                   입출력 계약
```

Action Lab은 목표·관측·선행 조건에서 하위 작업을 조립하고 검사하는 실험 화면입니다. 완전한 범용 HTN 플래너나 검증된 SEO 최적화 엔진으로 표현하지 않습니다. [설계와 검증 범위](../docs/action-composition-lab.md).

## Git 공유 범위

**포함**: 소스, 정규화된 도메인 정의, 입출력 스키마, 합성 자료, 테스트, 설치·설계 문서, 환경설정 예시.

**제외**: 실제 `.env`·키·인증 토큰·SSH 키, 실제 고객·주문·상품/광고 수집본, DB·로그·모델 원응답, 서버별 배포 설정, 발표 HTML/PDF/PPTX·캡처·이미지·발표 제작 스크립트, 로컬 평가 결과.

`var/`, `output/`, `tmp/`, `build/`, `.cloud-data/`, `generated/`, `public/`는 로컬 생성물입니다. 제외된 파일은 PC에서 보존하며 커밋 대상으로 선택하지 않습니다. 예시 `.env.example`에는 실제 값을 넣지 않습니다.

배포 설정은 `wrangler.example.jsonc`, `wrangler.gateway.example.jsonc`, `wrangler.mvp-v2.example.jsonc`를 복사해 각 환경에서 작성합니다. 운영 Secret과 DB 식별자를 저장소에 넣지 않습니다.

## 브랜치와 병합

- `main`: 검증된 통합 기준. 개발 중인 변경을 바로 쌓지 않습니다.
- `feature/<작업명>`: 기능 개발, 계층 계약 수정, 실험 코드 변경.
- `fix/<문제명>`: 재현된 오류 수정.
- PR: 변경 이유·관련 계층·검증 결과·미연결 범위를 작성하고 검토 후 `main`에 병합합니다.
- 카탈로그·입력·평가 정책 변경은 버전을 남깁니다. 기존 평가 정답을 결과를 본 뒤 수정하지 않습니다.
- 메시지를 검토받은 뒤 커밋하며 키·자료·발표물이 staged 파일에 섞이지 않았는지 확인합니다.

## 사장님 채팅 MVP

`node scripts/preview_chat_mvp.mjs` → `http://127.0.0.1:8801/chat-mvp`

합성 자료 또는 저장 수집본의 Top3·Action 후보를 카카오톡 스타일 웹 화면에서 확인하고, 적용·보류·판매자 메모를 기록합니다. 로컬 미리보기 기록은 `var/chat-pilot/`에 저장됩니다. 화면별 흐름과 기록 API는 [채팅 파일럿 문서](../docs/chat-pilot.md)를 참고하세요.

카카오 Skill 응답 미리보기는 같은 서버의 `/kakao-mvp`입니다. 판매자 모드는 `CMO_KAKAO_OWNER_MVP=1`로 실행합니다. 운영 채널은 별도 HTTPS Skill Worker와 Queue·Callback을 사용합니다. [카카오 연결·DB 초기화](../docs/kakao-pilot.md)에 계정 구분, 카드 응답과 초안 자동 전달 설정을 정리했습니다.

## 기능별 개발 위치

| 개발 영역 | 주요 파일 | 함께 확인할 내용 |
|---|---|---|
| 지표·Case·Top3·Action | `mvp-v2.mjs`, `mvp-v2-context.mjs`, `config/decision-v2/` | 숫자·기간·자료 가용성·적용 조건 |
| Jev·GPT 후보 비교 | `mvp-v2-compare.mjs` | 같은 입력·후보·점수 척도, 수집본별 캐시 |
| 홍보 지침·평가 | `config/content-lab/`, `content-lab*.mjs`, `web/content-lab/` | 편집 지침 반영, 발췌 출처, 문안·페르소나·호출 기록 |
| 챗봇·성과 기록 | `kakao-pilot*.mjs`, `kakao-content.mjs`, `chat-pilot.mjs` | Skill 응답·콜백·적용일·의견·중복 처리 |
| 수집·예측·보관 | `collector-sync.mjs`, `collector-archive.mjs`, `scripts/*forecast*` | 수집본 일치·학습 기간·보관본 검증 |

Worker 파일은 `deploy/cloudflare/`, 화면은 `src/cmo_context/` 기준입니다. 운영 자격 증명과 로컬 개발 환경은 각자 관리합니다. API 필드나 Action 규격을 바꿀 때는 사용하는 코드·화면·검증·문서를 같은 PR에 반영합니다.
