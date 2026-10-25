"""Append-only seller feedback; observations are never converted into causal claims."""
import json
import sqlite3
from pathlib import Path
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from uuid import uuid4
from fastapi import APIRouter, HTTPException, Query
from .lifecycle_contract import DecisionCreate, ExecutionCreate, ExecutionUpdate, VerificationCreate, PerformanceCreate, CaseReview
from .product_identity import identity_checks
from .runtime_assets import read_asset

TABLES={'decisions','executions','execution_verifications','performance_reviews','cases'}
UNITS={'paid_quantity':'개','payment_amount':'원','ad_cost':'원','ad_revenue':'원','ad_clicks':'회','ad_impressions':'회','channel_views':'회','channel_clicks':'회','channel_reactions':'회'}
def now(): return datetime.now(timezone.utc).isoformat()
def fail(status,detail): raise HTTPException(status,detail)
def dump(x): return json.dumps(x,ensure_ascii=False,sort_keys=True)
def uid(prefix): return prefix+'_'+uuid4().hex

def compare_metrics(metrics):
    result={}
    for m in metrics:
        a,b=Decimal(m['previous']),Decimal(m['recent']); diff=b-a
        percent=(diff/a*100).quantize(Decimal('.000001'),rounding=ROUND_HALF_UP) if a else None
        result[m['key']]={'unit':UNITS[m['key']],'previous':str(a),'recent':str(b),'difference':str(diff),'change_percent':str(percent) if percent is not None else None,'status':'complete' if a else 'zero_baseline'}
    return result

