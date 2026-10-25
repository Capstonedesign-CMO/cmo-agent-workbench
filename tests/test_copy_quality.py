import json
import httpx
from cmo_context.copy_checks import copy_numbers
from cmo_context.llm_provider import GeminiGenerateContentModel, MockDecisionModel
from cmo_context.output_harness import load_output_policy
from cmo_context.api import PROJECT_ROOT
from cmo_context.models import Context
from cmo_context.prompts import build_messages
from cmo_context.decision_contract import DecisionLLMResult
from cmo_context.quality_review import quality_review

def test_numbers_have_units_signs_and_ignore_list_indices():
    assert copy_numbers("1. 한 달 사용 후 포인트 1,000원\n2. 베스트 리뷰") == ['1000원']
    assert copy_numbers('-1,000원') == ['-1000원']

def test_real_judge_accepts_exact_reviews_and_blocks_invalid_missing_explanations(client):
    context=Context.model_validate(client.post('/products/1001/context',json={'seller_conditions':{'goal':'납기 유지','additional_weekly_capacity':0}}).json())
    policy=load_output_policy(PROJECT_ROOT/'config/output.v1.json')[0]
    result=DecisionLLMResult.model_validate_json(MockDecisionModel().generate(build_messages(context,policy)).text).result
    def response(bad):
        return {'reviews':[{'proposal_id':'p1','preservation':5,'grounding':5,'necessity':2 if bad else 4,'actionability':4,'fact_checks':[],'findings':[]}]}
    requests=[]
    def handler(req):
        requests.append(json.loads(req.content))
        return httpx.Response(200,json={'candidates':[{'finishReason':'STOP','content':{'parts':[{'text':json.dumps(response(len(requests)>1))}]}}], 'usageMetadata':{'promptTokenCount':5,'candidatesTokenCount':10}})
    model=GeminiGenerateContentModel('test','test-key',transport=httpx.MockTransport(handler))
    record,usage=quality_review(model,context,result,policy.quality_review)
    assert record['status']=='passed'
    assert usage[0].input_tokens==5
    assert 'reviews' in requests[0]['generationConfig']['responseFormat']['text']['schema']['properties']
    record,_=quality_review(model,context,result,policy.quality_review)
    assert record['status']=='unavailable'
    assert record['issues'][0]['code']=='QUALITY_REVIEW_UNAVAILABLE'

def test_purchase_association_output_limits_apply_to_local_harness(client):
    from cmo_context.output_harness import check_output
    context=Context.model_validate(client.post('/products/1001/context',json={'seller_conditions':{'goal':'납기 유지','additional_weekly_capacity':0}}).json())
    context.analysis.customer_purchase={'associations':{'status':'observed'}}
    policy=load_output_policy(PROJECT_ROOT/'config/output.v1.json')[0]
    answer=json.loads(MockDecisionModel().generate(build_messages(context,policy)).text)
    answer['result']['proposals'][0]['reason']='네이버 유사도 높은 고객별 우선 노출을 적용합니다.'
    _,validation=check_output(json.dumps(answer,ensure_ascii=False),context,policy)
    assert any(i.code=='CONDITION_CONFLICT' and i.path.endswith('/reason') for i in validation.issues)
    answer['result']['proposals'][0]['reason']='함께 소개하는 실험 후보로 검토합니다.'
    answer['result']['limitations']=['향후 구매 확률을 뜻하지 않습니다.']
    _,validation=check_output(json.dumps(answer,ensure_ascii=False),context,policy)
    assert not any(i.code=='CONDITION_CONFLICT' and i.path.startswith('/result/limitations') for i in validation.issues)


def test_prompt_compaction_preserves_saved_values_and_missing_reasons(client):
    context=Context.model_validate(client.post('/products/1001/context',json={'seller_conditions':{'goal':'납기 유지'}}).json())
    policy=load_output_policy(PROJECT_ROOT/'config/output.v1.json')[0]
    before=context.model_dump(mode='json')
    sent=json.loads(build_messages(context,policy)[1]['content'].split('\n',1)[1])
    assert context.model_dump(mode='json') == before
    for key,original in before['analysis']['marketing']['metrics'].items():
        actual=sent['analysis']['marketing']['metrics'][key]
        for field in ('previous','recent','difference','change_percent','unit','status','reason'):
            assert actual.get(field)==original.get(field)
        for field in ('previous','recent','difference','change_percent','unit','status'):
            assert actual['short'].get(field)==original['short'].get(field)
        assert actual['short'].get('reason',actual.get('reason'))==original['short'].get('reason')

def test_invisible_html_lines_are_not_facts_and_escaped_quotes_stay_source_bound():
    from cmo_context.quality_review import source_facts, quote_in
    assert source_facts({'mode':'change','current_text':'\u200b\n1. 키링 증정\n\ufeff\n2. 포인트 1,000원','replacement_text':'변경'}) == [{'fact_id':'f1','text':'키링 증정'},{'fact_id':'f2','text':'포인트 1,000원'}]
    assert quote_in('설명\\n두 줄', ['설명\n두 줄'])
    assert not quote_in('없는\\n원문', ['설명\n두 줄'])

def test_quoted_grounding_defect_cannot_pass_with_a_threshold_score():
    from cmo_context.quality_review import check_reviews
    proposals = [{'proposal_id': 'p1', 'execution_plan': {'replacement_text': '차량용 룸미러 키링'}}]
    inputs = {'seller_conditions': {}, 'data_quality': {}, 'purchase_associations': None,
              'proposals': [{'evidence': [], 'source_text': '', 'source_facts': []}]}
    review = {'reviews': [{'proposal_id': 'p1', 'preservation': 5, 'grounding': 4, 'necessity': 5, 'actionability': 5,
                          'fact_checks': [], 'findings': [{'dimension': 'grounding', 'reason': '원문에 없는 용도를 추가함',
                                                       'source_excerpt': '', 'output_excerpt': '차량용 룸미러'}]}]}
    _, issues = check_reviews(json.dumps(review, ensure_ascii=False), proposals, inputs, 4)
    assert issues[0].code == 'UNSUPPORTED_FACT'
    review['reviews'][0]['findings'] = []
    assert not check_reviews(json.dumps(review), proposals, inputs, 4)[1]
