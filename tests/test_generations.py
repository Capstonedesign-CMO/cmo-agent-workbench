import copy
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from cmo_context.api import create_app
from cmo_context.decision_contract import DecisionLLMResult, Usage
from cmo_context.llm_provider import MockDecisionModel, ModelReply, OpenAIResponsesModel, ProviderError
from cmo_context.models import Context
from cmo_context.output_harness import check_output, load_output_policy
from cmo_context.prompts import build_messages, strict_schema


ANSWERS = {"seller_conditions": {"goal": "납기 유지", "additional_weekly_capacity": 0,
                                  "advertising_budget_won": "100000", "promotion_active": False}}

def test_cmo_can_reconsider_weekly_candidate_without_changing_the_facts(workspace):
    context = setup_context(workspace)
    policy = load_output_policy(create_app.__globals__["PROJECT_ROOT"] / "config/output.v1.json")[0]
    policy.interpretation_mode = "cmo"
    result = fixture_result(context, policy)
    context.analysis.store_planning = {"weekly_task_request": {
        "action_code": "UPDATE_PRODUCT_DESCRIPTION",
        "follow_up_metrics": [{"context_ref": "/analysis/advertising/metrics/cost"}],
    }}
    _, validation = check_output(json.dumps(result), context, policy)
    assert not any("이번 주" in i.message for i in validation.issues)
    result["result"]["observations"][0]["numeric_claims"][0]["value"] = "999999"
    _, validation = check_output(json.dumps(result), context, policy)
    assert any(i.code == "VALUE_MISMATCH" for i in validation.issues)



def setup_context(workspace):
    data, policy_path, db = workspace
    with TestClient(create_app(data, policy_path, db, llm_model=MockDecisionModel())) as client:
        return Context.model_validate(client.post("/products/1001/context", json=ANSWERS).json())


def fixture_result(context, policy):
    return json.loads(MockDecisionModel().generate(build_messages(context, policy)).text)


def test_weekly_task_blocks_unrelated_actions_and_missing_tracking(workspace):
    context = setup_context(workspace)
    policy = load_output_policy(create_app.__globals__["PROJECT_ROOT"] / "config/output.v1.json")[0]
    policy.interpretation_mode = "bounded"
    result = fixture_result(context, policy)
    context.analysis.store_planning = {"weekly_task_request": {
        "action_code": "UPDATE_PRODUCT_DESCRIPTION",
        "follow_up_metrics": [{"context_ref": "/analysis/orders/initial_quantity"}],
    }}
    result["result"]["proposals"][0]["execution_plan"]["follow_up_metric_refs"] = []
    _, validation = check_output(json.dumps(result), context, policy)
    assert any(i.code == "CONDITION_CONFLICT" and "이번 주" in i.message for i in validation.issues)
    assert any(i.path.endswith("follow_up_metric_refs") for i in validation.issues)


def test_weekly_prompt_scopes_pair_details_without_changing_archived_context(workspace):
    context = setup_context(workspace)
    policy = load_output_policy(create_app.__globals__["PROJECT_ROOT"] / "config/output.v1.json")[0]
    policy.interpretation_mode = "bounded"
    context.analysis.customer_purchase = {"associations": {"coverage_status": "partial", "total_pair_count": 4,
        "metrics": {"eligible_orders": {"recent": "98", "unit": "건"}},
        "pairs": [{"pair_key": str(i), "companion_product": {"name": f"상품 {i}"}} for i in range(4)]}}
    context.analysis.store_planning = {"weekly_task_request": {"kind": "sales_review"}}
    before = context.model_dump(mode="json")
    sent = json.loads(build_messages(context, policy)[1]["content"].split("\n", 1)[1])
    assert sent["analysis"]["customer_purchase"]["associations"]["pairs"] == []
    assert sent["analysis"]["customer_purchase"]["associations"]["metrics"]["eligible_orders"]["recent"] == "98"
    assert context.model_dump(mode="json") == before
    context.analysis.store_planning["weekly_task_request"] = {"kind": "pair_intro", "relationship": {"pair_key": "3"}}
    sent = json.loads(build_messages(context, policy)[1]["content"].split("\n", 1)[1])
    assert [p["pair_key"] for p in sent["analysis"]["customer_purchase"]["associations"]["pairs"]] == ["3"]


