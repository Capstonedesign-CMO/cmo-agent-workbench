# 전체 설계

[프로젝트 소개](../README.md) · [개발 과정](development-process.md) · [검증](verification.md)

크모는 **수집·정제·계산 → 문제와 작업 후보 → 모델 선택 → 검증·전달 → 실행 기록**의 경계를 나눴다. 원본 수치의 계산을 모델에 맡기지 않고, 두 핵심 기능이 같은 상품·기간·출처를 가진 Context를 공유한다.

## 1. 실행 환경

```mermaid
flowchart LR
    subgraph data[수집·공통 데이터]
        N[커머스 · 검색광고 API]
        C[Python 수집·정제·집계]
        X[Context · 스냅샷 저장]
        N --> C --> X
    end
    subgraph service[Workers 서비스]
        V[Case·Action · Jev 선택]
        W[홍보글 작성·검사]
        Q[Queue · Callback]
        W --> Q
    end
    subgraph user[사용자 접점]
        S[독립 공개 웹]
        K[카카오톡]
        G[관리 워크벤치]
    end
    X --> V
    X --> W
    V --> S
    V --> K
    Q --> K
    V --> G
    W --> G
    classDef source fill:#eef5ff,stroke:#8bb6ed,color:#18334d;
    classDef core fill:#e4f8ec,stroke:#03a85d,color:#124632;
    classDef ui fill:#f7fbf8,stroke:#7fbc98,color:#183c2c;
    class N,C,X source;
    class V,W,Q core;
    class S,K,G ui;
```

| 경계 | 역할 | 실제 코드 |
|---|---|---|
| Python 패키지 | 원본 정제, 지표·Context, 로컬 API, 배치·평가 도구 | [src/cmo_context](../src/cmo_context/) |
| 수집 프로세스 | 인증·수집 단계·페이지·시각·정상본 관리 | [collector](../src/cmo_context/collector/), [서버 안내](../deploy/collector/README.md) |
| 내부 Worker API | D1 저장, 콘텐츠·지침·게시·클릭·실험 조회 | [api.mjs](../deploy/cloudflare/api.mjs) |
| 추천 서비스 | 스냅샷 조회, Case·Top3·Action, Jev/GPT 비교 | [mvp-v2-worker.mjs](../deploy/cloudflare/mvp-v2-worker.mjs) |
| 카카오 | Skill 요청, 상태 전이, 비동기 초안, 반영·의견 기록 | [kakao-pilot-worker.mjs](../deploy/cloudflare/kakao-pilot-worker.mjs) |
| 공개 시연 | 정적 화면과 제한된 추천 API 연결 | [showcase.mjs](../deploy/cloudflare/showcase.mjs) |

서비스 바인딩으로 내부 API를 호출한다. 공개 시연 Worker는 홈·명시된 정적 파일·overview·compare만 연결하며, 관리자·판매자 변경 API를 노출하지 않는다. 환경별 DB·키·바인딩은 배포 환경에서 설정한다.

## 2. 공통 가게 데이터

| 입력 | 정제 후 사용하는 내용 | 연결 기준 |
|---|---|---|
| 커머스 상품 | 상품명·옵션·소재·설명·판매 상태·가격 | 원상품·채널상품 ID |
| 커머스 주문 | 최초 주문·취소 반영 잔여 수량·결제금액·일별 관측 | 상품 ID·집계 기간 |
| 검색광고 | 노출·클릭·광고비·구매 전환·매출 | 검증된 광고-상품 연결·기간 |
| 판매자 입력 | 목표·제약·가용 작업량·실제 반영일·의견 | 스토어·상품·실행 ID |
| 검토된 사례 | 당시 상태·작업·후속 관측·검토 | 같은 스토어·실행·자료 버전 |

```mermaid
flowchart LR
    R[원형 응답 + 수집 manifest] --> I[상품 ID 연결]
    I --> O[주문 중복·취소 정제]
    O --> M[기간 집계·지표 계산]
    M --> C[Context / DecisionInput]
    C --> D[행동 추천]
    C --> W[홍보글 생성]
```

