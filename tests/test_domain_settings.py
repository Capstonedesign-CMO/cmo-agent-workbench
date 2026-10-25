import copy
from fastapi.testclient import TestClient
from cmo_context.api import create_app
from cmo_context.llm_provider import MockDecisionModel


def test_shared_domain_settings(client,workspace):
    base=client.get('/domain/settings').json();old=client.get('/products/1001/context').json()
    settings=copy.deepcopy(base['settings']);settings['minimum_previous_quantity']=1000;settings['quantity_decline_percent']=-100;settings['ranking_weights']['NOT_ON_SALE']=20
    body={'settings':settings,'expected_revision':0,'change_note':'수량 기준 수정','author':'팀원'}
    preview=client.post('/domain/preview',json=body)
    assert preview.status_code==200
    assert client.get('/domain/settings').json()['revision']==0
    assert any(s['code']=='ORDER_QUANTITY_DOWN' for s in preview.json()['input_before']['signals'])
    assert not any(s['code']=='ORDER_QUANTITY_DOWN' for s in preview.json()['input_after']['signals'])
    assert client.post('/domain/settings',json=body).status_code==200
    updated=client.get('/products/1001/context').json()
    assert updated['policy_version']=='workbench-r1' and updated['context_id']!=old['context_id']
    assert updated['analysis']['orders']==old['analysis']['orders']
    assert client.get('/contexts/'+old['context_id']).json()==old
    assert client.get('/issues').json()['items'][0]['product_id']=='1003'
    assert client.post('/domain/settings',json=body).status_code==409
    assert [r['revision'] for r in client.get('/domain/history').json()['items']]==[1,0]
    data,policy,db=workspace
    with TestClient(create_app(data,policy,db,llm_model=MockDecisionModel())) as another:
        assert another.get('/domain/settings').json()['settings']==settings
        assert another.get('/products/1001/context').json()['context_id']==updated['context_id']
    assert client.post('/domain/settings',json={**body,'expected_revision':1,'settings':base['settings'],'change_note':'복원'}).status_code==200
    assert client.get('/products/1001/context').json()['analysis']['signals']==old['analysis']['signals']


def test_invalid_domain_settings(client):
    base=client.get('/domain/settings').json()
    for patch in [{'quantity_decline_percent':1},{'minimum_previous_quantity':-1},{'max_past_cases':1.5},{'large_order_share_percent':101},{'formula':'eval(1)'},{'ranking_weights':{'NOT_ON_SALE':-1}}]:
        assert client.post('/domain/settings',json={'expected_revision':0,'settings':{**base['settings'],**patch},'change_note':'invalid'}).status_code==422
    assert client.get('/domain/settings').json()==base
