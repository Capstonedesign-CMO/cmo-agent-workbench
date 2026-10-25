"""Knowledge selection and persisted provenance, not a claim of better LLM answers."""
import copy
import json

from cmo_context.marketing_knowledge import KNOWLEDGE, select_knowledge
from cmo_context.prompts import PROMPT_VERSION


def selected_ids(document):
    return [card["id"] for card in select_knowledge(document)["cards"]]


def test_missing_materials_and_advertising_do_not_select_unrelated_guidance():
    document = {"product": {"detail_text": "  ", "detail_image_urls": [], "representative_image_url": None},
                "analysis": {"advertising": {"status": "unavailable"}}, "seller_conditions": {}, "past_cases": []}
    original = copy.deepcopy(document)
    assert selected_ids(document) == ["K02", "K03", "K05", "K10", "K01", "K14"]
    document["seller_conditions"]["advertising_budget_won"] = "0"
    assert selected_ids(document) == ["K02", "K03", "K05", "K10", "K01", "K04", "K14"]
    document["seller_conditions"] = {}
    document["product"]["detail_image_urls"] = ["https://example.com/detail.jpg"]
    assert selected_ids(document) == ["K02", "K03", "K05", "K10", "K01", "K09", "K14"]
    document["product"] = original["product"]
    select_knowledge(document)["cards"][0]["instruction"] = "changed"
    assert KNOWLEDGE["cards"][0]["instruction"] != "changed"
    assert document == original


def test_generation_preview_and_saved_attempt_use_identical_knowledge(client):
    context = client.post('/products/1001/context', json={"seller_conditions": {
        "goal": "납기 유지", "additional_weekly_capacity": 0, "advertising_budget_won": "0"}}).json()
    original = copy.deepcopy(context)
    preview = client.post('/output/preview', json={"context": context}).json()
    applied = json.loads(preview['messages'][0]['content'].split('\n적용 지침:\n', 1)[1])
    assert applied['marketing_knowledge'] == select_knowledge(context)
    assert preview['prompt_version'] == PROMPT_VERSION
    assert all('source_urls' in card for card in applied['marketing_knowledge']['cards'])
    record = client.post('/generations', json={"context": context}).json()
    assert record['status'] == 'completed'
    trace = client.get('/generations/' + record['generation_id'] + '/attempts').json()['items']
    assert trace[0]['messages'] == preview['messages']
    assert client.get('/contexts/' + context['context_id']).json() == original


def test_actual_history_and_text_select_their_guidance():
    assert selected_ids({"product": {"detail_text": "확인된 원문"},
                         "past_cases": [{"case_id": "actual"}],
                         "analysis": {"advertising": {"status": "partial"}}}) == ["K02", "K03", "K05", "K10", "K01", "K04", "K07", "K09", "K13", "K14"]