class LifecycleArchive:
    def __init__(self,generations,contexts):
        self.generations=generations;self.contexts=contexts;self.path=generations.path
        with self.connect() as db:
            db.executescript(read_asset('0002_execution_feedback.sql'))
    def connect(self):
        db=sqlite3.connect(self.path,timeout=20);db.row_factory=sqlite3.Row;db.execute('PRAGMA foreign_keys=ON');return db
    def get(self,table,id):
        assert table in TABLES
        with self.connect() as db: row=db.execute(f'SELECT body FROM {table} WHERE id=?',(id,)).fetchone()
        if not row: fail(404,'기록을 찾을 수 없습니다')
        return json.loads(row['body'])
    def items(self,table,product_id=None,store_id=None):
        assert table in TABLES
        with self.connect() as db:
            rows=db.execute(f'SELECT body FROM {table} ORDER BY rowid DESC LIMIT 500').fetchall()
        return [x for r in rows if (x:=json.loads(r['body'])) and (product_id is None or x.get('product_id')==product_id) and (store_id is None or x.get('store_id')==store_id)]
    def insert(self,table,record,columns):
        key=record.get('request',{}).get('idempotency_key')
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if not key:
                old=db.execute(f"SELECT body FROM {table} WHERE performance_review_id=?",(record["performance_review_id"],)).fetchone()
                if old:
                    saved=json.loads(old["body"])
                    if saved["review_note"]!=record["review_note"]: fail(409,"검토된 사례는 덮어쓰지 않습니다")
                    return saved
            if key:
                old=db.execute(f'SELECT body FROM {table} WHERE idempotency_key=?',(key,)).fetchone()
                if old:
                    old=json.loads(old['body'])
                    if old['request']!=record['request'] or old.get('execution_id')!=record.get('execution_id'): fail(409,'같은 요청 키에 다른 내용을 저장할 수 없습니다')
                    return old
            fields=['id',*columns,'body']; vals=[record['id'],*(record[k] for k in columns),dump(record)]
            db.execute(f"INSERT INTO {table} ({','.join(fields)}) VALUES ({','.join('?' for _ in vals)})",vals)
        return record
    def decision(self,body):
        gen=self.generations.get(body.generation_id)
        if not gen: fail(404,'생성 기록이 없습니다')
        gen=gen.model_dump(mode='json')
        if gen['status']!='completed' or gen.get('result',{}).get('type')!='proposals': fail(409,'검증 통과한 대응 제안에서만 선택할 수 있습니다')
        proposal=next((p for p in gen['result']['proposals'] if p['proposal_id']==body.proposal_id),None)
        if not proposal: fail(422,'해당 생성 기록의 제안이 아닙니다')
        ctx=self.contexts.get(gen['context_id'])
        if not ctx: fail(409,'연결된 Context가 없습니다')
        if body.choice == 'accept':
            issues = []
            identity_checks(gen['result'], ctx.model_dump(mode='json'), lambda *v: issues.append(v))
            if issues: fail(409, '상품 원문과 일치하지 않는 제안입니다. 새 제안을 생성해 주세요')
        record={'id':uid('dec'),'created_at':now(),'generation_id':body.generation_id,'context_id':gen['context_id'],'proposal_id':body.proposal_id,'product_id':ctx.product.product_id,'store_id':ctx.store_id,'choice':body.choice,'reason':body.reason,'proposal':proposal,'request':body.model_dump(mode='json'),'idempotency_key':body.idempotency_key}
        return self.insert('decisions',record,['generation_id','proposal_id','product_id','store_id','idempotency_key'])
    def execution(self,body):
        d=self.get('decisions',body.decision_id)
        if d['choice']!='accept': fail(409,'수락한 제안만 실행 기록에 연결할 수 있습니다')
        if body.executed_at and body.executed_at>datetime.now(timezone.utc): fail(422,'실행 날짜가 미래입니다')
        record={'id':uid('exe'),'created_at':now(),'decision_id':d['id'],'generation_id':d['generation_id'],'context_id':d['context_id'],'product_id':d['product_id'],'store_id':d['store_id'],'proposal':d['proposal'],'revision':1,**body.model_dump(mode='json'),'request':body.model_dump(mode='json')}
        return self.insert('executions',record,['decision_id','product_id','store_id','revision','idempotency_key'])
    def update_execution(self,id,body):
        old=self.get('executions',id)
        if old['state']!='planned': fail(409,'실행된 기록은 덮어쓰지 않습니다')
        if body.executed_at>datetime.now(timezone.utc): fail(422,'실행 날짜가 미래입니다')
        if not body.change_description.strip(): fail(422,'변경 내용이 필요합니다')
        new={**old,**body.model_dump(mode='json'),'state':'executed','revision':old['revision']+1,'updated_at':now()}
        with self.connect() as db:
            changed=db.execute('UPDATE executions SET revision=?,body=? WHERE id=? AND revision=?',(new['revision'],dump(new),id,body.revision)).rowcount
            if changed!=1: fail(409,'기록이 변경됐습니다. 다시 불러오세요')
        return new
    def verification(self,id,body):
        e=self.get('executions',id)
        if e['state']!='executed': fail(409,'실제 실행을 먼저 기록하세요')
        if body.method=='api_comparison': fail(409,'실시간 API 연결 전에는 자동 반영 확인을 할 수 없습니다. 판매자 확인을 사용하세요')
        r={'id':uid('ver'),'execution_id':id,'product_id':e['product_id'],'store_id':e['store_id'],'created_at':now(),'result':'confirmed' if body.confirmed else 'unconfirmed',**body.model_dump(mode='json'),'request':body.model_dump(mode='json')}
        return self.insert('execution_verifications',r,['execution_id','idempotency_key'])
    def performance(self,id,body):
        e=self.get('executions',id)
        if e['state']!='executed': fail(409,'실행 전에는 성과를 연결할 수 없습니다')
        executed=datetime.fromisoformat(e['executed_at']).astimezone(__import__('zoneinfo').ZoneInfo('Asia/Seoul')).date()
        if body.before_end>=executed or body.after_start<executed: fail(422,'비교 기간은 실제 실행 날짜 전·후로 나눠 주세요')
        if body.metrics and body.after_end>datetime.now(__import__('zoneinfo').ZoneInfo('Asia/Seoul')).date(): fail(422,'미래 기간의 실측값은 저장할 수 없습니다')
        r={'id':uid('perf'),'execution_id':id,'product_id':e['product_id'],'store_id':e['store_id'],'created_at':now(),'status':'observed' if body.metrics else 'waiting','outcome_type':'observational','attribution':'전후 변화 관측; 대응의 인과 효과를 확정하지 않음',**body.model_dump(mode='json'),'comparison':compare_metrics([m.model_dump(mode='json') for m in body.metrics]),'request':body.model_dump(mode='json')}
        return self.insert('performance_reviews',r,['execution_id','idempotency_key'])
    def review(self,id,body):
        r=self.get('performance_reviews',id);e=self.get('executions',r['execution_id'])
        if r['status']!='observed': fail(409,'관측값이 있는 결과만 사례로 검토할 수 있습니다')
        verified=[v for v in self.items('execution_verifications') if v['execution_id']==e['id']]
        if not verified or verified[0]['result']!='confirmed': fail(409,'실행 반영을 확인한 뒤 사례를 검토하세요')
        for old in self.items('cases'):
            if old['performance_review_id']==id:
                if old['review_note']!=body.note: fail(409,'검토된 사례는 덮어쓰지 않습니다')
                return old
        ctx=self.contexts.get(e['context_id'])
        case={'id':uid('case'),'performance_review_id':id,'execution_id':e['id'],'product_id':e['product_id'],'store_id':e['store_id'],'created_at':now(),'review_note':body.note,'case':{'case_id':'','product_id':e['product_id'],'action':e['proposal']['title']+' / 실제 변경: '+e['change_description'],'executed_at':e['executed_at'],'observed_changes':{k:v['change_percent'] for k,v in r['comparison'].items()},'concurrent_changes':e['concurrent_changes']+r['concurrent_changes'],'outcome_type':'observational','review_status':'reviewed','observation_evidence':r['source']+' / '+r['evidence']+' / '+body.note,'context_id':e['context_id'],'execution_id':e['id'],'situation':{'seller_conditions':ctx.seller_conditions.model_dump(mode='json'),'periods':{k:r[k] for k in ['before_start','before_end','after_start','after_end']},'comparison':r['comparison']}}}
        case['case']['case_id']=case['id'];return self.insert('cases',case,['performance_review_id','execution_id','product_id','store_id'])

