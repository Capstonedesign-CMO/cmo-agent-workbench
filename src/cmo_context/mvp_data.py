"""Bridge the existing I’mwood file report to the common Context contract."""
import copy,json,os,hashlib
from pathlib import Path
from datetime import date,datetime,timedelta,timezone
from decimal import Decimal,ROUND_HALF_UP
from fastapi import APIRouter,HTTPException
from .models import Context,ContextRequest,SellerConditions
from .product_facts import digest
from .domain import missing_information, constrained_actions

def report_path(root): return Path(os.getenv('CMO_SALES_REPORT',root/'var/mvp/sales-report.json'))
def mvp_data(root,service,materials):
    path=report_path(root)
    if not path.exists(): raise FileNotFoundError('아임우드 판매분석 파일을 설정하세요')
    report=json.loads(path.read_text()); products=materials.catalog();by_id={str(p['binding']['originProductNo']):p for p in products.values()}; rows={str(p['id']):p for p in report['products']}
    template=service.context(service.products().items[0].product_id,include_series=True).model_dump(mode='json')
    contexts={};catalog=[]
    policy=service.load()[1]
    recent_end=date.fromisoformat(report['history_end']);recent_start=date.fromisoformat(report['recent_start']);previous_start=date.fromisoformat(report['prior_start']);previous_end=recent_start-timedelta(days=1)
    periods={'timezone':'Asia/Seoul','boundary':'inclusive'}
    for k,start,end in [('previous',previous_start,previous_end),('recent',recent_start,recent_end),('recent_short',recent_end-timedelta(days=6),recent_end),('previous_short',recent_end-timedelta(days=13),recent_end-timedelta(days=7))]:periods[k]={'start':start.isoformat(),'end':end.isoformat(),'days':(end-start).days+1}
    snapshot='imwood_files_'+hashlib.sha256(path.read_bytes()).hexdigest()[:18]
    for pid,p in by_id.items():
        row=rows.get(str(p['binding']['channelProductNo']));ref=p['product_ref'];raw=p['origin_product'];ctx=copy.deepcopy(template);detail=p.get('detail',{});product_e='E_PRODUCT_'+ref;report_e='E_SALES_'+ref
        ctx.update(context_id='',snapshot_id=snapshot,store_id='imwood',source_mode='capture',created_at=datetime.now(timezone.utc).isoformat(),series_included=True,periods=periods,past_cases=[],operation_events=[],seller_conditions=SellerConditions().model_dump(mode='json'))
        ctx['product']={'product_id':pid,'channel_product_ids':[str(p['binding']['channelProductNo'])],'name':p['name'],'sale_status':raw.get('statusType'),'price':str(raw['salePrice']) if raw.get('salePrice') is not None else None,'stock_quantity':str(raw['stockQuantity']) if raw.get('stockQuantity') is not None else None,'representative_image_url':raw.get('images',{}).get('representativeImage',{}).get('url'),'detail_text':detail.get('text') or None,'detail_text_status':'available' if detail.get('text') else 'missing','detail_image_urls':[i['source_url'] for i in p.get('images',[]) if i.get('role')=='detail'],'options':None,'seo':None,'collected_at':p['observed_at'],'evidence_refs':[product_e]}
        unavailable=lambda label,unit:{'label':label,'unit':unit,'previous':None,'recent':None,'difference':None,'change_percent':None,'status':'unavailable','reason':'이 파일에 상품주문 원자료가 없음','evidence_refs':[]}
        for k,v in list(ctx['analysis']['orders'].items()):
            if isinstance(v,dict) and 'previous' in v: ctx['analysis']['orders'][k]=unavailable(v['label'],v['unit'])
        ctx['analysis']['orders']['daily']=[];ctx['analysis']['orders']['weekly']=[];ctx['analysis']['orders']['large_order']={'previous_max_quantity':None,'recent_max_quantity':None,'previous_max_share_percent':None,'recent_max_share_percent':None,'comparison_excluding_largest_each_period':unavailable('대량 주문 제외 비교','개')}
        ctx['analysis']['advertising'].update(status='unavailable',reason='이 파일에 검색광고 API 실적과 검증된 연결 자료가 없음',items=[],metrics={},daily=[],available_at=None)
        metrics={}
        for key,column,label,unit in [('paid_quantity','units','결제 상품 수량 (판매분석)','개'),('payment_amount','paid','결제금액 (판매분석)','원'),('product_views','views','상품 조회수 (판매분석)','회')]:
            a=row.get('prior_28',{}) if row else {};b=row.get('recent_28',{}) if row else {};valid=bool(a.get('observed_days')) and bool(b.get('observed_days'));m=unavailable(label,unit);m['reason']='상품·기간에 연결된 판매분석 자료 부족'
            if valid:
                prev,cur=Decimal(str(a[column])),Decimal(str(b[column]));delta=cur-prev;percent=(delta/prev*100).quantize(Decimal('.000001'),rounding=ROUND_HALF_UP) if prev else None
                m.update(previous=str(prev),recent=str(cur),difference=str(delta),change_percent=str(percent) if percent is not None else None,status='complete' if a['observed_days']==28 and b['observed_days']==28 else 'partial',reason=None if a['observed_days']==28 and b['observed_days']==28 else f"행 존재 일수: 이전 {a['observed_days']}/28, 최근 {b['observed_days']}/28. 행이 없는 날은 주문 0으로 확정할 수 없음",evidence_refs=[report_e])
            metrics[key]=m
        ctx['analysis']['sales_report']={'source':'제공된 네이버 판매분석 파일의 기존 집계','period_end':report['history_end'],'metrics':metrics,'weekly':row.get('weeks',[]) if row else [],'interpretation':'결제 상품 수량·결제금액·상품 조회수. 상품주문 API의 최초·잔여 수량, 검색광고 클릭·전환과 별개.'}
        signals=[{'code':'ORDER_DATA_UNAVAILABLE','kind':'data_limitation','metric_ref':None,'evidence_refs':[]}]
        q=metrics['paid_quantity'];score=0
        if raw.get('statusType') is not None and raw.get('statusType')!='SALE':score+=float(policy.ranking_weights.get('NOT_ON_SALE',0));signals.append({'code':'NOT_ON_SALE','kind':'current_state','metric_ref':None,'evidence_refs':[product_e]})
        if q['previous'] and Decimal(q['previous'])>=policy.minimum_previous_quantity and q['change_percent'] is not None and Decimal(q['change_percent'])<=policy.quantity_decline_percent:score+=float(policy.ranking_weights.get('SALES_REPORT_QUANTITY_DOWN',3));signals.append({'code':'SALES_REPORT_QUANTITY_DOWN','kind':'observed_change','metric_ref':'/analysis/sales_report/metrics/paid_quantity','evidence_refs':[report_e]})
        ctx['analysis']['signals']=signals;ctx['input_harness'].update(status='ready_with_limitations',unavailable_actions=['광고 실적에 근거한 확정적 제안','상품주문 원자료 기반 취소·대량 주문 판단'])
        ctx['data_quality'].update(orders_missing_dates=[(previous_start+timedelta(days=i)).isoformat() for i in range(56)],advertising_missing_dates=[(previous_start+timedelta(days=i)).isoformat() for i in range(56)],last_collected_at=p['observed_at'],warnings=['판매분석은 '+report['history_end']+'까지. 현재 실시간 실적이 아님.','상품 상태·가격은 '+p['observed_at']+' 스냅샷. 기간 중 과거 상태는 미확보.','판매분석 행이 없는 날짜는 0과 누락을 구분하지 못함.'])
        ctx['evidence']=[{'evidence_id':product_e,'source':'cmo_product_export_v1','fields':['상품명','가격','판매 상태','상세 본문'],'period':None,'collected_at':p['observed_at'],'note':'제공된 상품 스냅샷'}, {'evidence_id':report_e,'source':'네이버 판매분석 파일 집계','fields':['결제 상품 수량','결제금액','상품 조회수'],'period':periods['recent'],'collected_at':p['observed_at'],'note':'이전·최근 집계와 주별 추이; 판매분석의 채널상품번호를 상품 API의 channelProductNo에 연결하고 originProductNo로 내부 식별. 원자료 검토가 더 필요한 집계.'}]
        from .marketing import calculate,source_from_context
        ctx['analysis']['marketing'],extras=calculate(source_from_context(ctx),policy.model_dump(mode='json'),ctx)
        ctx['analysis']['signals'].extend(extras)
        score+=sum(float((policy.marketing_plan or {}).get('metrics',{}).get(x['code'].removeprefix('MARKETING_').rsplit('_',1)[0].lower(),{}).get('weight',0)) for x in extras)
        ctx['context_id']='ctx_'+digest({k:v for k,v in ctx.items() if k not in ['context_id','created_at']})[:24];contexts[pid]=Context.model_validate(ctx).model_dump(mode='json')
        catalog.append({'product_id':pid,'product_ref':ref,'name':p['name'],'price':ctx['product']['price'],'sale_status':raw.get('statusType'),'image_url':ctx['product']['representative_image_url'],'score':score,'signals':signals,'metrics':metrics,'weeks':row.get('weeks',[]) if row else []})
    catalog.sort(key=lambda p:(-p['score'],p['product_id']))
    return {'contexts':contexts,'catalog':{'store_id':'imwood','name':'아임우드','source_mode':'file_report','product_snapshot_at':report['snapshot_at'],'sales_period_end':report['history_end'],'previous':periods['previous'],'recent':periods['recent'],'policy_version':policy.version,'policy_digest':template['policy_digest'],'ranking_basis':f'이전 결제 수량 {policy.minimum_previous_quantity}개 이상·변화율 {policy.quantity_decline_percent}% 이하 등 조건별 가중치 합. 확인 우선순위이며 원인·대응 효과 점수가 아님.','items':catalog}}

