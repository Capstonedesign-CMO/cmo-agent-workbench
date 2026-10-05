# CMO Agent Workbench

네이버 커머스·검색광고 원자료를 전처리해 **상품별 입력 자료를 만들고, 대응 제안을 생성·검증·저장**하는 개발 프로젝트입니다. Python · FastAPI · Pydantic 백엔드와 처리 단계별 값을 확인하는 워크벤치를 함께 관리합니다.

주문·광고 분석의 기본 데이터는 공식 API 응답 구조에 맞춘 **합성 목데이터**입니다. 상품 상세 정보 전처리는 별도로 제공한 상품 ZIP을 로컬에서 읽습니다. 실제 상품 자료, API 키, 실행 DB와 OCR 결과는 저장소에 포함하지 않습니다. 기존 대시보드·발표자료와 분리된 프로젝트입니다.

## 실행

Python 3.11 이상. 처음 설치하는 환경에서는 아래를 실행합니다.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.lock.txt
```

이 프로젝트 폴더에서 실행합니다.

```sh
.venv/bin/python -m uvicorn cmo_context.api:app --app-dir src --host 127.0.0.1 --port 8010 --reload
```

- 명세·요청 실행: http://localhost:8010/docs
- 출력부 개발 화면: http://localhost:8010/workbench
- 상품 목록: http://localhost:8010/products
- 상품별 입력 자료: http://localhost:8010/products/1001/context
- OpenAPI: http://localhost:8010/openapi.json

## 처리 흐름

```mermaid
flowchart LR
    F[API 응답 파일 + 수집 메타데이터] --> A[커머스·검색광고 어댑터]
    A --> P[상품 ID 연결 / HTML 텍스트 추출 / 주문 중복 제거]
    P --> M[주문·광고 집계 / 기간 비교 / 파생 지표]
    D[버전이 있는 도메인 설정] --> H[입력 하네스]
    M --> H
    S[판매자 조건 / 검토된 과거 사례] --> H
    H --> C[상품별 Context API]
    C --> Q[정형 질문 / 판매자 답변]
    Q --> H
    C --> L[답변 반영 후 LLM 대응 제안]
    L --> V[출력 하네스 / 재작성]
    V --> G[생성 기록 저장]
