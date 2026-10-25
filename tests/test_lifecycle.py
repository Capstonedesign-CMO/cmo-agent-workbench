from datetime import datetime,timedelta,timezone
from uuid import uuid4
from concurrent.futures import ThreadPoolExecutor
import pytest
from cmo_context.lifecycle_contract import DecisionCreate

ANSWERS={'seller_conditions':{'goal':'납기 유지','additional_weekly_capacity':0,'advertising_budget_won':'0','promotion_active':False}}

def key():return uuid4().hex

def proposal(client):
    ctx=client.post('/products/1001/context',json=ANSWERS).json()
    gen=client.post('/generations',json={'context_id':ctx['context_id']}).json()
    assert gen['status']=='completed' and gen['result']['type']=='proposals'
    return gen,ctx

def choose(client,gen,choice='accept'):
    request={'generation_id':gen['generation_id'],'proposal_id':gen['result']['proposals'][0]['proposal_id'],'choice':choice,'idempotency_key':key()}
    r=client.post('/decisions',json=request);assert r.status_code==200
    assert client.post('/decisions',json=request).json()['id']==r.json()['id']
    assert client.post('/decisions',json={**request,'reason':'다른 요청'}).status_code==409
    return r.json()

def executed(client,gen):
    d=choose(client,gen)
    e=client.post('/executions',json={'decision_id':d['id'],'state':'planned','idempotency_key':key()}).json()
    assert e['executed_at'] is None
    day=(datetime.now(timezone.utc)-timedelta(days=20)).date()
    apply={'revision':1,'executed_at':day.isoformat()+'T00:00:00+09:00','change_description':'테스트: 제작 납기 안내 수정'}
    assert client.post('/executions/'+e['id']+'/apply',json={**apply,'revision':2}).status_code==409
    applied=client.post('/executions/'+e['id']+'/apply',json=apply);assert applied.status_code==200
    assert client.post('/executions/'+e['id']+'/apply',json=apply).status_code==409
    return e,day

def observation(day):
    return {'before_start':str(day-timedelta(days=7)),'before_end':str(day-timedelta(days=1)),'after_start':str(day),'after_end':str(day+timedelta(days=6)),'metrics':[{'key':'paid_quantity','previous':'7','recent':'1'},{'key':'payment_amount','previous':'0','recent':'15'}],'source':'seller_reported','evidence':'테스트용 가상 수치·같은 집계 기준','idempotency_key':key()}

def test_seller_feedback_links_actual_execution_observation_and_review(client):
    gen,ctx=proposal(client);e,day=executed(client,gen);url='/executions/'+e['id']
    o=observation(day)
    assert client.post(url+'/performance',json={**o,'after_end':str(day+timedelta(days=5))}).status_code==422
    assert client.post(url+'/performance',json={**o,'metrics':[o['metrics'][0],o['metrics'][0]]}).status_code==422
    assert client.post(url+'/performance',json={**o,'evidence':''}).status_code==422
    assert client.post(url+'/performance',json={**o,'before_start':str(day),'before_end':str(day+timedelta(days=6))}).status_code==422
    r=client.post(url+'/performance',json=o);assert r.status_code==200
    r=r.json();assert r['comparison']['paid_quantity']['change_percent']=='-85.714286'
    assert r['comparison']['payment_amount']['change_percent'] is None
    assert r['outcome_type']=='observational'
    assert client.post(url+'/performance',json=o).json()['id']==r['id']
    review='/performance-reviews/'+r['id']+'/review'
    assert client.post(review,json={'reviewed':True,'note':'확인'}).status_code==409
    v={'method':'api_comparison','confirmed':True,'evidence':'확인','idempotency_key':key()}
    assert client.post(url+'/verifications',json=v).status_code==409
    assert client.post(url+'/verifications',json={**v,'method':'seller_confirmation'}).status_code==200
    case=client.post(review,json={'reviewed':True,'note':'판매자가 제공한 전후 변화 참고'}).json()
    assert case['case']['execution_id']==e['id'] and case['case']['context_id']==ctx['context_id']
    assert case['case']['situation']['comparison']==r['comparison']
    assert client.post(review,json={'reviewed':True,'note':'판매자가 제공한 전후 변화 참고'}).json()['id']==case['id']
    assert client.post(review,json={'reviewed':True,'note':'다른 설명'}).status_code==409
    assert client.get('/products/1001/cases?store_id='+ctx['store_id']).json()['items'][0]['case_id']==case['id']
    assert client.get('/products/1002/cases?store_id='+ctx['store_id']).json()['items']==[]
    assert client.get(url).json()['cases'][0]['id']==case['id']