def test_rounded_claim_reports_expected_value_without_relaxing_validation(workspace):
    context = setup_context(workspace)
    policy = load_output_policy(create_app.__globals__["PROJECT_ROOT"] / "config/output.v1.json")[0]
    result = fixture_result(context, policy)
    observation = result["result"]["observations"][0]
    ref = "/analysis/advertising/metrics/observed_purchase_cvr_percent"
    observation["context_refs"].append(ref)
    observation["evidence_refs"].extend(context.analysis.advertising.metrics["observed_purchase_cvr_percent"].evidence_refs)
    observation["numeric_claims"].append({"metric_ref":ref,"field":"recent","value":"2.14","unit":"%"})
    _, validation = check_output(json.dumps(result), context, policy)
    mismatch = next(i for i in validation.issues if i.code == "VALUE_MISMATCH")
    assert "응답 2.14 %" in mismatch.message
    assert "Context 2.142857 %" in mismatch.message
    observation["numeric_claims"][-1]["value"] = "2.142857"
    _, validation = check_output(json.dumps(result), context, policy)
    assert validation.status == "passed"


class SequenceModel:
    provider = "test"
    model = "sequence"

    def __init__(self, replies):
        self.replies = iter(replies)
        self.messages = []

    def generate(self, messages):
        self.messages.append(copy.deepcopy(messages))
        value = next(self.replies)
        if isinstance(value, Exception):
            raise value
        return ModelReply(text=json.dumps(value, ensure_ascii=False), usage=Usage(input_tokens=10, output_tokens=20))


def policy():
    from cmo_context.api import PROJECT_ROOT
    return load_output_policy(PROJECT_ROOT / "config/output.v1.json")[0]


def test_mock_generation_saved_and_reloaded_after_app_restart(workspace):
    data, policy_path, db = workspace
    with TestClient(create_app(data, policy_path, db, llm_model=MockDecisionModel())) as client:
        ctx = client.post("/products/1001/context", json=ANSWERS).json()
        record = client.post("/generations", json={"context_id": ctx["context_id"]}).json()
        assert record["status"] == "completed"
        assert record["provider"] == "mock"
        assert record["result"]["proposals"][0]["action_code"] == "CHECK_DELIVERY_NOTICE"
        assert record["context_id"] == ctx["context_id"]
        assert record["usage"]["input_tokens"] is None
    with TestClient(create_app(data, policy_path, db, llm_model=MockDecisionModel())) as client:
        assert client.get("/generations/" + record["generation_id"]).json() == record
        attempt = client.get("/generations/" + record["generation_id"] + "/attempts").json()["items"][0]
        assert attempt["status"] == "passed"
        assert attempt["raw_output"]
        assert ctx["context_id"] in attempt["messages"][1]["content"]


def test_external_context_body_can_be_used_and_collision_is_rejected(workspace):
    context = setup_context(workspace).model_dump(mode="json")
    data, policy_path, db = workspace
    with TestClient(create_app(data, policy_path, db, llm_model=MockDecisionModel())) as client:
        assert client.post("/generations", json={"context": context}).json()["status"] == "completed"
        context["product"]["price"] = "999"
        assert client.post("/generations", json={"context": context}).status_code == 409


@pytest.mark.parametrize("body", [{}, {"context_id": "missing", "context": {}}])
def test_generation_requires_one_valid_context_source(client, body):
    assert client.post("/generations", json=body).status_code == 422


def test_missing_context_and_generation_return_404(client):
    assert client.post("/generations", json={"context_id": "missing"}).status_code == 404
    assert client.get("/generations/missing").status_code == 404
    assert client.get("/generations/missing/attempts").status_code == 404


