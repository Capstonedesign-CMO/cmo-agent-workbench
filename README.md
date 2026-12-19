<div align="center">

<img src="docs/assets/readme/hero.svg" alt="크모 CMO — 네이버 스마트스토어 1인 사장님을 위한 마케팅 파트너" width="100%" />

**분석하기 어려운 가게 데이터를, 마케터의 시각을 더한 가치 있는 행동으로.**

[웹 시연](https://cmo-showcase.jip-search.workers.dev/) · [사용설명 영상](https://cmo-showcase.jip-search.workers.dev/guide/) · [전체 설계](docs/architecture.md) · [개발 과정](docs/development-process.md) · [검증 방법](docs/verification.md)

중앙대학교 소프트웨어학부 캡스톤디자인 · **Team1 — 김민혁 · 박서윤 · 박인수**

</div>

## 크모는 무엇을 돕나요?

스마트스토어의 상품·주문·광고 지표를 읽는 것과, 그 지표를 보고 **오늘 무엇을 바꿔야 하는지** 판단하는 일 사이에는 간격이 있습니다. 크모는 판매자가 매번 자료를 해석하고 홍보글을 준비하는 부담을 줄이기 위해 두 기능을 연결합니다.

| 행동 추천 | 채널별 홍보글 생성 |
|---|---|
| 먼저 확인할 상품과 문제를 찾고, 마케팅 관점에서 설계한 작업 후보를 비교합니다. | 상품의 확인된 정보와 채널별 지침으로 홍보 초안을 작성합니다. |
| 코드가 적용 조건을 확인하고 **Jev가 실행할 Action을 선택**합니다. | 사실성·형식 검사를 거쳐 카카오톡으로 완성글을 전달합니다. |
| 판매자의 반영 여부·날짜·후속 관측을 기록합니다. | 지침 비교 → 가상 독자 → 사람 선호 → 실제 광고 순서로 검증했습니다. |

### 실제 웹 화면

[![크모 웹 — 먼저 확인할 상품과 주문·광고 근거](docs/assets/readme/web-overview.png)](https://cmo-showcase.jip-search.workers.dev/)

실제 시연 화면입니다. 상품 카드를 선택하면 해당 상품의 지표와 추천 작업을 확인합니다. 웹 시연의 자료는 수집 시점에 따라 달라집니다.

### 카카오톡에서 이어지는 사용 흐름

<table>
<tr><th>① 가게 현황과 우선 확인 상품</th><th>② 추천 반영·의견 기록</th><th>③ 채널별 홍보글 받기</th></tr>
<tr>
<td width="33%"><img src="docs/assets/readme/kakao-overview.png" alt="카카오톡에서 가게 주문 변화와 우선 확인 상품을 안내하는 실제 화면" width="100%" /></td>
<td width="33%"><img src="docs/assets/readme/kakao-feedback.png" alt="카카오톡에서 추천 작업의 반영 여부와 의견을 기록하는 실제 화면" width="100%" /></td>
<td width="33%"><img src="docs/assets/readme/kakao-content.png" alt="카카오톡으로 당근 소식용 홍보 초안을 전달한 실제 화면" width="100%" /></td>
</tr>
</table>

[2분 27초 사용설명 영상 보기](https://cmo-showcase.jip-search.workers.dev/guide/) · [화면 자료 안내](docs/assets/readme/README.md)

## 설계: 같은 가게 데이터를 두 기능이 함께 사용합니다

커머스 API의 상품·주문과 검색광고 API의 노출·클릭·광고비·구매 전환을 **상품 ID와 기간으로 연결**합니다. 공통 Context에 수치의 단위·집계 기간·출처·판매자 조건을 담아, 두 기능이 같은 가게 상황을 이해하도록 했습니다.

```mermaid
flowchart TB
    C["커머스 API<br/>상품 · 주문"] --> N["정제·연결·코드 집계"]
    A["검색광고 API<br/>노출 · 클릭 · 비용 · 구매 전환"] --> N
    N --> X["공통 가게 Context<br/>상품 사실 · 기간별 지표 · 판매자 조건 · 근거"]
    X --> D["행동 추천<br/>Case → 적용 가능한 Action → Jev 선택"]
    X --> W["홍보글 생성<br/>상품 사실 + 채널 지침 → 작성·검사"]
    D --> U["웹 · 카카오톡"]
    W --> U
    U --> R["판매자 적용·의견 · 이후 성과 기록"]
    R -. "검토된 사례를 다음 입력에 연결" .-> X
    classDef source fill:#eef5ff,stroke:#8bb6ed,color:#18334d;
    classDef shared fill:#e4f8ec,stroke:#03a85d,color:#124632;
    classDef feature fill:#f7fbf8,stroke:#7fbc98,color:#183c2c;
    class C,A source;
    class N,X shared;
    class D,W,U,R feature;
```

**핵심 경계:** 계산과 적용 조건은 코드가 담당하고, 모델은 조건을 통과한 후보의 비교와 문안 작성에 집중합니다. 추천을 제시하는 것과 실제 스토어 설정을 변경하는 것은 구분하며, 판매자가 최종 반영합니다.

[수집·데이터 계약·배포 구조 자세히 보기 →](docs/architecture.md)

## 기능 1. 행동 추천

```mermaid
flowchart LR
    F["공통 Context"] --> C["Case 판정<br/>확인할 문제 탐지"]
    C --> T["코드 Top3<br/>우선 검토 상품"]
    T --> P["Action Catalog<br/>조건·제외 기준 검사"]
    P --> J["Jev 선택<br/>후보 비교·점수"]
    J --> V["결과 검사<br/>ID · 상품 · 근거 · 조건"]
    V --> O["작업 카드<br/>이유 · 위치 · 후속 지표"]
```

| 개발 중 만난 문제 | 해결 방식 | 구현 위치 |
|---|---|---|
| 원형 자료의 필드 뜻을 놓쳐 광고비 등을 판단에서 누락 | 필드 의미·단위·기간을 정하고 지표 계산을 코드로 분리 | [adapters.py](src/cmo_context/adapters.py), [metrics.py](src/cmo_context/metrics.py) |
| 변화율만 보고 작은 주문 차이를 과대해석 | 절대 변화·표본·수집 상태·게이트를 함께 확인 | [mvp-v2.mjs](deploy/cloudflare/mvp-v2.mjs), [Case 정의](config/decision-v2/) |
| 일반적인 모델 답변에 추천 행동이 한정되고 같은 확인을 반복 | 마케팅 Action을 미리 정의하고, 코드는 실행 조건을, Jev는 후보 선택을 담당 | [선택기](deploy/cloudflare/mvp-v2-compare.mjs), [카카오 연결](deploy/cloudflare/kakao-decision.mjs) |
| 추천 이후 판매자 반영과 결과가 단절 | 적용일·상품·실행·관측·검토를 연결하고 다음 Context에 검토 사례를 제공 | [기록](deploy/cloudflare/chat-pilot.mjs), [피드백 설계](docs/action-feedback.md) |

카탈로그는 **Case v0.5 51개 / Action v0.3 50개**입니다. Case 목록과 실제 지원 조건은 구분하며, 모든 Case를 자동 처리한다고 가정하지 않습니다. 같은 입력·후보를 코드/GPT/Jev로 비교할 수 있습니다.

## 기능 2. 홍보글 생성과 지침 개발

![같은 상품·채널에서 A·B·C·C+·D 작성 지침을 비교하는 콘텐츠 실험 화면](docs/assets/readme/content-lab.png)

상품의 확인된 사실에 **공통 원칙·채널별 표현·후킹 및 전개 지침**을 조합해 초안을 만듭니다. 출처·인용·숫자·링크·형식 검사와 별도 모델 검토를 거쳐 전달합니다.

```mermaid
flowchart LR
    F["상품 사실·요청 조건"] --> G["지침 조합<br/>공통 · 채널 · 후킹"]
    G --> W["홍보 초안"]
    W --> C["코드 검사<br/>출처 · 숫자 · 링크 · 형식"]
    C --> M["모델 검토"]
    M --> R["완성본 저장·전달"]
    C -. "검사 실패" .-> E["제한된 재작성 또는 실패 기록"]
    M -. "검토 실패" .-> E
```

| 단계 | 확인하려는 것 | 방식 |
|---|---|---|
| 작성 기준 | 사실성·채널 적합성·구매 동기·행동 유도 | 버전 관리된 원칙·검사 규격 |
| 지침 개선 | 같은 조건에서 어떤 문장을 더 읽고 싶어 하는가 | 동일 상품·채널의 가상 독자 평가 |
| 최종 후보 선택 | 실제 사람이 어떤 글을 선호하는가 | 작성 방식 명칭을 가린 30명 선호 평가 |
| 광고 비교 | 마케터 글에 가까운 클릭 비용을 내는가 | Meta 광고의 링크 클릭·CPC 비교 |

최종 사람 선호에서는 결합 지침 **17/30명**, 실제 Meta 광고 비교에서는 마케터 대비 **클릭 비용 기준 효율 96.1%**를 확인했습니다. 가상 독자의 클릭 의향, 사람의 선호, 실제 광고 클릭은 서로 다른 지표로 기록합니다.

[지침별 차이와 개발·검증 과정 →](docs/development-process.md) · [평가 벡터의 의미와 실제 수행 범위 →](docs/content-evaluation-vector.md)

## 개발 과정 한눈에 보기

```mermaid
timeline
    title 크모의 개발과 검증
    2026년 10월 : 수집·정제·Context 및 출력 검증
                 : Case·Action 기반 계층형 추천
    2026년 11월 초 : 채널별 공통 지침·콘텐츠 실험 도구
    11월 11일부터 13일 : 같은 조건의 페르소나 비교로 지침 보완
    11월 이후 : 웹·카카오 연결 및 판매자 사용
                 : 사람 선호 평가와 Meta 광고 비교로 검증 확장
    2026년 12월 : 독립 시연 화면·사용설명 영상
                 : 기록 사례 순환 구조·평가 벡터를 로컬 구현 및 검증
```

[문제 → 설계 → 코드 → 검증을 연결한 개발 기록 →](docs/development-process.md)

## 구현 상태

| 범위 | 상태 |
|---|---|
| 수집·정제, Case·Action 추천, Jev 비교, 카카오 전달·반영 기록 | 구현 및 서비스 연결 |
| 별도 공개 웹·사용설명 영상 | 배포됨 — 상단 시연 링크 |
| 실행·관측·검토 사례를 이용한 순위 보정 | 로컬 구현·통합 테스트. 운영 DB 연결·배포는 별도 단계 |
| 평가 항목·페르소나 결과의 수치 벡터 표현 | 로컬 구현·테스트. 과거 실험 기록은 보존 |

운영 배포와 로컬 구현을 구분한 상세 범위는 [설계 문서](docs/architecture.md#구현과-운영의-경계)에 정리했습니다.

## 로컬 실행

**Python 3.11 이상 · Node.js 22.16 이상**이 필요합니다. 기본 실행은 합성 데이터와 mock 모델을 사용합니다.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[dev,collector]'
npm ci --prefix deploy/cloudflare

.venv/bin/python scripts/build_catalog_v05.py
.venv/bin/python scripts/build_cloudflare.py
node deploy/cloudflare/build-validators.mjs
node scripts/prepare_demo_workbench.mjs
```

`prepare_demo_workbench.mjs`는 기존 수집본이 있으면 덮어쓰지 않고 중단합니다. 이미 `var/mvp-v2/catalog.json` 또는 `records.json`을 가진 개발자는 마지막 명령을 생략합니다.

별도 터미널에서 필요한 화면을 실행합니다.

| 화면 | 실행 명령 | 접속 주소 |
|---|---|---|
| API·콘텐츠 실험 | `.venv/bin/python -m uvicorn cmo_context.api:app --app-dir src --host 127.0.0.1 --port 8010` | [콘텐츠 실험](http://127.0.0.1:8010/content/lab), [API 명세](http://127.0.0.1:8010/docs) |
| 행동 추천 웹 | `node scripts/preview_mvp_v2.mjs` | [추천 화면](http://127.0.0.1:8800/mvp-v2) |
| 카카오 화면 미리보기 | `CMO_KAKAO_OWNER_MVP=1 CMO_CHAT_PORT=8813 node scripts/preview_chat_mvp.mjs` | [카카오 미리보기](http://127.0.0.1:8813/kakao-mvp) |

실제 모델·스토어 연결에 필요한 환경변수는 [.env.example](.env.example)에서 확인합니다. `.env`는 자동으로 읽지 않습니다. 콘텐츠 실험 화면의 실제 문안 생성에는 별도 API 키가 필요합니다.

[상세 개발 환경·API·배포 안내 →](docs/development-guide.md)

## 검증

```sh
.venv/bin/python -m pytest -q
npm test --prefix deploy/cloudflare
```

Worker 테스트 전에는 위 로컬 실행의 카탈로그·Cloudflare·validator 빌드가 필요합니다. 테스트는 합성 자료와 모의 공급자를 사용합니다. Prophet 학습 의존성은 선택 사항입니다.

GitHub Actions는 설치 → 빌드 → Python·JavaScript 테스트 → 합성 데모 준비를 실행합니다. [워크플로](.github/workflows/ci.yml) · [검증 범위와 재현 방법](docs/verification.md)

## 코드를 읽는 순서

| 관심 영역 | 먼저 볼 곳 |
|---|---|
| 지표 정제·공통 데이터 | [adapters.py](src/cmo_context/adapters.py), [metrics.py](src/cmo_context/metrics.py), [decision_input.py](src/cmo_context/decision_input.py) |
| Case·Action·선택기 | [카탈로그](config/decision-v2/), [mvp-v2.mjs](deploy/cloudflare/mvp-v2.mjs), [mvp-v2-compare.mjs](deploy/cloudflare/mvp-v2-compare.mjs) |
| 홍보글 작성·검사 | [content.mjs](deploy/cloudflare/content.mjs), [content-lab-b.mjs](deploy/cloudflare/content-lab-b.mjs), [지침](config/content-lab/) |
| 카카오 흐름·기록 | [kakao-pilot.mjs](deploy/cloudflare/kakao-pilot.mjs), [kakao-content.mjs](deploy/cloudflare/kakao-content.mjs), [기록·성과 구조](docs/service-data.md) |
| 시연 서비스 | [showcase.mjs](deploy/cloudflare/showcase.mjs), [showcase-public](deploy/cloudflare/showcase-public/), [운영 안내](docs/showcase.md) |
| 자동 검증 | [Python 테스트](tests/), [Worker 테스트](deploy/cloudflare/tests/) |

## 공유 범위

소스·설계·입출력 계약·합성 테스트와 선별한 시연 화면을 제공합니다. 실제 인증키, 고객·주문 원본, 운영 DB, 서버별 설정, 모델 원응답은 포함하지 않습니다. 원시 실험 기록은 로컬에 보존하고, 공개 가능한 방법과 집계는 [개발 과정](docs/development-process.md)에서 설명합니다.