def mvp_router(root,service,materials,feedback):
    r=APIRouter(tags=['mvp'])
    def data():
        try:return mvp_data(root,service,materials)
        except FileNotFoundError as e:raise HTTPException(503,str(e))
    @r.get('/mvp/catalog')
    def catalog():return data()['catalog']
    @r.post('/mvp/products/{pid}/context')
    def context(pid:str,body:ContextRequest):
        d=data()
        if pid not in d['contexts']:raise HTTPException(404,'상품을 찾을 수 없습니다')
        from .marketing import calculate,source_from_context,merge_source,validate_conditions,plan
        domain=service.load()[1]
        try:validate_conditions(plan(domain),body.seller_conditions)
        except ValueError as e:raise HTTPException(422,str(e)) from e
        ctx=copy.deepcopy(d['contexts'][pid]);ctx['seller_conditions']=body.seller_conditions.model_dump(mode='json');ctx['operation_events']=[v.model_dump(mode='json') for v in body.operation_events]
        ctx['past_cases']=([i['case'] for i in feedback.items('cases',pid,ctx['store_id'])] if body.include_past_cases else [])
        domain=service.load()[1]
        ctx['past_cases']=sorted(ctx['past_cases'],key=lambda c:c['executed_at'],reverse=True)[:domain.max_past_cases]
        source=merge_source(source_from_context(ctx),body.marketing_data.model_dump(mode='json') if body.marketing_data else None)
        if body.marketing_data:
            source['evidence_refs'].append('E_MARKETING_INPUT');ctx['evidence'].append({'evidence_id':'E_MARKETING_INPUT','source':body.marketing_data.source_ref,'fields':sorted({k for row in [*body.marketing_data.daily,*body.marketing_data.periods] for k in row.values}),'collected_at':datetime.now(timezone.utc).isoformat(),'period':None,'note':'추가 제공한 집계 자료'})
        ctx['analysis']['marketing'],extras=calculate(source,domain.model_dump(mode='json'),ctx)
        ctx['analysis']['signals']=[s for s in ctx['analysis']['signals'] if not s['code'].startswith('MARKETING_')]+extras
        typed=Context.model_validate(ctx)
        missing=missing_information(domain,body.seller_conditions,typed.analysis.signals)
        ctx['missing_information']=[m.model_dump(mode='json') for m in missing]
        ctx['input_harness']['unavailable_actions']=sorted({action for m in missing for action in m.blocks}|set(constrained_actions(domain,body.seller_conditions))|{'광고 실적에 근거한 확정적 제안','상품주문 원자료 기반 취소·대량 주문 판단'})
        ctx['context_id']='ctx_'+digest({k:v for k,v in ctx.items() if k not in ['context_id','created_at']})[:24]
        typed=Context.model_validate(ctx);service.archive.save(typed);return typed
    @r.get('/mvp/records')
    def records():
        gens=[]
        for gen in feedback.generations.recent(100):
            ctx=service.archive.get(gen.context_id)
            if ctx and ctx.store_id=='imwood':gens.append(gen.model_dump(mode='json'))
        return {'generations':gens,'decisions':feedback.items('decisions',store_id='imwood'),'executions':feedback.items('executions',store_id='imwood')}
    return r
