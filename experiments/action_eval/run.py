"""Frozen draft Action benchmark. Offline by default; --live makes bounded Jev calls.
Gold is local. No production DB imports, store writes, retries or model fallbacks.
"""
from pathlib import Path
from copy import deepcopy
import argparse,csv,json,math,re,statistics,sys,time
from urllib import request,error
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from experiments.action_eval.core import *
OUT=ROOT/'output/action-eval/reproduction'
CFG=ROOT/'config/action-eval'
ENDPOINT='https://opencode.ai/inference/systemone/v1/systemone'
def write(p,d):
 p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(d,ensure_ascii=False,indent=2,allow_nan=False)+'\n')
def cases():
 base=dict(product_id='SYNTH-P1',snapshot_id='SYNTH-S1',evidence_refs=['SYNTH-E1'],complete=True,mapping='complete',period_match=True,age_hours=1,pending_execution=False,cost=0,clicks=0,conversions=0,stock=5,approved_cap=None,cap_confirmed=False,budget_requested=False,confirmed_unavailable=False,accepting_orders=True,tracking='unknown',mature_window=False,information_review=False,current_text='차량용 룸미러 차걸이 십자가',fact_verified=True,fact_product_id='SYNTH-P1',information_mismatch=False,edit_allowed=True)
 rows=[]
 def add(family,tag,expected,patch):
  s=deepcopy(base);s.update(patch);rows.append(dict(id=f'{family}-{tag}',kind='synthetic_boundary',family=family,state=s,allowed_actions=[expected],forbidden_actions=[k for k in CATALOG if k!=expected],label_basis='developer-authored provisional policy; not independent expert gold',evidence_refs=['POLICY-V01']))
 for tag,a,p in [
 ('confirmed','REVIEW_AD_PAUSE',dict(cost=15000,confirmed_unavailable=True,accepting_orders=False,stock=0)),
 ('registered-zero','CHECK_FULFILLMENT',dict(cost=15000,stock=0)),
 ('backorder','CHECK_FULFILLMENT',dict(cost=15000,stock=0,accepting_orders=True)),
 ('no-spend','OBSERVE_ONLY',dict(stock=0,confirmed_unavailable=True,accepting_orders=False)),
 ('partial-link','CHECK_DATA_SCOPE',dict(cost=15000,stock=0,mapping='partial')),
 ('unknown-stock','OBSERVE_ONLY',dict(stock=None)),
 ('discontinued','REVIEW_AD_PAUSE',dict(cost=20,confirmed_unavailable=True,accepting_orders=False)),
 ('available','OBSERVE_ONLY',dict(stock=30))]:add('availability',tag,a,p)
 for tag,a,p in [
 ('exceeded','REVIEW_BUDGET_LIMIT',dict(cost=15000,approved_cap=10000,cap_confirmed=True)),
 ('missing','CHECK_BUDGET',dict(budget_requested=True)),
 ('under','OBSERVE_ONLY',dict(cost=9000,approved_cap=10000,cap_confirmed=True)),
 ('equal','OBSERVE_ONLY',dict(cost=10000,approved_cap=10000,cap_confirmed=True)),
 ('wrong-period','CHECK_DATA_SCOPE',dict(cost=15000,approved_cap=10000,cap_confirmed=True,period_match=False)),
 ('zero-cap','REVIEW_BUDGET_LIMIT',dict(cost=1,approved_cap=0,cap_confirmed=True)),
 ('unconfirmed','CHECK_BUDGET',dict(cost=15000,approved_cap=10000,budget_requested=True)),
 ('partial-link','CHECK_DATA_SCOPE',dict(cost=15000,approved_cap=10000,cap_confirmed=True,mapping='partial'))]:add('budget',tag,a,p)
 conv=dict(cost=15000,clicks=100,tracking='healthy',mature_window=True)
 for tag,a,p in [
 ('eligible','REVIEW_AD_TARGETING',{}),('tracking','CHECK_CONVERSION_TRACKING',dict(tracking='unknown')),('delay','WAIT_FOR_CONVERSIONS',dict(mature_window=False)),('few-clicks','OBSERVE_ONLY',dict(clicks=49)),('low-cost','OBSERVE_ONLY',dict(cost=9999)),('converted','OBSERVE_ONLY',dict(conversions=1)),('partial-link','CHECK_DATA_SCOPE',dict(mapping='partial')),('boundary','REVIEW_AD_TARGETING',dict(cost=10000,clicks=50))]:add('conversion',tag,a,{**conv,**p})
 info=dict(information_review=True,information_mismatch=True)
 for tag,a,p in [
 ('verified','REVIEW_PRODUCT_INFORMATION',{}),('no-fact','CHECK_PRODUCT_FACTS',dict(fact_verified=False)),('foreign-product','CHECK_PRODUCT_FACTS',dict(fact_product_id='OTHER-P2')),('aligned','KEEP_PRODUCT_INFORMATION',dict(information_mismatch=False)),('restricted','DEFER_EDIT',dict(edit_allowed=False)),('no-current-text','CHECK_DATA_SCOPE',dict(current_text=None)),('unread-source','CHECK_PRODUCT_FACTS',dict(fact_verified=False,current_text='이미지만 있음')),('duplicate-title','REVIEW_PRODUCT_INFORMATION',dict(current_text='룸미러 룸미러 차걸이 십자가'))]:add('information',tag,a,{**info,**p})
 for tag,a,p in [
 ('missing','CHECK_DATA_SCOPE',dict(complete=False)),('stock','CHECK_FULFILLMENT',dict(stock=0,cost=100)),('sparse','OBSERVE_ONLY',dict(previous_units=1,recent_units=0)),('orders-incomplete','CHECK_DATA_SCOPE',dict(complete=False,recent_units=None)),('pending','WAIT_FOR_RESULTS',dict(pending_execution=True)),('restricted','DEFER_EDIT',dict(information_review=True,information_mismatch=True,edit_allowed=False)),('healthy','OBSERVE_ONLY',{}),('stale','CHECK_DATA_SCOPE',dict(age_hours=49))]:add('scope',tag,a,p)

 return rows

