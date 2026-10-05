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


def setup_context(workspace):
    data, policy_path, db = workspace
    with TestClient(create_app(data, policy_path, db, llm_model=MockDecisionModel())) as client:
        return Context.model_validate(client.post("/products/1001/context", json=ANSWERS).json())


def fixture_result(context, policy):
    return json.loads(MockDecisionModel().generate(build_messages(context, policy)).text)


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