@pytest.mark.parametrize("mutation,code", [
    (lambda r: r["result"]["observations"][0]["context_refs"].append("/product/does_not_exist"), "UNKNOWN_REFERENCE"),
    (lambda r: r["result"]["observations"][0]["evidence_refs"].append("E_FAKE"), "UNKNOWN_REFERENCE"),
    (lambda r: r["result"]["observations"][0]["numeric_claims"][0].update(value="999"), "VALUE_MISMATCH"),
    (lambda r: r["result"]["observations"][0]["numeric_claims"][0].update(unit="원"), "VALUE_MISMATCH"),
    (lambda r: r["result"]["observations"][0].update(statement="주문이 999개 발생했습니다."), "UNBOUND_NUMBER"),
    (lambda r: r["result"]["observations"][0]["numeric_claims"][0].update(metric_ref="/product/price"), "UNKNOWN_REFERENCE"),
])
def test_harness_rejects_bad_references_values_and_unbound_prose(workspace, mutation, code):
    ctx = setup_context(workspace)
    rule = policy()
    raw = fixture_result(ctx, rule)
    mutation(raw)
    _, validation = check_output(json.dumps(raw), ctx, rule)
    assert code in [i.code for i in validation.issues]


def test_budget_increase_conflicts_with_zero_capacity_but_decrease_does_not(workspace):
    ctx = setup_context(workspace)
    rule = policy()
    raw = fixture_result(ctx, rule)
    proposal = raw["result"]["proposals"][0]
    proposal["action_code"] = "ADJUST_AD_BUDGET"
    proposal["parameters"]["budget_change_won"] = "10000"
    _, validation = check_output(json.dumps(raw), ctx, rule)
    assert "CONDITION_CONFLICT" in [i.code for i in validation.issues]
    proposal["parameters"]["budget_change_won"] = "-10000"
    assert check_output(json.dumps(raw), ctx, rule)[1].status == "passed"


def test_ad_review_without_ad_mapping_fails(workspace):
    ctx = setup_context(workspace)
    ctx.analysis.advertising.status = "unavailable"
    raw = fixture_result(ctx, policy())
    raw["result"]["proposals"][0]["action_code"] = "REVIEW_AD_SETTINGS"
    assert "CONDITION_CONFLICT" in [i.code for i in check_output(json.dumps(raw), ctx, policy())[1].issues]


def test_questions_not_accepted_as_decision_result(workspace):
    ctx = setup_context(workspace)
    body, validation = check_output('{"result":{"type":"questions","questions":[]}}', ctx, policy())
    assert body is None
    assert validation.status == "failed"


def test_rewrite_persists_both_attempts_and_total_usage(workspace):
    ctx = setup_context(workspace)
    good = fixture_result(ctx, policy())
    bad = copy.deepcopy(good)
    bad["result"]["observations"][0]["numeric_claims"][0]["value"] = "999"
    model = SequenceModel([bad, good])
    data, policy_path, db = workspace
    app = create_app(data, policy_path, db, llm_model=model)
    with TestClient(app) as client:
        record = client.post("/generations", json={"context_id": ctx.context_id}).json()
    assert record["status"] == "completed"
    assert record["attempt_count"] == 2
    assert record["usage"]["input_tokens"] == 20
    assert record["usage"]["output_tokens"] == 40
    attempts = app.state.generations.archive.attempts(record["generation_id"])
    assert [a["status"] for a in attempts] == ["failed", "passed"]
    assert "VALUE_MISMATCH" in model.messages[1][-1]["content"]


def test_rewrite_limit_exhausted_never_exposes_bad_result(workspace):
    ctx = setup_context(workspace)
    bad = fixture_result(ctx, policy())
    bad["result"]["observations"][0]["numeric_claims"][0]["value"] = "999"
    data, policy_path, db = workspace
    with TestClient(create_app(data, policy_path, db, llm_model=SequenceModel([bad, bad]))) as client:
        record = client.post("/generations", json={"context_id": ctx.context_id}).json()
        assert record["status"] == "validation_failed"
        assert record["result"] is None
        assert record["attempt_count"] == 2
        assert client.get("/generations/" + record["generation_id"]).json()["result"] is None