수치는 Decimal 기반으로 계산하고 기간·단위·출처·자료 가용성을 보존한다. 미수집 `null`과 확인된 `0`은 서로 다르다. CTR·CVR·ROAS는 기간 분자·분모를 집계한 뒤 계산하며, 날짜별 비율의 단순 평균으로 대체하지 않는다.

공통 Context는 모든 기능에 동일한 거대 JSON을 그대로 붙여 넣는다는 뜻이 아니다. 같은 정제 사실과 식별자를 사용하되, 추천에는 판단 근거와 조건을, 홍보글에는 상품 사실과 채널 조건을 필요한 범위로 구성한다.

[데이터 계약과 합성 예시](decision-context/IMPLEMENTATION.md) · [정제](../src/cmo_context/adapters.py) · [지표](../src/cmo_context/metrics.py) · [입력 조립](../src/cmo_context/decision_input.py)

## 3. 행동 추천의 역할 분리

```mermaid
sequenceDiagram
    participant UI as 웹·카카오
    participant C as 코드: Context·Case
    participant A as 코드: Action 조건
    participant J as Jev 선택기
    participant V as 결과 검사·저장
    UI->>C: 최신 스냅샷 조회
    C->>C: 문제 탐지·우선 검토 상품 Top3
    C->>A: 상품 사실·Case·판매자 조건
    A->>A: 적용·제외 조건으로 후보 필터링
    A->>J: 동일 Context + 허용 후보
    J-->>V: 후보별 점수·선택 결과
    V->>V: ID·근거·상품·조건 검사
    V-->>UI: 작업 카드·이유·후속 확인 지표
```

- **코드:** 지표 계산, 문제 탐지, 상품 Top3, 작업 적용/제외 조건.
- **모델:** 코드로 확인된 후보 사이의 맥락 비교와 선택. GPT와 Jev는 동일한 입력 경계로 비교 가능하다.
- **출력 검사:** 허용되지 않은 작업, 다른 상품 근거, 중복·범위 밖 선택을 차단한다.
- **판매자:** 실제 광고·상품 설정의 변경을 결정하고 반영 여부·날짜를 기록한다.

Case 목록 51개와 Action 목록 50개는 버전이 다르다. 목록 존재와 런타임의 모든 조건 지원은 구분한다. 예측은 수집 시 별도 배치로 계산한 결과를 보조 신호로 읽으며, 추천 요청마다 학습하지 않는다.

[Case·Action 정의](../config/decision-v2/) · [정렬·후보](../deploy/cloudflare/mvp-v2.mjs) · [선택기·캐시](../deploy/cloudflare/mvp-v2-compare.mjs)

## 4. 홍보글 생성의 역할 분리

```mermaid
flowchart TB
    F[상품 사실·근거 인용] --> I[작성 입력]
    U[채널·독자·목표] --> I
    G[공통·채널·후킹 지침] --> I
    I --> L[모델 작성]
    L --> C[코드 검사]
    C --> R[별도 모델 검토]
    R --> S[완성본·검토 기록 저장]
    S --> K[카카오 Callback 전달]
    C -. 실패 .-> E[제한된 재작성·실패 기록]
    R -. 실패 .-> E
```

`claims`에는 작성 문장과 `source_ref`·`source_quote`를 연결한다. 코드가 인용·숫자·주소·길이·형식을 검사하고, 모델 검토가 사실 근거·조건 보존·채널 적합성을 다시 확인한다. 초안·검사·재작성·실패·사용량 기록을 분리해 남긴다.

콘텐츠 실험 도구는 A/B/C/C+/D 지침을 같은 상품·채널·독자 조건에서 비교한다. 지침 평가표, 가상 독자의 클릭 의향, 실제 사람 선호, Meta 광고 결과는 목적과 저장 형태가 다르다.

[생성·검사](../deploy/cloudflare/content.mjs) · [지침 실험](../deploy/cloudflare/content-lab.mjs) · [루브릭](../config/content-lab/b-evaluation.json) · [가상 독자](../deploy/cloudflare/content-lab-persona.mjs)