```

추가 질문은 LLM 호출 전에 정형 질문으로 받는 흐름입니다. 이 API는 `missing_information`에 **부족한 정보 키·이유·관련 신호**를 전달합니다. 질문에 답한 뒤 Context API에 조건을 넣어 다시 요청하면 새 `context_id`를 반환합니다. 질문 화면과 답변 이력 저장은 아직 구현하지 않았습니다.

로컬 기본 모드는 **mock**입니다. Gemini와 OpenAI 어댑터를 선택할 수 있으며, Gemini는 같은 출력 하네스·재작성·저장 경로를 사용합니다. 클라우드 데모는 Gemini를 사용하고, 주문·광고 입력은 합성 자료입니다. 모델·시도별 원문·검증 결과·토큰·처리 시간을 워크벤치에서 확인할 수 있습니다.

## 제공 API

현재 출력부 규격은 [팀 공유용 출력 규격 v1.1](contracts/output-v1.1/README.md)에 있습니다. LLM 본문과 코드가 붙일 생성 ID·검증 상태를 분리했습니다. 질문을 LLM에서 생성하던 [v1](contracts/output-v1/README.md)은 이전 초안으로 보관합니다.

| 요청 | 용도 |
|---|---|
| `GET /health` | 자료·설정 로딩 상태 확인 |
| `GET /products` | 확보한 상품 목록과 상품 사실 |
| `GET /issues?limit=3` | 임시 도메인 기준으로 정렬한 점검 후보 |
| `GET /products/{product_id}/context` | 기본 조건으로 상품별 입력 자료 생성 |
| `POST /products/{product_id}/context` | 판매자 조건·운영 기록·과거 사례를 반영한 입력 자료 생성 |
| `GET /contexts/{context_id}` | 실제 사용한 입력 자료를 변경 없이 다시 조회 |
| `GET /products/{product_id}/observations?from=2026-09-20&to=2026-10-02` | 실행 이후 분석에 사용할 날짜별 관측값 |
| `POST /generations` | 답변이 반영된 Context로 대응 생성·검증·저장 |
| `GET /generations?limit=20&offset=0` | 최신 생성 기록 목록·페이지 조회 |
| `GET /generations/{generation_id}` | 저장된 생성 결과·검증·사용량 조회 |
| `GET /generations/{generation_id}/attempts` | 개발·평가용 프롬프트·원응답·재작성 기록 |
| `POST /output/preview` | 모델 호출 없이 Context·프롬프트·정책·출력 스키마 확인 |
| `POST /output/validate` | 응답을 직접 수정해 출력 하네스만 검사. DB 미저장 |
| `GET /output/database-schema` | 현재 SQLite 테이블·컬럼·기본키·외래키·인덱스·저장 건수 조회 |

`product_id`는 원상품 ID입니다. 목 상품 ID는 `1001`~`1005`, 채널상품 ID는 `2001`~`2005`입니다. 명세에 전체 응답 스키마가 포함되어 있습니다.

### 목데이터로 확인할 수 있는 상황

| 상품 | 상황 |
|---|---|
| `1001` | 최초 수량 56 → 28, 광고 클릭 감소, 주문제작 상품의 현재 재고 0 |
| `1002` | 주문 수량 유지, 광고 연결 미확보 |
| `1003` | 이전 기간 대량 주문 1건 때문에 감소. 최대 주문을 각 기간에서 제외하면 27 → 27 |
| `1004` | 이전 수량 0 → 최근 2. 변화율은 계산하지 않음 |
| `1005` | 주문 최초 수량 필드 1건과 광고 날짜 1일 누락 |

재고 0만으로 판매 불가능을 단정하지 않습니다. 상품의 판매 상태와 판매자 조건을 따로 제공합니다.

### 계산하는 항목

- 주문: 최초·잔여 수량, 최초·잔여 상품주문 결제금액, 상품주문 기록 수.
- 변화: 이전 28일 ↔ 최근 28일의 차이·변화율, 최근 7일 ↔ 그 직전 7일, 7일 단위 추이.
- 민감도: 각 기간 최대 상품주문 1건의 수량 비중, 각 기간에서 최대 주문을 제외한 비교.
- 광고: 노출·클릭·비용·구매 전환·구매 전환금액, CTR, CPC, 관측 구매 전환율, 광고 비용 대비 광고로 집계된 매출액.

광고 비율은 기간 합계로 계산합니다. 일별 비율의 단순 평균을 사용하지 않습니다. 비율 지표의 `difference`는 두 비율의 퍼센트포인트 차이, `change_percent`는 상대 변화율입니다.

주문 금액은 결제일 기준 상품주문 집계이며 회계상 확정 매출·이익을 의미하지 않습니다. 잔여 값은 최신 조회 상태입니다. 최초·잔여 차이를 취소율로 바꾸지는 않습니다.

### 응답 일부

```json
{
  "analysis": {
    "orders": {
      "initial_quantity": {
        "label": "최초 주문 수량",
        "unit": "개",
        "previous": "56",
        "recent": "28",
        "difference": "-28",
        "change_percent": "-50.000000",
        "status": "complete",
        "reason": null,
        "evidence_refs": ["E_ORDERS_1001"]
      }
    }
  }
}
```

금액·계산값은 소수 오차를 피하도록 Decimal로 계산하고 JSON에서는 문자열로 반환합니다. 미확보 값은 `null`, 확인된 0은 `"0"`입니다. 이전 값이나 비율의 분모가 0이면 해당 비율은 `null`입니다.

기본 Context에는 요약·주별 추이가 들어갑니다. 날짜별 원소를 LLM 입력에 전부 넣지 않도록 `daily`는 기본으로 빈 배열입니다. 차트용 전체 시계열은 `?include_series=true` 또는 관측 API로 요청합니다.

### 판매자 답변을 반영하는 요청

```sh
curl -X POST http://localhost:8010/products/1001/context \
  -H 'Content-Type: application/json' \
  --data-binary @docs/examples/context-request.json
