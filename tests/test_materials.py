import json
import time
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from cmo_context.api import create_app, PROJECT_ROOT
from cmo_context.llm_provider import MockDecisionModel
from cmo_context.material_parser import parse_detail_html, clean_text
from cmo_context.material_service import ProductMaterialService
from cmo_context.product_facts import extract_candidates, build_facts

POLICY=json.loads((PROJECT_ROOT/'config/product-facts.v1.json').read_text())


def test_team_parser_preserves_order_skips_executable_content_and_redacts_contacts():
    parsed=parse_detail_html('<p>소재: 원목</p><script><div>가로 999cm</div></script><img src="https://example.com/image.png"><p>가로 20cm<br>높이 4cm</p><iframe>배송 9일</iframe>')
    assert [b['type'] for b in parsed['blocks']]==['text','image','text','text']
    assert '999' not in parsed['text'] and '9일' not in parsed['text']
    assert parsed['blocks'][1]['source_url']=='https://example.com/image.png'
    assert '010-1234-5678' not in clean_text('문의: 010-1234-5678')
    with pytest.raises(ValueError):parse_detail_html('x'*1_000_001)


def test_reconciliation_normalizes_units_keeps_conflict_and_excludes_unreviewed_ocr():
    blocks=[{'type':'text','text':'가로 20cm\n높이 4cm'}]
    images=[{'image_id':'one','lines':[{'text':'가로 200mm','confidence':.95},{'text':'높이 5cm','confidence':.9}]}]
    sources,candidates=extract_candidates(blocks,images,POLICY)
    product={'name':'트레이','binding':{'originProductNo':123},'origin_product':{'salePrice':1000}}
    fields,canonical=build_facts(product,sources,candidates,POLICY)
    dimensions=next(f for f in fields if f['key']=='dimensions')
    assert dimensions['comparison_status']=='cross_source_difference'
    assert dimensions['matching_values']==['가로:200mm']
    assert set(dimensions['different_values'])=={'높이:40mm','높이:50mm'}
    assert 'dimensions' in canonical['pending_review_fields']
    assert all(f['key']!='dimensions' for f in canonical['facts'])
    reviewed=build_facts(product,sources,candidates,POLICY,{'dimensions':{'decision':'confirm','candidate_ids':[dimensions['candidates'][0]['candidate_id']]}})[1]
    assert next(f for f in reviewed['facts'] if f['key']=='dimensions')['values']==['가로:200mm']
    assert reviewed['artifact_id']!=canonical['artifact_id']


class LocalFixtureOCR:
    engine='test-fixture-ocr'
    calls=0
    def recognize(self,path):
        self.calls+=1
        return {'status':'completed','width':100,'height':100,'lines':[{'text':'가로 200mm','confidence':.95,'box':[0,0,50,10]}]}


def fixture_service(tmp_path,image_path='images/a.png'):
    p={'product_ref':'P001','binding':{'originProductNo':123,'channelProductNo':456},'name':'원목 트레이',
       'origin_product':{'salePrice':1000},'observed_at':'2026-10-01T00:00:00+09:00',
       'detail':{'text':'가로 20cm','blocks':[{'type':'text','text':'가로 20cm'}]},
       'images':[{'role':'detail','source_url':'https://example.com/a.png','local_file':image_path,'status':'downloaded'}]}
    export=tmp_path/'fixture.zip'
    with zipfile.ZipFile(export,'w') as z:
        z.writestr('fixture/products.json',json.dumps({'schema':'cmo_product_export_v1','products':[p]}))
        z.writestr('fixture/images/a.png',b'test-only-image')
    return ProductMaterialService(PROJECT_ROOT,export,tmp_path/'materials',LocalFixtureOCR())


def wait_job(service,jid):
    deadline=time.monotonic()+3
    while time.monotonic()<deadline:
        job=service.job(jid)
        if job['status'] not in ['queued','running']:return job
        time.sleep(.01)
    pytest.fail('local fixture OCR job did not finish')


