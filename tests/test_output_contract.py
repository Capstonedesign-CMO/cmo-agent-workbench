import json

import pytest
from pydantic import ValidationError

from cmo_context.api import PROJECT_ROOT
from cmo_context.models import ContextRequest
from cmo_context.output_contract import GenerationResponse, LLMResult, QuestionAnswers

EXAMPLES = PROJECT_ROOT / "contracts/output-v1/examples"


def example(name):
    return json.loads((EXAMPLES / name).read_text())


@pytest.mark.parametrize("name,model", [
    ("questions-response.json", GenerationResponse),
    ("proposals-response.json", GenerationResponse),
    ("question-answers.json", QuestionAnswers),
    ("context-request-from-answers.json", ContextRequest),
    ("questions-llm.json", LLMResult), ("proposals-llm.json", LLMResult),
])
def test_shared_examples_follow_declared_format(name, model):
    model.model_validate(example(name))


def test_llm_cannot_self_certify_or_assign_server_id():
    body = example("questions-llm.json")
    body["generation_id"] = "model-invented-id"
    body["validation"] = {"status": "passed", "issues": []}
    with pytest.raises(ValidationError):
        LLMResult.model_validate(body)


def test_failed_public_response_cannot_contain_unchecked_result():
    body = example("proposals-response.json")
    body["validation"] = {"status": "failed", "issues": [{"code": "CONDITION_CONFLICT", "path": "/result/proposals/0", "message": "조건 충돌"}]}
    with pytest.raises(ValidationError):
        GenerationResponse.model_validate(body)
    body["result"] = None
    assert GenerationResponse.model_validate(body).result is None


def test_unknown_answer_is_not_known_zero():
    body = example("question-answers.json")
    body["answers"][1]["answer_status"] = "unknown"
    with pytest.raises(ValidationError):
        QuestionAnswers.model_validate(body)
    body["answers"][1]["value"] = None
    assert QuestionAnswers.model_validate(body).answers[1].value is None


def test_boolean_choice_not_coerced_into_quantity():
    body = example("questions-llm.json")
    body["result"]["questions"][1]["options"][0]["value"] = False
    with pytest.raises(ValidationError):
        LLMResult.model_validate(body)


def test_references_to_missing_local_hypotheses_rejected():
    body = example("proposals-llm.json")
    body["result"]["proposals"][0]["hypothesis_refs"] = ["h999"]
    with pytest.raises(ValidationError):
        LLMResult.model_validate(body)


def test_single_choice_allows_unknown_and_unique_targets():
    body = example("questions-llm.json")
    body["result"]["questions"][0]["options"] = [o for o in body["result"]["questions"][0]["options"] if o["mode"] != "unknown"]
    with pytest.raises(ValidationError):
        LLMResult.model_validate(body)


def test_example_answers_can_be_sent_as_input_context(client):
    questions = example("questions-response.json")["result"]["questions"]
    lookup = {q["question_id"]: q for q in questions}
    conditions = {}
    for answer in example("question-answers.json")["answers"]:
        question = lookup[answer["question_id"]]
        conditions[question["target_key"]] = answer["value"]
    response = client.post("/products/1001/context", json={"seller_conditions": conditions})
    assert response.status_code == 200
    assert response.json()["seller_conditions"]["additional_weekly_capacity"] == 0
    assert response.json()["missing_information"] == []


def resolve_pointer(document, pointer):
    for part in pointer.lstrip("/").split("/"):
        key = part.replace("~1", "/").replace("~0", "~")
        document = document[int(key)] if isinstance(document, list) else document[key]
    return document


def test_example_context_references_exist_in_matching_input(client):
    initial = client.get("/products/1001/context").json()
    answered = client.post("/products/1001/context", json=example("context-request-from-answers.json")).json()
    for public, context in [(example("questions-response.json"), initial),
                            (example("proposals-response.json"), answered)]:
        assert public["context_id"] == context["context_id"]
        evidence_ids = {e["evidence_id"] for e in context["evidence"]}
        for rows in public["result"].values():
            if not isinstance(rows, list):
                continue
            for item in rows:
                if not isinstance(item, dict):
                    continue
                for pointer in item.get("context_refs", []):
                    resolve_pointer(context, pointer)
                assert set(item.get("evidence_refs", [])).issubset(evidence_ids)