```

요청할 수 있는 자료는 판매자 조건, 날짜가 있는 운영 기록, 과거 실행 사례입니다. 반환한 `context_id`를 출력부의 `generation_id`에 연결하세요. 이후 실행·성과 기록은 출력부에서 관리하고, 다음 판단에 쓸 검토된 사례를 `past_cases`로 전달할 수 있습니다.

`context_id`에는 자료·정책·판매자 조건·과거 사례가 반영됩니다. 같은 입력은 같은 ID, 달라진 입력은 다른 ID입니다. 사용한 컨텍스트는 SQLite에 저장되어 자료 파일이 바뀐 뒤에도 조회할 수 있습니다.

## 수정할 위치

| 바꾸려는 내용 | 위치 |
|---|---|
| 실제 파일·수집 코드 연결 | `provider.py`의 `SnapshotProvider` / `CMO_DATA_DIR` |
| NAVER 응답 필드·구조 변경 | `adapters.py` |
| HTML 추출·이미지 URL 처리 | `html_content.py` |
| 지표 계산·파생 알고리즘 추가 | `metrics.py` / `AD_DERIVED` 레지스트리 |
| 비교 기간·신호 임계값·점검 후보 가중치·필요 조건 | `config/domain.v1.json` |
| 도메인 설정 검증·부족한 정보 판정 | `domain.py` |
| 출력부와 합의할 JSON 형식 | `models.py` / `docs/openapi.json` |
| 컨텍스트 구성·과거 사례 선택 | `service.py` |
| 모델·프롬프트·출력 검증·생성 적재 | [출력부 규격 v1.1](contracts/output-v1.1/README.md)의 코드 위치 표 |

## 출력부 실행 확인

### 개발용 Workbench

http://localhost:8010/workbench 에서 아래 순서로 확인합니다.

1. **목 상품**의 조건을 입력하거나 **외부 JSON**에 입력 담당자의 Context 전체를 붙여 넣습니다. JSON 파일도 불러올 수 있습니다.
2. **Context 준비 · 프롬프트 확인**으로 입력 자료와 실제 조립된 메시지, 출력 정책·JSON Schema를 확인합니다. 이 단계에서는 모델을 호출하지 않습니다.
3. **생성 실행** 후 Context → 프롬프트 → 모델 응답 → 출력 검증 → 재작성 → DB 저장 탭에서 실제 값과 기록을 조회합니다.
4. 모델 원응답의 숫자·근거·행동을 수정하고 **하네스만 검사**를 누르면 오류 코드·경로와 수치 대조 표가 표시됩니다. 모델을 재호출하거나 저장된 원응답을 수정하지 않습니다.
5. 왼쪽 **실행 기록**에서 저장된 입력·응답·시도별 검증을 다시 불러옵니다. **기록 내보내기**로 현재 자료와 수동 검사 결과를 JSON 파일로 받습니다.

재작성 시에는 시도 선택으로 각 호출의 원응답·프롬프트·검증을 확인합니다. 새 생성 기록에는 호출 당시 출력 정책과 스키마도 함께 저장합니다. 이전 기록에 정책 본문이 없으면 화면에서 현재 정책임을 표시합니다. 수동 검사는 항상 현재 정책으로 실행합니다.

현재 화면은 의사결정 생성·검증·생성 기록까지 연결했습니다. 판매자 선택·실제 실행·성과 관측은 아직 연결 전입니다. 개발용 기록에는 상세 입력·프롬프트가 포함되므로 이 서버는 `127.0.0.1`에서 실행합니다.

화면 코드는 `src/cmo_context/web/`에 있으며 백엔드와 같은 서버에서 제공합니다. 별도 프런트 설치는 필요 없습니다. 기본 목 모델에서는 유료 API를 호출하지 않습니다. 실제 모델을 설정한 경우 생성 버튼은 호출 확인 체크 후 사용할 수 있습니다.

**DB ERD → 현재 DB 구현** 보기에서는 실행 중인 DB를 읽어 `contexts → generations → generation_attempts` 관계를 표시합니다. 테이블을 누르면 컬럼, 저장 시점·방식, `body` 내부 JSON 항목, 실제 DDL과 인덱스를 펼칠 수 있습니다. 점선은 Context ID로 연결하는 애플리케이션 참조, 실선은 DB에 선언된 외래키입니다. Context·생성 기록은 기본 설정에서 별도 SQLite 파일에 있고 `generations.context_id`에는 외래키를 선언하지 않았습니다. 호출 시도의 `(generation_id, attempt)`는 복합 기본키이며 `generation_id`는 `generations.id`를 참조합니다.

ERD 바로 열기: http://localhost:8010/workbench#db . **DB 구조 새로고침**으로 스키마와 저장 건수를 다시 조회합니다. 상품·분석·제안 등은 현재 개별 SQL 컬럼이 아닌 `body TEXT`의 JSON에 저장됩니다. 선택·실행·성과 테이블은 아직 추가하지 않았습니다.

```sh
.venv/bin/python scripts/demo_generation.py
```

목 상품의 판매자 조건을 입력하고, 대응 제안 생성·수치 대조·저장·재조회를 확인합니다. 이 스크립트는 환경변수와 관계없이 목 모델을 사용합니다.

Swagger에서는 먼저 `POST /products/{id}/context`에 조건을 전달하고, 반환된 Context ID를 `POST /generations`에 넣습니다. 입력 담당자의 다른 서버에서 받은 Context 전체를 `context` 필드로 전달하는 방식도 지원합니다.

기본값 `CMO_LLM_PROVIDER=mock`을 유지하면 비용이 발생하지 않습니다. 실제 OpenAI 호출은 `CMO_LLM_PROVIDER=openai`, `CMO_LLM_MODEL`, `OPENAI_API_KEY`를 환경변수로 설정하고 서버를 다시 시작해야 합니다. `.env.example`은 설정 예시이며 자동으로 읽지 않습니다. 모델은 확정하지 않아 기본 유료 모델 ID를 지정하지 않았습니다.

현재 저장은 생성 기록까지입니다. 판매자 선택·실제 실행·성과 연결·과거 사례 생성은 이 ID에 연결할 다음 구현 범위입니다.

`domain.v1.json`의 기준은 **개발용 초안**입니다. 20% 감소, 이전 수량 5개, 대량 주문 비중 40%, 후보 정렬 가중치는 팀 합의·평가로 변경할 항목입니다. 설정은 매 요청에 다시 읽으며, 내용의 해시도 응답에 남깁니다.

현재 과거 사례 선택은 동일 상품·검토 완료·기준일 이전 실행 사례를 최신순으로 고르는 방식입니다. 상황별 유사도 검색은 이 선택 부분에서 확장할 수 있습니다.

## 실제 자료로 교체

1. 입력 담당자가 **커머스 상품 목록·상품 상세·주문, 검색광고 소재·일별 실적의 응답 JSON**을 제공합니다.
2. 수집 시각, 조회 조건, 페이지 완료 여부, 누락 날짜를 `manifest.json`에 기록합니다.
3. 광고 소재 ↔ 원상품 연결과 유효 기간을 확인해 별도 연결 자료로 제공합니다.
4. `CMO_DATA_DIR`를 해당 폴더로 설정합니다. API 응답 형식은 유지됩니다.

파일 형식과 교체 예시는 [수집 파일 규격](docs/capture-contract.md), 출력 담당자의 사용 순서는 [연결 안내](docs/integration.md)에 있습니다. 인증·정기 수집 구현은 `SnapshotProvider` 뒤에 연결할 수 있습니다. 이 프로젝트의 현재 실행 경로는 파일 기반입니다.

## 테스트와 명세 갱신

```sh
.venv/bin/python -m pytest -q
.venv/bin/python scripts/export_contract.py
.venv/bin/python scripts/export_decision_contract.py
```

테스트는 계산 정답, 주문 변경·중복, ID 연결, KST 날짜, 누락·0 구분, 대량 주문, 광고 범위, 개인정보 제외, 조건 반영, 컨텍스트 보존을 확인합니다.

목데이터를 재생성할 때만 실행합니다.

```sh
.venv/bin/python scripts/seed_demo.py
```

## 독립 저장소로 관리

이 프로젝트 폴더를 저장소 루트로 사용합니다. 백엔드와 워크벤치 화면(`src/cmo_context/web/`), 데이터 규격, 도메인 설정, 테스트, 합성 목데이터를 함께 관리합니다. `.venv`, 실행 DB, 환경변수 파일, 실제 수집 자료, 로컬 워크벤치 캡처는 커밋 대상에서 제외됩니다.

확인한 공식 명세와 필드 대응은 [NAVER 명세 확인 기록](docs/naver-specs.md)에 정리했습니다.

### 서비스 전체 ERD

`/workbench#db`의 기본 보기는 **서비스 전체 설계**입니다. 수집·입력·생성·선택·실행·성과·사례 재사용·응답 평가의 31개 테이블 초안을 보여줍니다. 전체 또는 기능별 관계도를 선택하고 확대·축소할 수 있으며, 테이블을 누르면 필드·규칙·연결 관계를 확인합니다.