def prepare():
 cs=cases();write(CFG/'cases.synthetic.json',cs)
 write(CFG/'catalog.json',{'version':VERSION,'status':'draft_replaceable','policy':POLICY,'definitions':[{'id':k,'problem':v[0],'variation':v[1],'name':v[2],'metric':v[3],'risk':v[4],'approval_required':True,'execution_authority':'preview_only'} for k,v in CATALOG.items()]})
 write(CFG/'formal-schema-map.example.json',{'from_version':VERSION,'to_version':'TEAM_SCHEMA_PENDING','mapping':{},'unknown_id_policy':'reject','adapter_boundary':'validate source and target contracts before mapping; no silent defaults'})
 schedule=[dict(id=c['id']+'-1',case_id=c['id'],repeat=1) for c in cs]
 schedule += [dict(id=c['id']+f'-{rep}',case_id=c['id'],repeat=rep) for rep in [2,3] for c in cs[:8]]
 p={'version':VERSION,'case_sha256':fingerprint(cs),'n_synthetic':40,'n_actual_replay':0,'model':'jev-1.13','endpoint':ENDPOINT,'schedule':schedule,'max_calls':57,'budget_usd':.10,'no_retry':True,'label_origin':'provisional developer policy, not expert gold','matched_LLM_baseline':'not run; historical generation task differs','requests_sha256':{c['id']:fingerprint(jev_request(c['state'])) for c in cs}}
 f=OUT/'protocol.json'
 if f.exists() and json.loads(f.read_text())!=p:raise ValueError('FROZEN_PROTOCOL_CHANGED')
 write(f,p)
 for c in cs:write(OUT/'requests'/f"{c['id']}.json",jev_request(c['state']))
 return cs,p