## 5. 실행·관측·다음 추천의 연결

```mermaid
flowchart LR
    P[추천] --> E[실제 적용·적용일]
    E --> O[후속 스냅샷·같은 기간 관측]
    O --> R[실행에 연결된 명시적 검토]
    R --> C[검토 사례]
    C -. 로컬 구현 .-> X[다음 Context의 past_cases]
    X -. 로컬 구현 .-> A[조건을 지킨 후보 순위 보정]
```

추천을 수락했다는 기록과 실제 적용은 다르다. 적용일 이후 완전한 관측 기간과 새 스냅샷이 있어야 전후를 비교하며, 검토되지 않은 적용을 성공 사례로 만들지 않는다.

순위 보정은 같은 스토어·같은 Action의 유사 상태를 제한적으로 사용한다. 모델 원점수는 보존하고 보정 폭을 제한하며, 실행 불가·자료 부족·기존 자격 조건을 우회하지 않는다. 벡터는 상태와 작업을 수치로 표현하는 설계이며, 모델 재학습을 뜻하지 않는다.

카카오 운영 기록 DB와 웹 추천의 수집 DB는 별도 경계다. 이 로컬 순환 경로를 운영에 배포하려면 해당 DB의 기록·조회 경로를 연결해야 한다. [세부 설계와 상수](action-feedback.md)

## 6. 저장 구조

```mermaid
erDiagram
    SNAPSHOT ||--o{ PRODUCT_SNAPSHOT : contains
    PRODUCT_SNAPSHOT ||--o{ CONTEXT : grounds
    CONTEXT ||--o{ GENERATION : used_by
    GENERATION ||--o{ PROPOSAL : creates
    PROPOSAL ||--o{ DECISION : selected_as
    DECISION ||--o{ EXECUTION : applied_as
    EXECUTION ||--o{ PERFORMANCE_REVIEW : observed_by
    PERFORMANCE_REVIEW ||--o{ CASE_RECORD : reviewed_as
    CASE_RECORD }o--o{ CONTEXT : referenced_by
    GENERATION ||--o{ CONTENT_VERSION : writes
    CONTENT_VERSION ||--o{ PUBLICATION : published_as
    PUBLICATION ||--o{ CHANNEL_OBSERVATION : tracked_by
```

이 그림은 업무 관계를 요약한 개념도다. 실제 물리 테이블·연결 테이블·외래키는 [서비스 데이터 문서](service-data.md)와 [SQL 마이그레이션](../deploy/cloudflare/migrations/)에서 확인한다. 원형 body JSON은 생성 당시 자료를 보존하고, 참조·조회 구조는 트리거 및 연결 테이블로 유지한다.

## 구현과 운영의 경계

| 기능 | 코드·검증 | 운영 상태 |
|---|---|---|
| 수집·정제·Case·Action·Jev 선택 | Python/Worker 합성 테스트 | 기존 서비스 연결 |
| 콘텐츠 작성·검사·카카오 전달 | 정책·콜백·추적 테스트 | 기존 파일럿 연결 |
| 독립 웹·영상 | 허용 경로·Range 응답·비교 요청 테스트 | 별도 시연 Worker 배포 |
| 검토 사례에 따른 순위 보정 | 합성 실행 → 검토 → 다음 Context 통합 테스트 | 로컬 구현, 운영 DB 연결·배포 필요 |
| 루브릭·페르소나 평가 벡터 | 결측·관문·동일 조건·저장 조회 테스트 | 로컬 구현, 과거 결과는 변경하지 않음 |

여러 스토어의 셀프 가입·키 연결, 광고/상품의 자동 변경, 자동 게시, 가게 성과에 의한 모델 재학습은 이 저장소의 완료 기능으로 제시하지 않는다.

관리 화면의 읽을 수 있는 원본은 [pilot-admin/index.html](../src/cmo_context/web/pilot-admin/index.html)이다. Worker용 문자열 모듈은 `node scripts/build_pilot_admin_page.mjs`로 생성하고 CI에서 동기화를 검사한다.
