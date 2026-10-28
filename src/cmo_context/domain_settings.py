"""Shared numeric policy editing. Contexts keep their original policy snapshot."""
import copy
import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from fastapi import APIRouter, HTTPException
from pydantic import Field
from .domain import DomainPolicy
from .models import ContextRequest, Contract
from .marketing import plan, validate_plan, DEFAULTS

FIELDS = {
    'comparison_days':{'label':'장기 비교·기준선 기간','min':7,'max':180,'integer':True,'unit':'일'},
    'short_days':{'label':'단기 비교 기간','min':1,'max':28,'integer':True,'unit':'일'},
    'max_detail_chars':{'label':'입력 상세 텍스트 최대 길이','min':100,'max':50000,'integer':True,'unit':'자'},
    'minimum_previous_quantity': {'label':'감소 판단에 필요한 이전 수량','min':0,'max':1000000,'unit':'개'},
    'quantity_decline_percent': {'label':'주문·광고 클릭 감소 기준','min':-100,'max':0,'unit':'%'},
    'large_order_share_percent': {'label':'대량 주문 영향 확인 기준','min':0,'max':100,'unit':'%'},
    'max_past_cases': {'label':'입력에 포함할 과거 사례 수','min':0,'max':20,'integer':True,'unit':'건'},
}
WEIGHTS = {'ORDER_QUANTITY_DOWN':'주문 수량 감소','SALES_REPORT_QUANTITY_DOWN':'판매분석 결제 수량 감소','AD_CLICKS_DOWN':'광고 클릭 감소','LARGE_ORDER_INFLUENCE':'대량 주문 영향','NOT_ON_SALE':'판매 중이 아님'}

class Settings(Contract):
    comparison_days: int = Field(ge=7,le=180,strict=True)
    short_days: int = Field(ge=1,le=28,strict=True)
    max_detail_chars: int = Field(ge=100,le=50000,strict=True)
    marketing_plan: dict
    domain_rules: list[dict]
    minimum_previous_quantity: float = Field(ge=0,le=1000000,allow_inf_nan=False,strict=True)
    quantity_decline_percent: float = Field(ge=-100,le=0,allow_inf_nan=False,strict=True)
    large_order_share_percent: float = Field(ge=0,le=100,allow_inf_nan=False,strict=True)
    max_past_cases: int = Field(ge=0,le=20,strict=True)
    ranking_weights: dict[str,float]

class SettingsRequest(Contract):
    settings: Settings
    expected_revision: int = Field(ge=0,strict=True)
    author: str = Field(default='팀원',max_length=80)
    sample_request: ContextRequest | None = None
    change_note: str = Field(default='',max_length=500)


def policy_hash(body):
    return hashlib.sha256(json.dumps(body,sort_keys=True,ensure_ascii=False).encode()).hexdigest()[:24]

def editable(policy):
    return {**{k:float(policy[k]) if not FIELDS[k].get('integer') else int(policy[k]) for k in FIELDS},'marketing_plan':plan(policy),'domain_rules':copy.deepcopy(policy['domain_rules']),'ranking_weights':{k:float(policy['ranking_weights'].get(k,3 if k=='SALES_REPORT_QUANTITY_DOWN' else 0)) for k in WEIGHTS}}

def describe(row):
    return {**row,'settings':editable(row['policy']),'fields':FIELDS,'weights':WEIGHTS}