def test_material_pipeline_persists_provenance_review_versions_and_cache(tmp_path):
    s=fixture_service(tmp_path)
    first=wait_job(s,s.start('P001')['job_id'])
    assert first['status']=='completed'
    dimensions=next(f for f in first['fields'] if f['key']=='dimensions')
    assert dimensions['comparison_status']=='cross_source_match' and dimensions['review_required']
    updated=s.review(first['job_id'],'dimensions','confirm',[dimensions['candidates'][0]['candidate_id']])
    assert updated['canonical']['pending_review_fields']==[]
    assert len(list((s.storage/'artifacts').glob('*.json')))==2
    for fact in updated['canonical']['facts']:
        assert all(ref in updated['canonical']['evidence'] for ref in fact['evidence_refs'])
    second=wait_job(s,s.start('P001')['job_id'])
    assert s.ocr.calls==1 and second['images'][0]['cached']
    restarted=ProductMaterialService(PROJECT_ROOT,s.export_path,s.storage,LocalFixtureOCR())
    assert restarted.job(first['job_id'])['reviews']
    with pytest.raises(ValueError):s.review(first['job_id'],'dimensions','confirm',['foreign-candidate'])


def test_material_image_path_traversal_is_rejected(tmp_path):
    s=fixture_service(tmp_path,'../private.png')
    with pytest.raises(ValueError):s.image_bytes('P001',s.image_records(s.product('P001'))[0]['image_id'])


def test_material_api_uses_local_export_separate_from_mock_analysis(tmp_path,workspace):
    s=fixture_service(tmp_path)
    data,policy,db=workspace
    with TestClient(create_app(data,policy,db,llm_model=MockDecisionModel(),material_service=s)) as client:
        assert client.get('/materials/products').json()['items'][0]['product_id']=='123'
        assert client.get('/materials/products/P001').json()['parsed']['input_mode']=='parsed_export'
        assert client.get('/materials/products/missing').status_code==404
        assert client.post('/materials/products/P001/prepare',json={'image_ids':['wrong']}).status_code==422
        response=client.post('/materials/products/P001/prepare',json={})
        assert response.status_code==202
        job=wait_job(s,response.json()['job_id'])
        assert client.get('/materials/jobs/'+job['job_id']).json()['status']=='completed'
        facts=client.get('/materials/jobs/'+job['job_id']+'/facts')
        assert facts.status_code==200 and facts.json()['product_id']=='123'
        assert client.get('/materials/schema').json()['title']=='ProductFactsArtifact'
        assert client.post('/materials/parse-html',json={'html':'<p>가로 20cm</p>'}).json()['text']=='가로 20cm'
        assert client.get('/generations').json()['items']==[]


def test_low_confidence_and_unitless_dimensions_remain_review_candidates():
    sources,candidates=extract_candidates([], [{'image_id':'a','lines':[{'text':'크기 30X110X20','confidence':.5}]}], POLICY)
    fields,canonical=build_facts({'name':'상품','binding':{'originProductNo':1}},sources,candidates,POLICY)
    row=next(f for f in fields if f['key']=='dimensions')
    assert row['comparison_status']=='ocr_low_confidence'
    assert row['candidates'][0]['normalized']=='30×110×20 (단위 미확인)'
    assert all(f['key']!='dimensions' for f in canonical['facts'])


def test_failed_ocr_is_reported_without_fake_success(tmp_path):
    s=fixture_service(tmp_path)
    def fail(path):raise RuntimeError('OCR unavailable')
    s.ocr.recognize=fail
    job=wait_job(s,s.start('P001')['job_id'])
    assert job['status']=='failed'
    assert job['canonical']['coverage']['ocr_failed']==1
    assert job['images'][0]['status']=='failed'
    with pytest.raises(ValueError):s.review(job['job_id'],'dimensions','confirm',[])


def test_review_does_not_replace_original_api_snapshot(tmp_path):
    s=fixture_service(tmp_path)
    job=wait_job(s,s.start('P001')['job_id'])
    s.catalog()['P001']['origin_product']['salePrice']=999999
    dimensions=next(f for f in job['fields'] if f['key']=='dimensions')
    reviewed=s.review(job['job_id'],'dimensions','confirm',[dimensions['candidates'][0]['candidate_id']])
    assert next(f for f in reviewed['canonical']['facts'] if f['key']=='sale_price')['values']==['1000']
