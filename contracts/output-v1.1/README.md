# 의사결정 생성·검증 규격 v1.1

판매자 조건을 확인한 Context를 입력으로 받아 대응 제안을 생성합니다. 정형 질문과 답변은 이 호출 전에 처리합니다. 질문 화면·질문 묶음 저장은 아직 제공하지 않습니다.

## 연결 순서

1. 입력 담당자의 분석 Context로 필요한 정형 질문을 표시하고 답변을 받습니다.
2. 알고 있는 조건 전체를 `POST /products/{id}/context`에 전달합니다.
3. 반환된 `context_id`를 `POST /generations`에 전달합니다. 다른 입력 서버를 사용한다면 Context 전체를 `context` 필드로 전달합니다.
4. 서버가 생성 ID·입력 연결값을 먼저 저장하고 모델을 호출합니다.
5. 출력 검증 실패 시 한 번 재작성합니다. 각 시도의 프롬프트·응답·검증·토큰·시간을 보관합니다.
6. 검증을 통과한 결과만 `result`로 반환합니다. `GET /generations/{id}`로 같은 기록을 다시 조회합니다.

기본 제공 모드는 `mock`입니다. 코드로 작성한 예시 응답을 반환하며 LLM 추론·네트워크 호출·과금이 없습니다. OpenAI 연결 어댑터도 구현했으나 실제 API 키로 호출한 상태는 아닙니다.

## 요청

```json
{"context_id": "ctx_입력_API에서_받은_ID"}
```

또는 `{"context": {…Context 전체…}}`입니다. 둘 중 하나만 보냅니다. Context ID에 서로 다른 자료를 덮어쓰지 않습니다.

## 응답 상태

| 상태 | 의미 |
|---|---|
| `pending` | 호출 시작 전 기록 생성. 중단된 작업은 이 상태로 남을 수 있음 |
| `completed` | 검증 통과. 대응 제안 또는 정상적인 보류 결과 |
| `validation_failed` | 재작성 후에도 검증 실패. `result`는 null |
| `provider_failed` | 인증·네트워크·거절·출력 중단 등 호출 실패. `result`는 null |

생성 ID, Context ID, 스토어·상품 ID, 모델·프롬프트·출력 정책 버전, 시도 횟수, 사용량, 처리 시간이 함께 반환됩니다. 모르는 토큰 수는 0이 아닌 null입니다. 사용량은 재작성 시도까지 합산하며, 추정 요금은 아직 계산하지 않습니다.

## 모델 출력

모델은 `{"result": …}`만 작성합니다. `result.type`은 `proposals` 또는 `hold`입니다. 과거 v1의 `questions`는 이 생성 API에서 받지 않습니다.

- `observations`: 관측 내용·Context 연결값·근거 ID·수치 연결.
- `hypotheses`: 원인 가설과 확인할 내용.
- `proposals`: 행동 코드·이유·실행 단계·기대하는 변화·변경 수치.
- `limitations`: 판단 범위의 제한.

새 생성 정책 `output-draft-0.2.0`에서는 각 제안에 `execution_plan`이 필요합니다. 과거 생성 기록은 이 필드 없이도 조회됩니다.

| 실행안 필드 | 내용 |
|---|---|
| `mode` | `change`: 구체적인 변경안, `check`: 수정 전에 확인할 작업 |
| `target` | 판매자가 찾을 수 있는 작업 위치·대상 |
| `context_refs` | 이 실행안의 근거 경로 |
| `current_text_ref`, `current_text` | 실제 입력 텍스트의 경로와 그대로 인용한 수정 대상 문구 |
| `replacement_text` | 그대로 사용할 변경 문구. 확인 작업에서는 null |
| `checks_before_execution` | 실행 전 확인 사항 또는 확인할 항목·다음 행동 |
| `completion_check` | 작업 완료를 판단할 기준 |
| `record_fields` | 실제 변경 전후 내용·실행 날짜 등 남길 기록 |
| `follow_up_metric_refs` | 이후 관측할 분석 지표 경로. 확보하지 못했으면 빈 목록 |

상세 설명 변경은 확보한 원문과 변경 문구가 모두 필요합니다. 원문은 연결된 Context 텍스트의 일부인지 대조합니다. 배송 원문이나 실제 납기가 없으면 확인 작업 또는 보류로 처리합니다. 숫자가 있는 원문 인용은 허용하지만 생성 문구의 숫자는 기존 수치 검증 정책으로 제한합니다. 가격·광고비는 `parameters`에서 표시합니다.

