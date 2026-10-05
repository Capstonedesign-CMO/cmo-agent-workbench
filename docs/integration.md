# 출력 담당 연결 안내

현재 대응 생성·검증·저장 규격은 [의사결정 출력 규격 v1.1](../contracts/output-v1.1/README.md)에 정리했습니다. v1의 LLM 질문 생성 방식은 이전 초안입니다.

## 1. 초기 상품 선택

`GET /products`로 상품 이미지·이름·원상품 ID를 받습니다. `GET /issues?limit=3`은 임시 신호 기준으로 정렬한 점검 후보입니다. 대상이 적으면 3개를 채우지 않습니다.

## 2. LLM 입력 받기

`GET /products/1001/context`를 요청합니다. 주요 입력은 아래와 같습니다.

| 필드 | 출력부에서 사용할 내용 |
|---|---|
| `product` | 상품 사실·HTML 추출 텍스트·이미지 URL |
| `periods` | 실제 비교 날짜와 기간 길이 |
| `analysis.orders` | 주문 비교·최근 변화·주별 추이·대량 주문 민감도 |
| `analysis.advertising` | 계산 가능한 광고 실적·비율, 자료 사용 범위 |
| `analysis.signals` | 코드로 확인한 변화·자료 제약·현재 상태 |
| `seller_conditions`, `operation_events` | 알고 있는 목표·예산·공급 조건·변경 날짜 |
| `missing_information` | 아직 확인하지 못한 정보 키·이유 |
| `input_harness` | 다음 호출 허용 상태·금지할 행동 범위·도메인 지침 |
| `past_cases` | 검토된 해당 상품의 실행 사례 |
| `evidence`, `data_quality` | 수치 출처·누락·수집 시각 |

`ready_with_limitations`는 자료 또는 조건에 제한이 있다는 뜻입니다. 부족한 조건은 LLM 호출 전에 정형 질문으로 확인하며, 확인하지 못한 값은 null로 유지합니다. 해당 제한과 충돌하지 않는 대응을 제안하거나 보류할 수 있습니다.

상품 상세 텍스트는 자료로 넣고, `input_harness.domain_rules`는 시스템 지침으로 분리해서 전달하세요. HTML에서 추출한 문구를 지침으로 실행하지 않습니다. 이미지 URL만으로 규격·인증·납기 등이 확인됐다고 처리하지 않습니다.

## 3. 정형 질문 → 판매자 답변 → Context 갱신

입력 서비스는 `missing_information`의 키·이유·관련 신호를 반환합니다. 화면의 정형 질문은 도메인 담당자와 합의한 템플릿으로 표시합니다. 질문 화면과 답변 이력 저장은 아직 구현하지 않았습니다. 질문·답변은 `question_set_id`와 당시 Context에 연결하고, 실제 LLM 호출을 시작할 때 `generation_id`를 발급하는 흐름입니다.

예를 들어 추가 제작 여력과 예산을 답변받았다면:

```json
{
  "seller_conditions": {
    "goal": "납기를 유지하면서 주문 회복",
    "advertising_budget_won": "100000",
    "additional_weekly_capacity": 0,
    "lead_time_days": 14,
    "promotion_active": false
  },
  "operation_events": [],
  "include_past_cases": true
}
```

이 자료를 `POST /products/1001/context`로 전달합니다. POST는 전달한 조건으로 컨텍스트를 만드는 요청입니다. 조건 일부를 저장·병합하는 PATCH가 아니므로 **그 시점에 알고 있는 조건 전체**를 전달합니다. 판매자 프로필과 답변 저장은 출력부가 맡습니다.

새 응답에서는 추가 제작 여력 0이 확인된 조건이므로 해당 항목을 다시 묻지 않습니다. 동시에 즉시 공급 확대를 전제로 하는 제안은 `unavailable_actions`에 표시됩니다. 이 Context로 첫 LLM 대응 생성 호출을 진행합니다.

```json
{"context_id": "ctx_Context_POST_응답에서_받은_ID"}
```

이 요청을 `POST /generations`로 보냅니다. 현재 기본 모드는 네트워크·과금이 없는 목 응답입니다. 실제 OpenAI 연결은 명시적으로 환경변수를 설정해야 합니다.

## 4. 제안·선택·실행 저장

출력부에서 다음 연결을 보관합니다.

`context_id → generation_id → decision_id → execution_id → 관측 기간 → case_id`

수락·거절과 실제 실행 여부는 별도 기록입니다. `/contexts/{context_id}`는 실제 입력, `/generations/{generation_id}`는 제안·검증·호출 메타데이터를 다시 조회하는 용도입니다. 생성 기록은 구현했고, 선택·실행·게시 기록 API는 아직 제공하지 않습니다.

## 5. 실행 이후 관측 자료

`GET /products/1001/observations?from=2026-09-20&to=2026-10-02`

실행한 날짜를 기준으로 출력부가 비교 기간을 정해 주문·광고 일별 값을 받습니다. 이 API는 요청한 날짜를 그대로 반환합니다. 자동으로 적절한 실험군·대조군을 정하거나 마케팅 인과 효과를 계산하지 않습니다.

블로그·Threads·X·당근 게시 반응은 NAVER 주문·광고 실적과 다릅니다. 게시 URL·생성 ID와 연결한 채널 반응 자료는 출력부에서 별도로 확보해야 합니다.

## 6. 과거 사례를 다음 입력에 반영

출력부가 관리한 검토 완료 사례를 Context POST 요청의 `past_cases`로 제공합니다.

```json
{
  "past_cases": [{
    "case_id": "case-001",
    "product_id": "1001",
    "context_id": "ctx_previous",
    "execution_id": "execution-001",
    "situation": {"goal": "규격 안내 보완", "additional_weekly_capacity": 2},
    "action": "상세 설명에 규격 안내 추가",
    "executed_at": "2026-08-01T09:00:00+09:00",
    "observed_changes": {"initial_quantity_difference": "5"},
    "concurrent_changes": ["같은 기간 할인 행사"],
    "outcome_type": "observational",
    "review_status": "reviewed",
    "observation_evidence": "observation-001"
  }]
}
```

예시는 형식 설명입니다. `past_cases: []`는 과거 사례를 제공하지 않는 요청이고, 필드를 생략하면 수집 파일에 포함된 사례를 사용합니다. `include_past_cases: false`는 비교 실험에서 과거 사례를 제외할 때 사용할 수 있습니다.

## 응답 형식을 합의할 때

- 확인된 값과 미확보 값을 각각 `"0"` / `null`로 구분.
- 상품 연결은 원상품 ID / 채널상품 ID를 구분.
- 수치의 `status`가 완전하지 않으면 변화율로 원인을 설명하지 않음.
- 도메인 조건·임계값 변경은 `policy_version`과 함께 기록.
- 응답 형식 자체가 바뀌면 `schema_version`도 관리.
- `/docs` 또는 `docs/openapi.json`을 공통 명세로 사용.
