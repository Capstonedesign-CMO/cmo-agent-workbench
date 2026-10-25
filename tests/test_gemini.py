import copy
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from cmo_context.api import create_app
from cmo_context.gemini_contract import gemini_schema, gemini_request
from cmo_context.llm_provider import GeminiGenerateContentModel, MockDecisionModel, ProviderError, model_from_environment
from cmo_context.prompts import build_messages
from cmo_context.output_harness import load_output_policy


def response(text='{}', reason='STOP', **extra):
    return {'candidates': [{'finishReason': reason, 'content': {'parts': [
        {'text': 'private thinking', 'thought': True}, {'text': text}]}}],
        'usageMetadata': {'promptTokenCount': 10, 'candidatesTokenCount': 20, 'thoughtsTokenCount': 3},
        'responseId': 'test-id', **extra}


def test_request_and_schema_preserve_roles_and_decimal_strings():
    body = gemini_request([{'role': 'system', 'content': 'rules'}, {'role': 'user', 'content': 'input'},
                           {'role': 'assistant', 'content': 'bad'}, {'role': 'user', 'content': 'fix'}])
    assert body['systemInstruction']['parts'][0]['text'] == 'rules'
    assert [c['role'] for c in body['contents']] == ['user', 'model', 'user']
    schema = body['generationConfig']['responseFormat']['text']['schema']
    assert schema == gemini_schema()
    assert body['generationConfig']['responseFormat']['text']['mimeType'] == 'APPLICATION_JSON'
    assert '$ref' not in json.dumps(schema) and '$defs' not in json.dumps(schema)
    branches = schema['properties']['result']['anyOf']
    proposals = next(b for b in branches if 'proposals' in b['properties'])
    value = proposals['properties']['observations']['items']['properties']['numeric_claims']['items']['properties']['value']
    assert 'number' not in json.dumps(value)


def test_gemini_reply_excludes_thought_and_records_usage():
    def send(req):
        assert req.url.host == 'generativelanguage.googleapis.com'
        assert req.headers['x-goog-api-key'] == 'test-only-key'
        assert 'schema' in json.loads(req.content)['generationConfig']['responseFormat']['text']
        return httpx.Response(200, json=response())
    reply = GeminiGenerateContentModel('gemini-3.1-flash-lite', 'test-only-key', httpx.MockTransport(send)).generate(
        [{'role': 'user', 'content': 'input'}])
    assert reply.text == '{}'
    assert reply.usage.output_tokens == 23
    assert reply.provider_response_id == 'test-id'


@pytest.mark.parametrize('status,body,code', [
    (429, {'error': {'message': 'test-only-key'}}, 'MODEL_HTTP_429'),
    (403, {}, 'MODEL_HTTP_403'),
    (200, response(reason='MAX_TOKENS'), 'MODEL_INCOMPLETE'),
    (200, response(reason='SAFETY'), 'MODEL_REFUSAL'),
    (200, {'promptFeedback': {'blockReason': 'SAFETY'}}, 'MODEL_REFUSAL'),
    (200, response(text=''), 'MODEL_EMPTY_OUTPUT'),
    (200, [], 'MODEL_INVALID_RESPONSE'),
])
def test_provider_errors_hide_credentials(status, body, code):
    model = GeminiGenerateContentModel('gemini-3.1-flash-lite', 'test-only-key',
                                      httpx.MockTransport(lambda req: httpx.Response(status, json=body)))
    with pytest.raises(ProviderError) as error:
        model.generate([{'role': 'user', 'content': 'input'}])
    assert error.value.code == code
    assert 'test-only-key' not in str(error.value)


def test_environment_gemini_does_not_fall_back_to_mock(monkeypatch):
    monkeypatch.setenv('CMO_LLM_PROVIDER', 'gemini')
    monkeypatch.delenv('GEMINI_API_KEY', raising=False)
    model = model_from_environment()
    assert model.provider == 'gemini'
    with pytest.raises(ProviderError, match='MODEL_NOT_CONFIGURED'):
        model.generate([])


def test_gemini_rewrite_and_failure_are_persisted(workspace):
    data, policy_path, db = workspace
    with TestClient(create_app(data, policy_path, db, llm_model=MockDecisionModel())) as client:
        context = client.post('/products/1001/context', json={'seller_conditions': {'goal': '납기 유지', 'additional_weekly_capacity': 0}}).json()
        from cmo_context.models import Context
        policy = load_output_policy(create_app.__globals__['PROJECT_ROOT'] / 'config/output.v1.json')[0]
        good = json.loads(MockDecisionModel().generate(build_messages(Context.model_validate(context), policy)).text)
    bad = copy.deepcopy(good)
    bad['result']['observations'][0]['numeric_claims'][0]['value'] = '999'
    outputs = iter([bad, good]); requests = []
    def send(req):
        requests.append(json.loads(req.content))
        schema=requests[-1]['generationConfig']['responseFormat']['text']['schema']
        value={'reviews':[{'proposal_id':'p1','preservation':5,'grounding':5,'necessity':4,'actionability':4,'fact_checks':[],'findings':[]}]} if 'reviews' in schema.get('properties',{}) else next(outputs)
        if 'reviews' in schema.get('properties',{}):
            inp=json.loads(requests[-1]['contents'][0]['parts'][0]['text'])
            if inp.get('analytical_claims'):
                value['analysis_checks']=[{'claim_id':c['claim_id'],'grounded':True,'reason':'목 검토 응답; 실제 의미 검증 아님','source_refs':['/product/name']} for c in inp['analytical_claims']]
        return httpx.Response(200, json=response(json.dumps(value)))
    model = GeminiGenerateContentModel('gemini-3.1-flash-lite', 'test-only-key', httpx.MockTransport(send))
    with TestClient(create_app(data, policy_path, db, llm_model=model)) as client:
        record = client.post('/generations', json={'context': context}).json()
        assert record['status'] == 'completed' and record['attempt_count'] == 2
        assert record['usage']['output_tokens'] == 69
        attempts = client.get('/generations/' + record['generation_id'] + '/attempts').json()['items']
        assert [a['status'] for a in attempts] == ['failed', 'passed']
        assert requests[1]['contents'][-2]['role'] == 'model'
        assert 'VALUE_MISMATCH' in requests[1]['contents'][-1]['parts'][0]['text']
    model = GeminiGenerateContentModel('gemini-3.1-flash-lite', 'test-only-key',
                                      httpx.MockTransport(lambda req: httpx.Response(429, json={'error': {'message': 'test-only-key'}})))
    with TestClient(create_app(data, policy_path, db, llm_model=model)) as client:
        record = client.post('/generations', json={'context': context}).json()
        assert record['status'] == 'provider_failed' and record['result'] is None
        assert record['attempt_count'] == 1 and record['error_code'] == 'MODEL_HTTP_429'
        attempts = client.get('/generations/' + record['generation_id'] + '/attempts').json()['items']
        assert 'test-only-key' not in json.dumps(attempts)