MVP와 워크벤치에는 현재 문구·변경 문구·작업 위치·완료 기준을 표시합니다. 선택·실행 테이블의 제안 JSON에 전체 실행안을 보존하므로 DB 컬럼 추가가 필요하지 않습니다. 수락이나 제안 문구를 실제 실행 내용으로 자동 기록하지 않습니다.

이 규격은 구체성을 요구하고 원문·지표 연결을 검사합니다. 변경 문구의 모든 사실, 마케팅 타당성이나 성과 개선까지 보장하지는 않습니다.


수치 연결 예시:

```json
{
  "metric_ref": "/analysis/orders/initial_quantity",
  "field": "recent",
  "value": "28",
  "unit": "개"
}
```

화면은 `metric_ref`와 `field`로 원래 분석값을 조회해서 표시합니다. 자유 문장의 숫자는 첫 버전에서 제한하며, 값·단위가 있는 `numeric_claims`와 `parameters`로 전달합니다. 날짜나 숫자가 포함된 상품명까지 문장에 쓰려면 이 검사 정책을 별도로 확장해야 합니다.

## 현재 출력 하네스

| 검사 | 처리 |
|---|---|
| JSON 형식·필수 필드·행동 코드 | Pydantic 스키마 대조 |
| Context·근거 연결값 | 실제 존재 여부 확인 |
| 구조화 수치·단위 | 현재 Context의 해당 지표와 대조 |
| 행동별 필요 조건 | `config/output.v1.json`에서 조건 확인 |
| 광고 검토·변경 | 상품 광고 연결 자료가 없으면 제한 |
| 광고비 증액 | 추가 예산·양수 공급 여력 확인, 변경액과 추가 예산 대조 |
| 가격·예산 변경 수치 | 행동 코드와 parameters 일치 확인 |
| 검사 실패 | 설정된 횟수만 재작성하고 실패 결과는 공개하지 않음 |

`passed`는 위 검사를 통과했다는 의미입니다. 자유 문장의 상품 사실·원인 설명·마케팅 적절성을 모두 판별한 결과는 아닙니다. 예산 적용 기간, 변경 권한 목록, 새로운 판매자 조건은 팀의 규격 합의 후 검사에 추가해야 합니다.

## 저장 위치

- `var/contexts.sqlite3`: 입력 Context 원본.
- `var/generations.sqlite3`: 생성 기록과 시도별 프롬프트·원응답·검증 결과.
- `/generations/{id}/attempts`: 개발·평가용 시도 기록 조회. 판매자 화면에는 이 내부 기록을 그대로 표시하지 않습니다.

새 시도 기록은 호출 당시 `messages`, `prompt_version`, `output_policy`, `output_policy_digest`, `output_schema`를 함께 보관합니다. 코드·규칙이 바뀌어도 과거 호출에 사용한 자료를 확인할 수 있습니다.

개발용 UI: `/workbench`. `POST /output/preview`는 생성 요청과 동일한 Context 입력으로 프롬프트·정책·스키마를 반환합니다. `POST /output/validate`는 같은 입력에 `raw_output` 문자열을 추가해 하네스만 검사하며 `persisted: false`를 반환합니다. 두 요청 모두 모델을 호출하지 않습니다. 수동 검사는 현재 정책을 사용하고, 기존 생성·시도 기록을 덮어쓰지 않습니다. `GET /generations?limit=20&offset=0`은 최신순 목록과 다음 `next_offset`을 반환합니다.

판매자 선택·실제 실행·반영 확인·성과 관측·재사용 사례는 `lifecycle.py`와 Cloudflare의 `lifecycle.mjs`에서 생성 기록에 연결합니다. 실행안은 제안 JSON과 함께 보존하며, 실제 적용 여부와 내용은 판매자가 별도로 기록합니다.

## 코드 위치

| 내용 | 파일 |
|---|---|
| 공통 입출력 형식 | `src/cmo_context/decision_contract.py` |
| 프롬프트 조립 | `src/cmo_context/prompts.py` |
| 목·실제 모델 교체 | `src/cmo_context/llm_provider.py` |
| 출력 검사 | `src/cmo_context/output_harness.py` |
| 재작성·생성 처리 | `src/cmo_context/generation_service.py` |
| SQLite 적재 | `src/cmo_context/generation_storage.py` |

OpenAI 어댑터는 [공식 Structured Outputs 명세](https://developers.openai.com/api/docs/guides/structured-outputs)의 Responses `text.format`을 사용합니다. 모델 선택은 확정하지 않았습니다.

실행 예제: `scripts/demo_generation.py`. 명세 재생성: `scripts/export_decision_contract.py`.