def test_provider_failure_saved_without_secret(workspace):
    ctx = setup_context(workspace)
    data, policy_path, db = workspace
    with TestClient(create_app(data, policy_path, db, llm_model=SequenceModel([ProviderError("MODEL_HTTP_401")]))) as client:
        record = client.post("/generations", json={"context_id": ctx.context_id}).json()
        assert record["status"] == "provider_failed"
        assert record["result"] is None
        assert record["error_code"] == "MODEL_HTTP_401"
        attempts = client.get("/generations/" + record["generation_id"] + "/attempts").json()["items"]
        assert attempts[0]["error_code"] == "MODEL_HTTP_401"


def test_missing_goal_is_normal_hold_not_validation_failure(client):
    ctx = client.get("/products/1001/context").json()
    record = client.post("/generations", json={"context_id": ctx["context_id"]}).json()
    assert record["status"] == "completed"
    assert record["result"]["type"] == "hold"
    assert record["validation"]["status"] == "passed"


def test_openai_adapter_with_fake_transport_is_structured_and_does_not_leak_key(workspace):
    ctx = setup_context(workspace)
    result = fixture_result(ctx, policy())

    def handler(request):
        payload = json.loads(request.content)
        assert str(request.url) == "https://api.openai.com/v1/responses"
        assert payload["store"] is False
        assert payload["text"]["format"]["strict"] is True
        assert payload["model"] == "test-model"
        assert request.headers["authorization"] == "Bearer test-key"
        return httpx.Response(200, json={"id": "resp_test", "status": "completed",
                                       "output": [{"type": "message", "content": [{"type": "output_text", "text": json.dumps(result)}]}],
                                       "usage": {"input_tokens": 100, "output_tokens": 50, "input_tokens_details": {"cached_tokens": 20}}})

    model = OpenAIResponsesModel("test-model", "test-key", transport=httpx.MockTransport(handler))
    reply = model.generate(build_messages(ctx, policy()))
    DecisionLLMResult.model_validate_json(reply.text)
    assert reply.usage.input_tokens == 100
    assert reply.usage.cached_input_tokens == 20


def test_openai_missing_key_never_makes_a_request():
    model = OpenAIResponsesModel("model", "")
    with pytest.raises(ProviderError, match="MODEL_NOT_CONFIGURED"):
        model.generate([])


@pytest.mark.parametrize("response,code", [
    ({"status": "incomplete", "output": []}, "MODEL_INCOMPLETE"),
    ({"status": "completed", "output": []}, "MODEL_EMPTY_OUTPUT"),
    ({"status": "completed", "output": [{"type": "message", "content": [{"type": "refusal", "refusal": "no"}]}]}, "MODEL_REFUSAL"),
])
def test_openai_non_answer_is_not_treated_as_a_valid_generation(response, code):
    transport = httpx.MockTransport(lambda req: httpx.Response(200, json=response))
    model = OpenAIResponsesModel("test-model", "test-key", transport=transport)
    with pytest.raises(ProviderError, match=code):
        model.generate([])


def test_strict_schema_requires_all_properties_and_removes_discriminator():
    def visit(node):
        if isinstance(node, dict):
            assert "discriminator" not in node
            assert "default" not in node
            if node.get("type") == "object":
                assert set(node["required"]) == set(node["properties"])
                assert node["additionalProperties"] is False
            for value in node.values():
                visit(value)
        elif isinstance(node, list):
            for value in node:
                visit(value)
    visit(strict_schema())


def test_incomplete_response_preserves_reported_usage_and_partial_output(workspace):
    ctx = setup_context(workspace)
    transport = httpx.MockTransport(lambda req: httpx.Response(200, json={
        "id": "resp_partial", "status": "incomplete",
        "output": [{"type": "message", "content": [{"type": "output_text", "text": '{"result":'}]}],
        "usage": {"input_tokens": 100, "output_tokens": 25}}))
    model = OpenAIResponsesModel("test-model", "test-key", transport=transport)
    data, policy_path, db = workspace
    app = create_app(data, policy_path, db, llm_model=model)
    with TestClient(app) as client:
        record = client.post("/generations", json={"context_id": ctx.context_id}).json()
    assert record["status"] == "provider_failed"
    assert record["usage"]["output_tokens"] == 25
    attempt = app.state.generations.archive.attempts(record["generation_id"])[0]
    assert attempt["provider_response_id"] == "resp_partial"
    assert attempt["raw_output"] == '{"result":'


