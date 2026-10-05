# CMO 의사결정 출력 규격 v1 — 팀 공유용

> 이전 초안입니다. 현재 기본 흐름은 정형 질문·답변 후 LLM 대응 생성이며, 구현한 API와 현재 규격은 [v1.1](../output-v1.1/README.md)을 사용합니다. 아래의 LLM 질문 생성 형식은 현재 생성 API에서 받지 않습니다.

이 문서는 출력부 개발을 위한 규격 초안입니다. 현재 입력 API의 상품·조건·근거 형식에 맞췄습니다. 질문·대응 내용은 LLM이 작성하고, 결과를 연결할 ID와 검증 상태는 코드가 붙입니다. 이 규격 파일을 추가한 것이며, LLM 호출·출력 하네스의 전체 구현을 완료한 상태는 아닙니다.

## 1. 전체 흐름

`상품 Context 조회 → LLM 추가 질문 → 출력 검증 → 판매자 답변 → Context 갱신 → LLM 대응 제안 → 출력 검증 → 판매자 선택·실행 기록`

필요한 조건이 이미 있으면 질문 단계를 건너뛰고 대응 제안을 생성합니다. 자료로 뒷받침할 수 있는 대응이 없으면 `hold`로 반환합니다.

## 2. 공통 응답

| 필드 | 내용 | 작성 주체 |
|---|---|---|
| `schema_version` | 출력 규격 버전. 현재 `1.0.0` | 코드 |
| `generation_id` | LLM 생성 시도에 붙이는 고유 ID | 코드 |
| `context_id` | 생성에 사용한 입력 API의 Context ID | 코드 |
| `store_id` | 입력 자료의 스토어 ID | 코드 |
| `product_id` | 입력 자료의 원상품 ID | 코드 |
| `result` | 추가 질문 / 대응 제안 / 보류 | LLM 작성 후 검증 |
| `validation` | 출력 검증 상태와 오류 목록 | 코드 |

LLM에는 `{"result": ...}`만 생성하도록 요청합니다. LLM이 `generation_id`를 만들거나 스스로 `validation.status`를 통과로 표시하지 않습니다.

검증 통과: `validation.status = "passed"`, `issues = []`, 검증한 `result` 제공.

검증 실패: `validation.status = "failed"`, 오류를 `issues`에 기록하고 공개 응답의 `result = null`. 잘못된 원출력과 재작성 기록은 서버 내부에 보관합니다. 정상적으로 자료 부족을 설명한 `hold`와 검증 실패는 별개입니다.

## 3. 추가 질문 규격

`result.type = "questions"`

| 필드 | 내용 |
|---|---|
| `question_id` | 해당 생성 안에서 `q1`, `q2`처럼 구분 |
| `target_key` | 답변을 저장할 판매자 조건 키 |
| `question` | 판매자에게 표시할 질문 |
| `reason` | 해당 정보를 확인하는 이유 |
| `context_refs` | 질문의 계기가 된 입력 필드 경로 |
| `input_type` | `single_choice` / `number` / `text` |
| `options` | 객관식 선택지. 숫자·텍스트 입력이면 빈 배열 |
| `allow_unknown` | 현재 규격에서는 true. 모르는 조건을 임의로 채우지 않음 |

한 번에 1~4개 질문을 반환합니다. 같은 생성에서 같은 `target_key`를 중복으로 묻지 않습니다. 이미 알려진 조건은 다시 묻지 않습니다. 부족한 정보가 있다면 우선 입력의 `missing_information`을 참고합니다.

### 현재 사용할 수 있는 조건 키

| `target_key` | 저장 자료형 | 의미 |
|---|---|---|
| `goal` | 문자열 / null | 이번 점검에서 우선할 목표 |
| `advertising_budget_won` | 금액 문자열 / null | 이번 대응 검토에 사용할 추가 광고 예산 총액(원) |
| `additional_weekly_capacity` | 0 이상 정수 / null | 해당 상품을 주당 추가 공급할 수 있는 수량(개) |
| `lead_time_days` | 0 이상 정수 / null | 판매자가 확인한 제작·공급 소요 일수 |
| `promotion_active` | true / false / null | 현재 진행 중인 행사 유무 |
| `notes` | 문자열 / null | 나머지 운영 조건·요청 |

질문의 `target_key`는 현재 `seller_conditions`의 키로 제한합니다. 행사·가격·광고 변경 **날짜**는 별도 `operation_events`로 기록합니다. 현재 행사 유무만으로 이전 기간의 행사 영향을 판단하지 않습니다.