- `decisions`: 제안/문안에 대한 수락·거절·보류와 선택 이유
- `executions`: 실제 실행 여부·날짜·변경 내용. 수락과 실행은 별도 상태
- `execution_verifications`: API 전후 자료 또는 판매자 확인으로 반영 여부 검증
- `content_versions → publications → channel_observations`: 최종 문안·게시 URL·채널 반응
- `performance_reviews → metric_comparisons → cases → context_cases`: 실행 이후 비교와 검토한 사례의 다음 입력 연결

현재 DB 테이블 3개, JSON 안에 포함된 개체, 추가 설계 테이블을 구분합니다. 설계 조회는 SQL 테이블을 생성하지 않습니다. 설계 원본은 `docs/service-erd.v1.json`, 조회 API는 `GET /output/service-schema`입니다.

### 상품 상세 정보 전처리

http://localhost:8010/workbench#materials 에서 **본문·이미지 → 이미지 OCR → 정보 대조·확인 → 표준 상품 정보**를 확인합니다. 아임우드 상품 ZIP의 52개 원상품을 읽고, 실제 다운로드된 상세 이미지를 로컬 Apple Vision으로 OCR합니다. 소재·규격·제작·배송·각인 관련 후보를 대조하며, 확인한 상세 정보만 출처가 연결된 JSON으로 저장합니다.