class DomainSettingsArchive:
    def __init__(self,path,defaults):
        self.path=path;self.defaults=defaults
        with sqlite3.connect(path) as db:
            db.executescript("CREATE TABLE IF NOT EXISTS domain_policy_state(id TEXT PRIMARY KEY CHECK(id='active'),revision INTEGER NOT NULL,body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS domain_policy_versions(revision INTEGER PRIMARY KEY,body TEXT NOT NULL);")
    def current(self):
        with sqlite3.connect(self.path) as db: row=db.execute("SELECT body FROM domain_policy_state WHERE id='active'").fetchone()
        if row:return json.loads(row[0])
        body=json.loads(self.defaults.read_text());return {'revision':0,'policy':body,'policy_digest':policy_hash(body),'created_at':None,'author':'기본 설정','change_note':'배포 기본 기준'}
    def load(self):
        row=self.current();return DomainPolicy.model_validate(row['policy']),row['policy_digest']
    def candidate(self,body):
        active=self.current()
        if body.expected_revision!=active['revision']:raise HTTPException(409,'다른 팀원이 기준을 변경했습니다. 최신 기준을 다시 불러온 뒤 수정하세요')
        patch=body.settings.model_dump()
        if set(patch['ranking_weights'])!=set(WEIGHTS) or any(not (0<=v<=1000) for v in patch['ranking_weights'].values()):raise HTTPException(422,'점검 가중치는 지정된 항목별 0~1000 범위로 입력하세요')
        validate_plan(patch['marketing_plan'])
        rules=patch['domain_rules']
        if len(rules)>50 or len({r.get('id') for r in rules})!=len(rules) or any(set(r)!= {'id','instruction'} or not isinstance(r['id'],str) or not 1<=len(r['id'])<=100 or not isinstance(r['instruction'],str) or not 1<=len(r['instruction'])<=2000 for r in rules):raise HTTPException(422,'도메인 지침의 ID·문구를 확인하세요')
        policy={**copy.deepcopy(active['policy']),**patch,'ranking_weights':{**active['policy']['ranking_weights'],**patch['ranking_weights']},'version':f"workbench-r{active['revision']+1}"}
        try:DomainPolicy.model_validate(policy)
        except ValueError as e:raise HTTPException(422,str(e)) from e
        return {'revision':active['revision']+1,'policy':policy,'policy_digest':policy_hash(policy),'created_at':datetime.now(timezone.utc).isoformat(),'author':body.author.strip() or '팀원','change_note':body.change_note.strip()}
    def save(self,body):
        if not body.change_note.strip():raise HTTPException(422,'변경 이유를 입력하세요')
        try:next_row=self.candidate(body)
        except ValueError as e:raise HTTPException(422,str(e)) from e
        # Saved snapshots remain immutable.
        active=self.current();serialized=json.dumps(next_row,ensure_ascii=False)
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT OR IGNORE INTO domain_policy_state VALUES ('active',?,?)",(active['revision'],json.dumps(active,ensure_ascii=False)))
            db.execute("INSERT OR IGNORE INTO domain_policy_versions SELECT revision,body FROM domain_policy_state WHERE id='active' AND revision=0")
            result=db.execute("UPDATE domain_policy_state SET revision=?,body=? WHERE id='active' AND revision=?",(next_row['revision'],serialized,body.expected_revision))
            if result.rowcount!=1:raise HTTPException(409,'다른 팀원이 기준을 변경했습니다. 최신 기준을 다시 불러온 뒤 수정하세요')
            db.execute('INSERT INTO domain_policy_versions VALUES (?,?)',(next_row['revision'],serialized))
        return next_row
    def history(self):
        with sqlite3.connect(self.path) as db:rows=db.execute('SELECT body FROM domain_policy_versions ORDER BY revision DESC LIMIT 50').fetchall()
        return [describe(json.loads(r[0])) for r in rows]

def rank(contexts,policy):
    rows=[{'product_id':pid,'name':c['product']['name'],'score':sum(float(policy.ranking_weights.get(s['code'],0))+float((policy.marketing_plan or DEFAULTS)['metrics'].get(s['code'].removeprefix('MARKETING_').rsplit('_',1)[0].lower(),{}).get('weight',0)) for s in c['analysis']['signals']),'signals':[s['code'] for s in c['analysis']['signals']]} for pid,c in contexts.items()]
    return sorted(rows,key=lambda r:(-r['score'],r['product_id']))

def domain_router(service,archive,root,materials):
    router=APIRouter(prefix='/domain',tags=['domain'])
    @router.get('/settings')
    def current():return describe(archive.current())
    @router.post('/settings')
    def save(body:SettingsRequest):return describe(archive.save(body))
    @router.get('/history')
    def history():return {'items':archive.history()}
    @router.post('/preview')
    def preview(body:SettingsRequest):
        from .service import ContextService
        from .mvp_data import mvp_data
        class PreviewArchive:
            def __init__(self):self.rows={}
            def save(self,c):self.rows[c.context_id]=c
            def get(self,k):return self.rows.get(k)
        active=archive.current()
        try:candidate=archive.candidate(body)
        except ValueError as e:raise HTTPException(422,str(e)) from e
        def sample(row):
            svc=ContextService(service.provider,service.policy_path,PreviewArchive())
            policy=DomainPolicy.model_validate(row['policy']);svc.policy_loader=lambda:(policy,row['policy_digest'])
            contexts={p.product_id:svc.context(p.product_id,request=body.sample_request).model_dump(mode='json') for p in svc.products().items}
            first=next(iter(contexts.values()),None)
            # A clean checkout has no private product ZIP. Preview the demo data
            # without requiring or accidentally loading a local store export.
            mvp = {}
            if materials and materials.export_path and materials.export_path.is_file():
                try:mvp=mvp_data(root,svc,materials)['contexts']
                except FileNotFoundError:mvp={}
            return rank(contexts,policy),rank(mvp,policy),({k:first[k] for k in ['policy_version','policy_digest','missing_information','input_harness']}|{'product_id':first['product']['product_id'],'signals':first['analysis']['signals'],'marketing':first['analysis']['marketing']} if first else None)
        before=sample(active);after=sample(candidate)
        return {'base_revision':active['revision'],'candidate':describe(candidate),'datasets':[{'label':'목 상품','before':before[0],'after':after[0]},{'label':'아임우드 파일','before':before[1],'after':after[1]}],'input_before':before[2],'input_after':after[2]}
    return router