### 선택지 규격

각 선택지는 `option_id`, `label`, `mode`, `value`를 가집니다.

| `mode` | 동작 | `value` |
|---|---|---|
| `fixed` | 고정 답변 선택 | 실제 저장할 값. 예: 0 / false / "납기 유지" |
| `custom` | 선택 후 직접 입력칸 표시 | 선택지 자체는 null. 제출 시 입력한 값을 전달 |
| `unknown` | 아직 모르는 상태로 기록 | null |

`0`은 공급 여력·예산이 없는 것으로 확인한 값입니다. `false`는 행사가 없는 것으로 확인한 값입니다. 둘 다 미확보를 뜻하는 null과 구분합니다.

객관식에는 unknown 선택지를 포함합니다. number/text 입력에도 확인하지 못했다는 선택을 제공합니다. 예산은 원 단위 숫자를 받아 출력부가 금액 문자열로 변환합니다.

완전한 응답 예시: [questions-response.json](examples/questions-response.json)

LLM에 요구할 본문만 있는 예시: [questions-llm.json](examples/questions-llm.json)

## 4. 판매자 답변 규격

| 필드 | 내용 |
|---|---|
| `generation_id` | 어떤 질문 생성에 대한 답변인지 |
| `answers[].question_id` | 답한 질문 ID |
| `answer_status` | `answered` / `unknown` |
| `selected_option_id` | 객관식 선택지 ID. 직접 number/text 입력이면 null |
| `value` | 실제 답변. unknown이면 null |

UI가 `target_key`를 임의로 바꿔 보내지 않습니다. 출력부가 저장된 질문의 `target_key`를 확인하고 해당 조건에 답변을 반영합니다. 고정 선택지의 답변 값과 선택지 값도 대조합니다.

`unknown`은 별도 답변 이력에 남깁니다. 입력 API에서는 null을 다시 부족한 정보로 표시하므로, 출력부는 이미 확인하지 못했다고 답한 항목을 다음 LLM 호출에 알려 반복 질문을 막습니다.

답변은 출력부에서 기존 조건과 합친 다음, `POST /products/{product_id}/context`에 **알고 있는 조건 전체**를 제공합니다. UI 답변 원문을 이 입력 API에 바로 보내는 형식은 아닙니다.

예시: [question-answers.json](examples/question-answers.json) → [context-request-from-answers.json](examples/context-request-from-answers.json)

## 5. 대응 제안 규격

`result.type = "proposals"`

| 묶음 | 내용 |
|---|---|
| `observations` | 입력에서 확인한 변화와 운영 조건 |
| `hypotheses` | 아직 확인하지 못한 가능한 설명. 필요 없으면 빈 배열 |
| `proposals` | 판매자가 선택할 대응 후보. 1~3개 |
| `limitations` | 자료·해석의 제약. 없으면 빈 배열 |

### 확인한 내용과 가설

`observations`에는 `observation_id`, `statement`, `context_refs`, `evidence_refs`를 넣습니다.

`hypotheses`에는 `hypothesis_id`, `statement`, `context_refs`, `verification_needed`를 넣습니다. 변화의 원인을 아직 확인하지 못했다면 가설로 구분합니다.

화면에 보여줄 주문 수량·금액·변화율은 `context_refs`로 원값을 조회해 표시합니다. LLM이 새로 계산한 값을 정답으로 사용하지 않습니다. 자유 문장에 들어간 수치나 상품 주장은 추가 검증 대상입니다.

판매자 조건에는 API 근거 ID가 없을 수 있습니다. 이 경우 `context_refs`는 반드시 연결하고 `evidence_refs = []`로 둡니다. 없는 근거 ID를 만들지 않습니다.

### 대응 후보 1개

| 필드 | 내용 |
|---|---|
| `proposal_id` | 해당 생성 안에서 p1, p2처럼 구분 |
| `action_code` | 실행 기록에서 구분할 행동 종류 |
| `priority` | high / medium / low |
| `title` | 대응 제목 |
| `reason` | 현재 조건에서 해당 대응을 검토할 이유 |
| `context_refs` | 사용한 상품 사실·지표·조건·과거 사례의 경로 |
| `evidence_refs` | 입력에 실제로 존재하는 근거 ID |
| `hypothesis_refs` | 해당 제안이 참고한 가설 ID. 없다면 빈 배열 |
| `steps` | 판매자가 확인·실행할 순서. 1~5개 |
| `intended_outcome` | 무엇을 개선하려는지. 검증하지 않은 매출 상승률은 넣지 않음 |