def test_rejected_unchecked_and_planned_records_cannot_become_results(client):
    gen,_=proposal(client);d=choose(client,gen,'reject')
    assert client.post('/executions',json={'decision_id':d['id'],'state':'planned','idempotency_key':key()}).status_code==409
    assert client.post('/decisions',json={'generation_id':gen['generation_id'],'proposal_id':'fake','choice':'accept','idempotency_key':key()}).status_code==422
    d=choose(client,gen);e=client.post('/executions',json={'decision_id':d['id'],'state':'planned','idempotency_key':key()}).json();url='/executions/'+e['id']
    assert client.post(url+'/verifications',json={'method':'seller_confirmation','confirmed':True,'evidence':'기록','idempotency_key':key()}).status_code==409
    assert client.post(url+'/performance',json=observation(datetime.now(timezone.utc).date()-timedelta(days=20))).status_code==409
    future=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()
    assert client.post(url+'/apply',json={'revision':1,'executed_at':future,'change_description':'아직 미래'}).status_code==422

def test_concurrent_decision_retries_have_single_id(client):
    gen,_=proposal(client);archive=client.app.state.feedback
    body=DecisionCreate(generation_id=gen['generation_id'],proposal_id=gen['result']['proposals'][0]['proposal_id'],choice='accept',idempotency_key=key())
    with ThreadPoolExecutor(max_workers=4) as pool:
        records=list(pool.map(lambda _:archive.decision(body),range(8)))
    assert len({r['id'] for r in records})==1

def test_waiting_performance_cannot_be_reviewed(client):
    gen,_=proposal(client);e,day=executed(client,gen)
    o=observation(day);o.update(metrics=[],source='waiting')
    r=client.post('/executions/'+e['id']+'/performance',json=o).json();assert r['status']=='waiting'
    assert client.post('/performance-reviews/'+r['id']+'/review',json={'reviewed':True,'note':'아직 미관측'}).status_code==409

def test_mvp_input_reuses_database_cases_by_product(client,monkeypatch):
    import cmo_context.mvp_data as mvp
    gen,ctx=proposal(client);e,day=executed(client,gen)
    ver={'method':'seller_confirmation','confirmed':True,'evidence':'테스트 확인','idempotency_key':key()}
    client.post('/executions/'+e['id']+'/verifications',json=ver)
    perf=client.post('/executions/'+e['id']+'/performance',json=observation(day)).json()
    case=client.post('/performance-reviews/'+perf['id']+'/review',json={'reviewed':True,'note':'검토한 테스트 관측'}).json()
    monkeypatch.setattr(mvp,'mvp_data',lambda *args:{'contexts':{'1001':ctx}})
    response=client.post('/mvp/products/1001/context',json={**ANSWERS,'include_past_cases':True})
    assert response.status_code==200
    linked=response.json();assert linked['past_cases'][0]['case_id']==case['id']
    assert linked['context_id']!=ctx['context_id']
    assert '추가 예산을 사용하는 광고 확대 제안' in linked['input_harness']['unavailable_actions']
    preview=client.post('/output/preview',json={'context_id':linked['context_id']}).text
    assert case['id'] in preview
    assert client.post('/mvp/products/1001/context',json={**ANSWERS,'include_past_cases':False}).json()['past_cases']==[]

def test_mvp_sales_report_is_separate_from_order_api(client,monkeypatch,tmp_path):
    import json
    from cmo_context.mvp_data import mvp_data
    report={'history_end':'2026-08-07','recent_start':'2026-07-11','prior_start':'2026-06-13','snapshot_at':'2026-10-01T00:00:00+09:00','products':[{'id':'channel-1','prior_28':{'units':7,'paid':700,'views':70,'observed_days':25},'recent_28':{'units':1,'paid':100,'views':10,'observed_days':21},'weeks':[]}]}
    path=tmp_path/'report.json';path.write_text(json.dumps(report));monkeypatch.setenv('CMO_SALES_REPORT',str(path))
    class Materials:
        def catalog(self):return {'P001':{'product_ref':'P001','binding':{'originProductNo':'real-1','channelProductNo':'channel-1'},'name':'테스트 상품','origin_product':{'salePrice':100,'stockQuantity':0,'statusType':'OUTOFSTOCK'},'observed_at':'2026-10-01T00:00:00+09:00','detail':{'text':'실제 제공한 상품 본문'},'images':[]}}
    d=mvp_data(tmp_path,client.app.state.service,Materials())
    ctx=d['contexts']['real-1']
    assert ctx['analysis']['orders']['initial_quantity']['recent'] is None
    assert ctx['analysis']['advertising']['status']=='unavailable'
    m=ctx['analysis']['sales_report']['metrics']['paid_quantity']
    assert m['status']=='partial' and m['change_percent']=='-85.714286'
    assert ctx['product']['detail_text']=='실제 제공한 상품 본문'
    assert not any(e['evidence_id'].startswith('E_ORDERS') for e in ctx['evidence'])