def lifecycle_router(archive):
    r=APIRouter(tags=['seller-feedback'])
    @r.post('/decisions')
    def decision(body:DecisionCreate): return archive.decision(body)
    @r.get('/decisions')
    def decisions(product_id:str|None=None,store_id:str|None=None): return {'items':archive.items('decisions',product_id,store_id)}
    @r.post('/executions')
    def execution(body:ExecutionCreate): return archive.execution(body)
    @r.get('/executions')
    def executions(product_id:str|None=None,store_id:str|None=None): return {'items':archive.items('executions',product_id,store_id)}
    @r.get('/executions/{id}')
    def detail(id:str): return {'execution':archive.get('executions',id),'verifications':[v for v in archive.items('execution_verifications') if v['execution_id']==id],'performance_reviews':[v for v in archive.items('performance_reviews') if v['execution_id']==id],'cases':[v for v in archive.items('cases') if v['execution_id']==id]}
    @r.post('/executions/{id}/apply')
    def apply(id:str,body:ExecutionUpdate): return archive.update_execution(id,body)
    @r.post('/executions/{id}/verifications')
    def verification(id:str,body:VerificationCreate): return archive.verification(id,body)
    @r.post('/executions/{id}/performance')
    def performance(id:str,body:PerformanceCreate): return archive.performance(id,body)
    @r.post('/performance-reviews/{id}/review')
    def review(id:str,body:CaseReview): return archive.review(id,body)
    @r.get('/products/{product_id}/cases')
    def cases(product_id:str,store_id:str=Query(...)): return {'items':[i['case'] for i in archive.items('cases',product_id,store_id)]}
    return r