자료 ZIP은 기본적으로 프로젝트 상위 폴더의 `CMO_*.zip`을 사용합니다. 다른 경로는 `CMO_PRODUCT_EXPORT` 환경변수로 지정합니다. OCR 엔진은 macOS·Swift 환경이 필요하며, 실패는 이미지별로 표시합니다. 실행·캐시·최종 자료는 Git에서 제외된 `var/materials`에 저장합니다.

[처리 구조·API·기존 코드 활용·검증 범위](docs/product-materials.md)

## Cloudflare 배포

맥과 무관하게 실행하는 배포 구성은 [배포 안내](deploy/cloudflare/README.md)를 참고하세요. 화면·JavaScript API·D1 DB와 브라우저 OCR을 연결합니다. 지표는 기존 Python 코드로 집계한 고정 목 자료를 사용합니다.

## Gemini 데모 연결

로컬에서는 실행 전 환경변수 `CMO_LLM_PROVIDER=gemini`, `CMO_LLM_MODEL=gemini-3.1-flash-lite`, `GEMINI_API_KEY`를 설정합니다. `.env` 파일을 자동으로 읽지 않습니다. API 키는 서버에서만 사용하고 브라우저·프롬프트·DB·Git에 저장하지 않습니다. 클라우드 설정은 [배포 안내](deploy/cloudflare/README.md)를 따릅니다.

Gemini 요청은 공통 출력 DTO에서 만든 간소화 JSON Schema를 사용합니다. API가 거절하는 복잡한 제약은 설명 지침으로 전달하고, 정식 DTO·필드 제한은 호출 뒤 공통 검증기로 확인합니다. 수치는 문자열로 유지하고, 응답을 공통 검증기로 검사합니다. 검증 실패 시 정책의 `max_rewrites`에 따라 재작성하며, 호출 실패·거절·토큰 한도·잘린 응답은 `provider_failed`로 기록합니다. 호출 실패를 목 응답으로 대체하지 않습니다. 출력 검사 통과가 마케팅 제안의 효과를 보증하지는 않습니다.

무료 테스트는 Google AI Studio에서 **Free tier**인 프로젝트의 키로 진행합니다. 키 자체로 과금을 차단할 수 없으므로 프로젝트 요금 상태를 확인합니다. 모델·일별/분당 호출 한도는 Google 정책과 키의 프로젝트에 따라 달라집니다. 429 오류 시 자동 반복 호출하지 않습니다. 합성 주문·광고 자료로 데모를 검증합니다.

- [Gemini REST 출력 형식](https://ai.google.dev/api/generate-content#TextResponseFormat)
- [Gemini 요금·무료 티어](https://ai.google.dev/gemini-api/docs/pricing)