def test_sparse_sales_context_reference_error_is_actionable_and_not_auto_accepted(workspace):
    ctx = setup_context(workspace)
    ctx.product.sale_status = 'OUTOFSTOCK'
    from decimal import Decimal
    ctx.product.stock_quantity = Decimal('0')
    metric = ctx.analysis.orders.initial_quantity.model_copy(update={
        'previous':None,'recent':None,'difference':None,'change_percent':None,
        'status':'unavailable','reason':'연결된 판매분석 자료 부족','evidence_refs':[]})
    from cmo_context.models import SalesReportAnalysis
    ctx.analysis.sales_report = SalesReportAnalysis(source='판매분석 파일',period_end=ctx.periods.recent.end,
        metrics={'paid_quantity':metric},weekly=[],interpretation='지표 정의')
    from cmo_context.prompt_references import reference_catalog
    catalogue = json.loads(build_messages(ctx,policy())[0]['content'].split('적용 지침:\n')[1])['available_context_refs']
    assert catalogue['format'] == 'json-pointer-tree-v1'
    assert catalogue['paths']['analysis']['sales_report']['metrics']['paid_quantity'] is True
    refs = reference_catalog(ctx.model_dump(mode='json'))
    assert '/analysis/sales_report/metrics/paid_quantity' in refs
    assert '/analysis/sales_report/weekly' in refs
    assert '/sales_report/weekly' not in refs
    raw=fixture_result(ctx,policy())
    raw['result']['observations'][0]['context_refs']=['/sales_report/weekly']
    raw['result']['observations'][0]['numeric_claims']=[]
    _,validation=check_output(json.dumps(raw),ctx,policy())
    assert validation.status=='failed'
    message=next(i.message for i in validation.issues if i.code=='UNKNOWN_REFERENCE')
    assert '없는 연결값: /sales_report/weekly' in message
    assert '실제 경로: /analysis/sales_report/weekly' in message
    raw['result']['observations'][0]['context_refs']=['/analysis/sales_report/metrics/paid_quantity']
    raw['result']['observations'][0]['numeric_claims']=[{
        'metric_ref':'/analysis/sales_report/metrics/paid_quantity','field':'recent','value':'0','unit':'개'}]
    assert 'VALUE_MISMATCH' in [i.code for i in check_output(json.dumps(raw),ctx,policy())[1].issues]
    hold={'result':{'type':'hold','reason_code':'INSUFFICIENT_DATA',
        'message':'실적을 비교할 자료가 부족합니다. 재고와 제작 가능 여부를 먼저 확인해 주세요.',
        'context_refs':['/analysis/sales_report/metrics/paid_quantity','/product/sale_status'],
        'required_information':['현재 판매 상태','실제 제작 가능 여부']}}
    assert check_output(json.dumps(hold),ctx,policy())[1].status=='passed'


def test_sparse_weekly_values_are_masked_and_not_accepted_as_full_period_evidence(workspace):
    ctx=setup_context(workspace)
    from cmo_context.models import SalesReportAnalysis
    ctx.analysis.sales_report=SalesReportAnalysis(source='파일',period_end=ctx.periods.recent.end,
        metrics={},weekly=[{'week':'2026-07-18','units':0,'views':1,'observed_days':1,'expected_days':7}],interpretation='지표 정의')
    messages=build_messages(ctx,policy())
    sent=json.loads(messages[1]['content'].split('\n',1)[1])
    assert sent['analysis']['sales_report']['weekly'][0]['units'] is None
    assert ctx.analysis.sales_report.weekly[0]['units']==0  # The source snapshot stays intact.
    raw=fixture_result(ctx,policy())
    obs=raw['result']['observations'][0]
    obs.update(statement='최근 비교 기간 동안 결제 수량이 발생하지 않았습니다.',
        context_refs=['/analysis/sales_report/weekly'],numeric_claims=[])
    validation=check_output(json.dumps(raw),ctx,policy())[1]
    assert validation.status=='failed'
    assert any('관측 날짜 누락' in i.message for i in validation.issues)
    obs.update(statement='관측 날짜가 누락되어 실적 비교에 제약이 있습니다.',context_refs=['/data_quality/warnings'])
    assert check_output(json.dumps(raw),ctx,policy())[1].status=='passed'


