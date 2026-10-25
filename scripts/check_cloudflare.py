"""Smoke check a deployed workbench without printing credentials or customer payloads."""
import argparse
import json
import os
from pathlib import Path
import httpx

parser=argparse.ArgumentParser()
parser.add_argument('--live-model',action='store_true',help='Explicitly allow calls to the configured external LLM')
args=parser.parse_args()
ROOT=Path(__file__).resolve().parents[1]
url=os.environ['CMO_DEPLOY_URL'].rstrip('/')
password=json.loads((ROOT/'var/deploy/cloudflare-secrets.json').read_text())['WORKBENCH_PASSWORD']
with httpx.Client(base_url=url,timeout=90) as c:
    assert c.get('/health').status_code==401
    assert c.get('/workbench-assets/workbench.js').status_code==401
    login=c.post('/auth/login',json={'password':password},headers={'Origin':url});assert login.status_code==200,login.status_code
    def get(path):
        r=c.get(path);assert r.status_code==200,(path,r.status_code,r.text[:300]);return r.json()
    def post(path,body):
        r=c.post(path,json=body,headers={'Origin':url});assert r.status_code in {200,202},(path,r.status_code,r.text[:300]);return r.json()
    health=get('/health');assert health['storage_engine']=='D1';print('health: D1 /',health['llm_provider'])
    if health['llm_provider']!='mock' and not args.live_model:
        raise SystemExit('External model configured; rerun with --live-model to allow inference.')
    products=get('/products');print('mock products:',len(products['items']))
    ctx=post('/products/1001/context',{'seller_conditions':{'goal':'recover_orders','additional_weekly_capacity':0}})
    preview=post('/output/preview',{'context':ctx});assert len(preview['messages'])==2
    record=post('/generations',{'context':ctx})
    print('generation:', record['status'], 'attempts:', record['attempt_count'], 'error:', record['error_code'])
    assert record['status']=='completed', (record['status'], record['error_code'])
    assert get('/generations/'+record['generation_id'])==record
    assert get('/contexts/'+ctx['context_id'])==ctx
    trace=get('/generations/'+record['generation_id']+'/attempts')['items'];assert trace[-1]['validation']['status']=='passed'
    raw=json.loads(trace[-1]['raw_output']);raw['result']['observations'][0]['numeric_claims'][0]['value']='999'
    validation=post('/output/validate',{'context':ctx,'raw_output':json.dumps(raw)})
    assert validation['validation']['status']=='failed';assert validation['result'] is None
    catalog=get('/materials/products');assert catalog['ocr_execution']=='browser';print('material products:',len(catalog['items']))
    detail=get('/materials/products/P003');assert len(detail['images'])>0
    assert c.get(detail['images'][0]['preview_url']).status_code==200
    schema=get('/output/database-schema')
    table_names={t['name'] for d in schema['databases'] for t in d['tables']}
    assert {'contexts','generations','collector_snapshots','collector_products','collector_active'} <= table_names
    report={'url':url,'generation_id':record['generation_id'],'context_id':ctx['context_id'],'mock_products':len(products['items']),'material_products':len(catalog['items']),'storage_engine':'D1','checks':['auth','context','preview','generation','requery','numeric_validation','materials','images','erd']}
    (ROOT/'var/deploy/smoke-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
    print('PASS:',', '.join(report['checks']))