`proposal_id`는 생성별로 중복될 수 있으므로 저장 시 `generation_id + proposal_id`를 함께 사용합니다.

### 초기 행동 코드

| `action_code` | 의미 |
|---|---|
| `CHECK_DELIVERY_NOTICE` | 제작·배송 안내 점검 |
| `UPDATE_PRODUCT_DESCRIPTION` | 상품 설명 보완 |
| `ADJUST_PRICE` | 가격 조정 검토 |
| `REVIEW_AD_SETTINGS` | 광고 집행 조건 점검 |
| `ADJUST_AD_BUDGET` | 광고 예산 조정 검토 |
| `CREATE_CHANNEL_CONTENT` | 채널별 콘텐츠 작성으로 연결 |
| `OBSERVE_ORDERS` | 주문 흐름 추가 관찰 |

행동 종류와 적용 조건은 도메인 담당자가 확정할 부분입니다. 코드를 추가할 때는 허용 코드·적용 조건·검증 기준을 함께 변경합니다. 자유로운 문장을 보고 실행 유형을 추측하는 방식은 사용하지 않습니다.

완전한 응답 예시: [proposals-response.json](examples/proposals-response.json)

LLM 본문만 있는 예시: [proposals-llm.json](examples/proposals-llm.json)

## 6. 자료 부족 시 보류

```json
{
  "result": {
    "type": "hold",
    "reason_code": "INSUFFICIENT_DATA",
    "message": "비교 기간의 주문 자료를 확인한 뒤 대응을 검토할 수 있습니다.",
    "context_refs": ["/data_quality/orders_missing_dates"],
    "required_information": ["누락 날짜의 주문 자료"]
  }
}
```

보류 코드: `INSUFFICIENT_DATA`, `CONFLICTING_DATA`, `NO_SUPPORTED_ACTION`.

현재 알려진 조건만으로 제안할 수 있는 행동이 있다면 불필요하게 전체를 보류하지 않습니다. 조건을 판매자에게 확인할 수 있다면 questions를 사용합니다.

## 7. 출력 하네스에서 확인할 항목

- JSON 형식과 result.type별 필수 필드가 맞는지.
- `context_refs`가 해당 Context 안에 실제로 존재하는지. 경로는 `/`로 시작하는 JSON Pointer이며 해당 `context_id` 안에서 해석.
- `evidence_refs`와 `hypothesis_refs`가 실제 자료·결과에 있는지.
- 수치·단위·기간이 계산 결과와 맞는지. 자료가 미확보인 수치를 생성하지 않았는지.
- 이미 답한 조건을 다시 질문하거나, 예산·제작 여력과 충돌하는 행동을 제안했는지.
- 관측 변화와 원인 가설을 구분했는지.
- 허용된 action_code를 사용했는지.

형식·참조·수치 대조는 코드로 확인할 수 있습니다. 자유 문장의 의미와 제안 적절성은 별도 평가 항목입니다. 아래 Pydantic 모델은 형식과 일부 구조 일관성을 확인하며, 이 목록 전체를 검증하는 하네스는 다음 개발 범위입니다.

## 8. 역할 연결

| 담당 | 이 규격에서 맡을 부분 |
|---|---|
| 입력부 | Context의 조건 키·분석 경로·근거 연결값 제공. 답변을 반영한 Context 반환 |
| 출력부 | LLM 질문·제안 생성, ID 발급, 출력 검증, 답변 반영, 생성·선택·실행 기록 |
| 도메인·평가 | 필요한 질문·행동 코드·적용 조건·평가 사례·검증 기준 확정 |

수락·거절과 실제 실행은 별도 기록입니다. 실행 확인 방식·성과 관측 지표·관측 기간은 action_code별 도메인 설정으로 연결할 예정입니다. LLM이 임의로 API 검증 가능 여부를 결정하지 않습니다.

## 규격 파일

- [LLM 생성 본문 JSON Schema](llm-result.schema.json)
- [검증 후 공개 응답 JSON Schema](generation-response.schema.json)
- [판매자 답변 JSON Schema](question-answers.schema.json)
- Python 형식 검사 모델: `src/cmo_context/output_contract.py`

명세·예시 재생성: `.venv/bin/python scripts/export_output_contract.py`
