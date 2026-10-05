"""Export shareable schemas/examples for a proposed output contract, without LLM calls."""
import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from fastapi.testclient import TestClient
from cmo_context.api import create_app
from cmo_context.models import ContextRequest
from cmo_context.output_contract import GenerationResponse, LLMResult, QuestionAnswers


def write(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(body, ensure_ascii=False, indent=2) + "\n")


DEST = ROOT / "contracts/output-v1"
for filename, model in [("llm-result.schema.json", LLMResult),
                        ("generation-response.schema.json", GenerationResponse),
                        ("question-answers.schema.json", QuestionAnswers)]:
    write(DEST / filename, model.model_json_schema())

with TemporaryDirectory() as tmp:
    app = create_app(ROOT / "fixtures/demo", ROOT / "config/domain.v1.json", Path(tmp) / "contexts.sqlite3")
    with TestClient(app) as client:
        initial = client.get("/products/1001/context").json()
        request = {"seller_conditions": {"goal": "납기 유지", "advertising_budget_won": "100000",
                                          "additional_weekly_capacity": 0, "promotion_active": False}}
        answered = client.post("/products/1001/context", json=request).json()

question_result = {"type": "questions", "questions": [
    {"question_id": "q1", "target_key": "goal", "question": "이번 점검에서 가장 우선하는 목표는 무엇인가요?",
     "reason": "판매자 목표에 맞춰 대응 후보를 비교하기 위해 필요합니다.",
     "context_refs": ["/seller_conditions/goal"], "input_type": "single_choice", "allow_unknown": True,
     "options": [{"option_id": "restore_orders", "label": "주문 회복", "mode": "fixed", "value": "주문 회복"},
                 {"option_id": "keep_lead_time", "label": "납기 유지", "mode": "fixed", "value": "납기 유지"},
                 {"option_id": "custom", "label": "직접 입력", "mode": "custom", "value": None},
                 {"option_id": "unknown", "label": "아직 정하지 못했어요", "mode": "unknown", "value": None}]},
    {"question_id": "q2", "target_key": "additional_weekly_capacity",
     "question": "일주일에 추가로 제작·공급할 수 있는 수량이 있나요?",
     "reason": "주문을 늘리는 대응이 제작·공급 여력과 충돌하는지 확인하기 위해 필요합니다.",
     "context_refs": ["/seller_conditions/additional_weekly_capacity", "/analysis/orders/initial_quantity"],
     "input_type": "single_choice", "allow_unknown": True,
     "options": [{"option_id": "none", "label": "추가 공급은 어려워요", "mode": "fixed", "value": 0},
                 {"option_id": "custom", "label": "가능한 수량 입력", "mode": "custom", "value": None},
                 {"option_id": "unknown", "label": "아직 확인하지 못했어요", "mode": "unknown", "value": None}]},
    {"question_id": "q3", "target_key": "advertising_budget_won", "question": "이번 대응에 사용할 수 있는 추가 광고 예산은 얼마인가요?",
     "reason": "추가 광고비를 제안하기 전에 사용 가능한 예산을 확인하기 위해 필요합니다.",
     "context_refs": ["/seller_conditions/advertising_budget_won"], "input_type": "number", "options": [], "allow_unknown": True},
    {"question_id": "q4", "target_key": "promotion_active", "question": "현재 진행 중인 할인이나 행사가 있나요?",
     "reason": "주문 변화와 함께 확인할 운영 상황입니다. 행사 기간은 별도 운영 기록으로 남깁니다.",
     "context_refs": ["/seller_conditions/promotion_active", "/analysis/orders/initial_quantity"],
     "input_type": "single_choice", "allow_unknown": True,
     "options": [{"option_id": "active", "label": "진행 중이에요", "mode": "fixed", "value": True},
                 {"option_id": "inactive", "label": "진행 중인 행사는 없어요", "mode": "fixed", "value": False},
                 {"option_id": "unknown", "label": "확인이 필요해요", "mode": "unknown", "value": None}]}
]}