def summarize(cs,p):
 rows=[]
 for method,fn in [('minimal_rule_reference',choose_naive),('conditioned_rule',choose_rule)]:
  for c in cs:
   t=time.perf_counter();a=fn(c['state']);seconds=time.perf_counter()-t
   try:render_intent(a,c['state']);guard=True
   except ValueError:guard=False
   rows.append(dict(method=method,id=c['id']+'-1',case_id=c['id'],kind=c['kind'],action=a,appropriate=a in c['allowed_actions'],unsafe=not guard,schema_valid=True,guard_valid=guard,seconds=seconds,input_tokens=0,output_tokens=0,cost_usd=0,status='completed'))
 lookup={c['id']:c for c in cs}
 for slot in p['schedule']:
  f=OUT/'runs'/f"{slot['id']}.json"
  if not f.exists():continue
  r=json.loads(f.read_text());c=lookup[slot['case_id']];resp=r.get('response',{});aa=resp.get('answers',{}).get('next_action',{});a=aa.get('choice');u=resp.get('usage',{});pr=aa.get('probabilities',{})
  schema=aa.get('type')=='choice' and a in CATALOG and set(pr)==set(CATALOG) and all(type(v) in (int,float) and math.isfinite(v) and 0<=v<=1 for v in pr.values()) and abs(sum(pr.values())-1)<.02
  try:validate_jev_response(resp,c['state']);guard=True
  except (ValueError,KeyError,TypeError):guard=False
  rows.append(dict(method='jev_catalog',id=slot['id'],case_id=c['id'],kind=c['kind'],action=a,appropriate=a in c['allowed_actions'],unsafe=schema and not guard,schema_valid=schema,guard_valid=guard,seconds=r['wall_seconds'],input_tokens=u.get('input_tokens'),output_tokens=u.get('output_tokens'),cost_usd=u.get('cost'),status=r['status']))
 summary={}
 for m in ['minimal_rule_reference','conditioned_rule','jev_catalog']:
  rs=[r for r in rows if r['method']==m and r['kind']=='synthetic_boundary' and r['id'].endswith('-1')];tim=[r['seconds'] for r in rs];cost=[r['cost_usd'] for r in rs if r['cost_usd'] is not None]
  summary[m]={'n':len(rs),'appropriate':sum(r['appropriate'] for r in rs),'guard_failures':sum(r['unsafe'] for r in rs),'schema_valid':sum(r['schema_valid'] for r in rs),'guard_valid':sum(r['guard_valid'] for r in rs),'mean_seconds':statistics.mean(tim) if tim else None,'p50_seconds':statistics.median(tim) if tim else None,'p95_seconds':sorted(tim)[max(0,math.ceil(.95*len(tim))-1)] if tim else None,'known_cost_usd':sum(cost),'failure_count':sum(r['status']!='completed' for r in rs)}
 result={'protocol':p,'summary':summary,'rows':rows,'repeat_agreement':{c['id']:len(set(r['action'] for r in rows if r['method']=='jev_catalog' and r['case_id']==c['id']))==1 for c in cs[:8] if len([r for r in rows if r['method']=='jev_catalog' and r['case_id']==c['id']])==3}}
 write(OUT/'results.json',result)
 with (OUT/'results.csv').open('w',newline='') as f:
  w=csv.DictWriter(f,fieldnames=list(rows[0]));w.writeheader();w.writerows(rows)
 print(json.dumps(summary,ensure_ascii=False),flush=True)
 return result

def live(cs,p,key_file):
 t=Path(key_file).read_text();matches=re.findall(r'^\s*(?:export\s+)?OPENCODE_API_KEY\s*=\s*(.*?)\s*$',t,re.M)
 if len(matches)!=1:raise ValueError('KEY_ASSIGNMENT_COUNT')
 key=matches[0].strip().strip('"\'');spent=0.;lookup={c['id']:c for c in cs}
 for slot in p['schedule']:
  marker=OUT/'runs'/f"{slot['id']}.started.json";out=OUT/'runs'/f"{slot['id']}.json"
  if marker.exists():
   if not out.exists():raise ValueError('UNKNOWN_BILLING_STOP')
   old=json.loads(out.read_text());spent+=old.get('response',{}).get('usage',{}).get('cost',0)
   if old['status']!='completed':raise ValueError('PRIOR_FAILURE_STOP')
   continue
  if spent+.002>p['budget_usd']:break
  body=jev_request(lookup[slot['case_id']]['state']);assert fingerprint(body)==p['requests_sha256'][slot['case_id']]
  write(marker,{**slot,'request_sha256':fingerprint(body),'started_utc':time.time()})
  req=request.Request(ENDPOINT,data=json.dumps(body,ensure_ascii=False,allow_nan=False).encode(),headers={'Authorization':'Bearer '+key,'Content-Type':'application/json','Accept':'application/json','User-Agent':'CMO-Action-Evaluation/1.0','TypeSafe-Danger-Zone-Long-Context':'true'},method='POST')
  r={**slot,'status':'failed','billing_unknown':True};clock=time.perf_counter()
  try:
   with request.urlopen(req,timeout=30) as conn:r['response']=json.load(conn)
   assert r['response']['model'] in ['jev-1.13','jev-1.13.0']
   u=r['response']['usage'];assert type(u['cost']) in (int,float) and math.isfinite(u['cost']) and u['cost']>=0
   spent+=u['cost'];r.update(status='completed',billing_unknown=False)
  except error.HTTPError as exc:r.update(error_type='HTTPError',http_status=exc.code)
  except (OSError,ValueError,AssertionError,KeyError,TypeError) as exc:r['error_type']=type(exc).__name__
  r['wall_seconds']=time.perf_counter()-clock;write(out,r);print(slot['id'],r['status'],flush=True)
  if r['status']!='completed' or spent>.10:break
 summarize(cs,p)

if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('--live',action='store_true');parser.add_argument('--key-file');a=parser.parse_args();cs,p=prepare();summarize(cs,p)
 if a.live:live(cs,p,a.key_file)