def concrete_description_result(context, rule):
    raw = fixture_result(context, rule)
    proposal = raw["result"]["proposals"][0]
    proposal["action_code"] = "UPDATE_PRODUCT_DESCRIPTION"
    proposal["execution_plan"] = {
        "mode": "change", "target": "상품 상세 설명의 주문 제작 안내 문단",
        "context_refs": ["/product/detail_text", "/seller_conditions/goal"],
        "current_text_ref": "/product/detail_text", "current_text": "주문 후 제작하는 상품입니다.",
        "replacement_text": "이 상품은 주문 후 제작합니다.",
        "checks_before_execution": ["주문 제작 방식이 현재도 적용되는지 확인합니다."],
        "completion_check": "저장한 상세 설명에 변경 문구가 표시되는지 확인합니다.",
        "record_fields": ["실제 변경 전후 문구", "실행 날짜"],
        "follow_up_metric_refs": ["/analysis/orders/initial_quantity"],
    }
    return raw


def test_grounded_copy_change_and_historical_output_compatibility(workspace):
    ctx = setup_context(workspace)
    rule = policy()
    raw = concrete_description_result(ctx, rule)
    assert check_output(json.dumps(raw), ctx, rule)[1].status == "passed"
    del raw["result"]["proposals"][0]["execution_plan"]
    # Historical records remain readable, but generic new outputs need a plan.
    assert DecisionLLMResult.model_validate(raw).result.proposals[0].execution_plan is None
    assert any(i.code == "MISSING_CONDITION" for i in check_output(json.dumps(raw), ctx, rule)[1].issues)


@pytest.mark.parametrize("change,code", [
    ({"current_text": "배송은 당일 발송합니다."}, "VALUE_MISMATCH"),
    ({"current_text_ref": "/product/name"}, "VALUE_MISMATCH"),
    ({"replacement_text": None}, "MISSING_CONDITION"),
    ({"replacement_text": "안내된 기간이 소요됩니다."}, "MISSING_CONDITION"),
    ({"replacement_text": "제작 후 3일 이내 배송합니다."}, "UNSUPPORTED_FACT"),
    ({"replacement_text": "주문 후 제작하는 상품입니다."}, "VALUE_MISMATCH"),
    ({"mode": "check", "replacement_text": None}, "CONDITION_CONFLICT"),
    ({"follow_up_metric_refs": ["/product/price"]}, "UNKNOWN_REFERENCE"),
])
def test_actionable_copy_rejects_fabricated_source_and_invalid_tracking(workspace, change, code):
    ctx = setup_context(workspace)
    rule = policy()
    raw = concrete_description_result(ctx, rule)
    raw["result"]["proposals"][0]["execution_plan"].update(change)
    assert any(i.code == code for i in check_output(json.dumps(raw), ctx, rule)[1].issues)


def test_copy_plan_survives_generation_selection_and_execution_storage(workspace):
    from uuid import uuid4
    ctx = setup_context(workspace)
    raw = concrete_description_result(ctx, policy())
    data, policy_path, db = workspace
    with TestClient(create_app(data, policy_path, db, llm_model=SequenceModel([raw]))) as client:
        gen = client.post("/generations", json={"context": ctx.model_dump(mode="json")}).json()
        assert gen["status"] == "completed"
        decision = client.post("/decisions", json={"generation_id": gen["generation_id"], "proposal_id": "p1", "choice": "accept", "idempotency_key": uuid4().hex}).json()
        execution = client.post("/executions", json={"decision_id": decision["id"], "state": "planned", "idempotency_key": uuid4().hex}).json()
        saved = client.get("/executions/" + execution["id"]).json()["execution"]
        assert saved["proposal"]["execution_plan"] == gen["result"]["proposals"][0]["execution_plan"]
        assert saved["state"] == "planned" and saved["executed_at"] is None