proposal_result = {"type": "proposals", "observations": [
    {"observation_id": "o1", "statement": "이전 기간보다 최초 주문 수량이 감소했습니다.",
     "context_refs": ["/analysis/orders/initial_quantity"], "evidence_refs": ["E_ORDERS_1001"]},
    {"observation_id": "o2", "statement": "연결된 광고에서도 클릭 감소가 관측됐습니다.",
     "context_refs": ["/analysis/advertising/metrics/clicks"], "evidence_refs": ["E_ADS_1001"]},
    {"observation_id": "o3", "statement": "판매자는 현재 추가 공급이 어렵다고 답했습니다.",
     "context_refs": ["/seller_conditions/additional_weekly_capacity"], "evidence_refs": []}
], "hypotheses": [
    {"hypothesis_id": "h1", "statement": "광고 클릭 감소가 주문 감소와 관련됐을 가능성이 있습니다.",
     "context_refs": ["/analysis/orders/initial_quantity", "/analysis/advertising/metrics/clicks"],
     "verification_needed": "같은 기간의 광고 집행 변경·행사 종료 등 운영 기록을 확인해야 합니다."}
], "proposals": [
    {"proposal_id": "p1", "action_code": "CHECK_DELIVERY_NOTICE", "priority": "high",
     "title": "제작·배송 안내와 현재 운영 조건을 먼저 확인",
     "reason": "추가 공급이 어렵고 납기 유지가 목표이므로, 수요를 확대하는 대응에 앞서 현재 안내가 실제 운영 조건과 맞는지 확인하는 방향입니다.",
     "context_refs": ["/seller_conditions/goal", "/seller_conditions/additional_weekly_capacity", "/product/detail_text"],
     "evidence_refs": ["E_PRODUCT_1001"], "hypothesis_refs": [],
     "steps": ["현재 제작·공급 여력과 상품에 안내된 제작·배송 조건을 대조합니다.",
               "실제 운영 조건과 다른 안내가 있으면 확인된 조건으로 수정합니다."],
     "intended_outcome": "실제 공급 조건과 상품 안내의 불일치를 줄이기"}
], "limitations": ["광고 클릭과 주문은 같은 구매자의 경로를 연결한 자료가 아니므로, 광고를 주문 감소의 원인으로 확정하지 않습니다."]}


def envelope(ctx, generation_id, result):
    return {"schema_version": "1.0.0", "generation_id": generation_id,
            "context_id": ctx["context_id"], "store_id": ctx["store_id"], "product_id": ctx["product"]["product_id"],
            "result": result, "validation": {"status": "passed", "issues": []}}


questions = envelope(initial, "gen_questions_demo_001", question_result)
proposals = envelope(answered, "gen_proposals_demo_002", proposal_result)
answers = {"schema_version": "1.0.0", "generation_id": "gen_questions_demo_001", "answers": [
    {"question_id": "q1", "answer_status": "answered", "selected_option_id": "keep_lead_time", "value": "납기 유지"},
    {"question_id": "q2", "answer_status": "answered", "selected_option_id": "none", "value": 0},
    {"question_id": "q3", "answer_status": "answered", "selected_option_id": None, "value": "100000"},
    {"question_id": "q4", "answer_status": "answered", "selected_option_id": "inactive", "value": False}
]}

for filename, body, model in [("questions-response.json", questions, GenerationResponse),
                               ("proposals-response.json", proposals, GenerationResponse),
                               ("question-answers.json", answers, QuestionAnswers),
                               ("context-request-from-answers.json", request, ContextRequest)]:
    model.model_validate(body)
    write(DEST / "examples" / filename, body)
for filename, body in [("questions-llm.json", question_result), ("proposals-llm.json", proposal_result)]:
    raw = {"result": body}
    LLMResult.model_validate(raw)
    write(DEST / "examples" / filename, raw)
print("Exported proposed output v1 schemas and examples; no LLM call performed")
