"""Configurable, bounded formulas; missing observations are never replaced by zero."""
import copy
import json
from .runtime_assets import read_asset
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP

SPEC=json.loads(read_asset('marketing.v1.json'))
DEFAULTS=SPEC['defaults']
SOURCES=SPEC['sources']
UNIQUE={'visitors','buyers'}

def plan(policy):
    value=policy.get('marketing_plan') if isinstance(policy,dict) else policy.marketing_plan
    return copy.deepcopy(value or DEFAULTS)

def validate_plan(value):
    if not isinstance(value,dict) or set(value)!=set(DEFAULTS):raise ValueError('마케팅 설정의 항목을 모두 전달하세요')
    if value['schema_version']!=1:raise ValueError('지원하지 않는 마케팅 설정 버전')
    for key,choices in {'revenue_basis':['initial','remaining'],'quantity_basis':['initial','remaining'],'order_basis':['product_order','distinct_order']}.items():
        if value[key] not in choices:raise ValueError(key+': 지원하지 않는 집계 기준')
    def numeric(v,lo,hi,integer=False):
        if isinstance(v,bool) or not isinstance(v,(int,float)) or not Decimal(str(v)).is_finite() or not lo<=v<=hi or (integer and int(v)!=v):raise ValueError('수치 설정 범위 오류')
    numeric(value['rounding_digits'],0,6,True);numeric(value['trend_threshold_percent'],0,1000);numeric(value['trend_minimum_days'],2,28,True)
    if set(value['metrics'])!=set(DEFAULTS['metrics']) or set(value['questions'])!=set(DEFAULTS['questions']):raise ValueError('지표·질문 항목을 모두 전달하세요')
    operands=set(SOURCES)|set(DEFAULTS['metrics'])
    for key,m in value['metrics'].items():
        if set(m)!=set(DEFAULTS['metrics'][key]) or m['group']!=DEFAULTS['metrics'][key]['group']:raise ValueError('지표 규격 오류: '+key)
        if type(m['enabled']) is not bool or m['operation'] not in ['total','ratio','difference'] or m['numerator'] not in operands or (m['denominator'] is not None and m['denominator'] not in operands):raise ValueError('지표 계산식 오류: '+key)
        if m['operation']=='ratio' and m['denominator'] is None:raise ValueError('비율 계산에는 분모가 필요합니다')
        if not isinstance(m['subtract'],list) or len(m['subtract'])>10 or any(x not in operands for x in m['subtract']):raise ValueError('차감 항목 오류')
        for k in ['label','unit']:
            if not isinstance(m[k],str) or not 1<=len(m[k])<=100:raise ValueError('지표 이름·단위 오류')
        numeric(m['multiplier'],0,1000);numeric(m['decline_percent'],-100,0);numeric(m['rise_percent'],0,10000);numeric(m['minimum_baseline'],0,1000000000);numeric(m['weight'],0,1000)
    visiting=set();done=set()
    def walk(key):
        if key in visiting:raise ValueError('계산식의 순환 참조: '+key)
        if key in done:return
        visiting.add(key);m=value['metrics'][key]
        refs=[m['numerator']]+([m['denominator']] if m['operation']=='ratio' else m['subtract'] if m['operation']=='difference' else [])
        for x in refs:
            if x not in SOURCES:walk(x)
        visiting.remove(key);done.add(key)
    for key in value['metrics']:walk(key)
    for key,q in value['questions'].items():
        base=DEFAULTS['questions'][key]
        if set(q)!=set(base) or q['type']!=base['type'] or type(q['enabled']) is not bool or type(q['required']) is not bool:raise ValueError('질문 규격 오류: '+key)
        for k,limit in [('label',100),('reason',500)]:
            if not isinstance(q[k],str) or not 1<=len(q[k])<=limit:raise ValueError('질문 문구 오류')
        if not isinstance(q['on_signals'],list) or len(q['on_signals'])>100 or any(not isinstance(x,str) or len(x)>100 for x in q['on_signals']):raise ValueError('질문 적용 신호 오류')
        if not isinstance(q['options'],list) or [o.get('value') for o in q['options']]!=[o['value'] for o in base['options']] or any(set(o)!= {'value','label'} or not isinstance(o['label'],str) or not 1<=len(o['label'])<=100 for o in q['options']):raise ValueError('선택지 연결값은 유지하고 표시 문구를 수정하세요')
        numeric(q['minimum'],0,1000000000);numeric(q['maximum'],q['minimum'],1000000000)
    return value

def windows(end,comparison_days,short_days):
    end=date.fromisoformat(end) if isinstance(end,str) else end
    def win(end,n):return {'start':str(end-timedelta(days=n-1)),'end':str(end),'days':n}
    recent=win(end,comparison_days);short=win(end,short_days)
    return {'previous':win(date.fromisoformat(recent['start'])-timedelta(days=1),comparison_days),'recent':recent,'previous_short':win(date.fromisoformat(short['start'])-timedelta(days=1),short_days),'recent_short':short}

def merge_source(source,extra=None):
    result=copy.deepcopy(source or {'daily':[],'periods':[]})
    if extra:
        # Additional material is explicitly input-team/seller supplied, not attributed to an API.
        by={r['date']:r for r in result['daily']}
        for row in extra.get('daily',[]):
            old=by.setdefault(row['date'],{'date':row['date'],'values':{}})
            old['values'].update(row['values'])
        result['daily']=sorted(by.values(),key=lambda r:r['date']);result['periods']+=copy.deepcopy(extra.get('periods',[]))
    return result

def calculate(source,policy,context=None):
    cfg=plan(policy);digits=cfg['rounding_digits'];quant=Decimal(1).scaleb(-digits)
    def rounded(v):return str(v.quantize(quant,rounding=ROUND_HALF_UP)) if v is not None else None
    def ratio(n,d,f=100):return None if n is None or d is None or d==0 else n/d*Decimal(str(f))
    def comparison(m,a,b,refs,reason=None):
        diff=b-a if a is not None and b is not None else None
        return dict(label=m['label'],unit=m['unit'],previous=rounded(a),recent=rounded(b),difference=rounded(diff),change_percent=rounded(ratio(diff,abs(a) if a is not None else None)),status='complete' if diff is not None else 'partial' if a is not None or b is not None else 'unavailable',reason=reason if diff is None else '이전 값이 0이므로 변화율 계산 불가' if a==0 else None,evidence_refs=refs)
    rows={r['date']:r['values'] for r in source.get('daily',[])};refs=source.get('evidence_refs',[])
    ws=windows(source['period_end'],int(policy['comparison_days']),int(policy['short_days']))
    aliases={'revenue':cfg['revenue_basis']+'_revenue','units_sold':cfg['quantity_basis']+'_quantity','orders':'product_orders' if cfg['order_basis']=='product_order' else 'distinct_orders','canceled_orders':'canceled_product_orders' if cfg['order_basis']=='product_order' else 'canceled_distinct_orders','completed_orders':'completed_product_orders' if cfg['order_basis']=='product_order' else 'completed_distinct_orders','refunded_orders':'refunded_product_orders' if cfg['order_basis']=='product_order' else 'refunded_distinct_orders'}
    def source_value(key,w):
        actual=aliases.get(key,key)
        matching=[p for p in source.get('periods',[]) if p['start']==w['start'] and p['end']==w['end'] and p.get('status')=='complete' and p.get('values',{}).get(actual) is not None]
        if matching:return Decimal(str(matching[-1]['values'][actual]))
        if key in UNIQUE:return None  # Summing daily unique people double-counts repeat visitors.
        ds=[str(date.fromisoformat(w['start'])+timedelta(days=i)) for i in range(w['days'])]
        values=[rows.get(d,{}).get(actual) for d in ds]
        return sum((Decimal(str(v)) for v in values),Decimal(0)) if all(v is not None for v in values) else None
    cache={}
    def value(key,w):
        ident=(key,w['start'],w['end'])
        if ident in cache:return cache[ident]
        if key in SOURCES:return source_value(key,w)
        return metric_value(key,w)
    def metric_value(key,w):
        ident=('metric:'+key,w['start'],w['end'])
        if ident in cache:return cache[ident]
        m=cfg['metrics'][key];v=value(m['numerator'],w)
        if not m['enabled']:v=None
        elif m['operation']=='ratio':v=ratio(v,value(m['denominator'],w),m['multiplier'])
        else:
            if m['operation']=='difference':
                for x in m['subtract']:
                    other=value(x,w);v=v-other if v is not None and other is not None else None
            if v is not None:v*=Decimal(str(m['multiplier']))
        cache[ident]=v;return v
    def issue(code,key,message):
        return {'code':code,'source':key,'message':message}
    def explain(key,w,is_metric=False):
        if (metric_value(key,w) if is_metric else value(key,w)) is not None:return []
        if is_metric or key not in SOURCES:
            m=cfg['metrics'][key]
            if not m['enabled']:return [issue('DISABLED',key,'도메인 기준에서 이 지표를 사용하지 않도록 설정했습니다.')]
            out=explain(m['numerator'],w)
            deps=[m['denominator']] if m['operation']=='ratio' else m['subtract'] if m['operation']=='difference' else []
            for dep in deps:out+=explain(dep,w)
            if m['operation']=='ratio' and value(m['denominator'],w)==0:
                label=SOURCES.get(m['denominator']) or cfg['metrics'][m['denominator']]['label']
                out.append(issue('ZERO_DENOMINATOR',m['denominator'],label+' 값이 0이므로 나눗셈을 할 수 없습니다.'))
            return list({(i['code'],i['source']):i for i in out}.values())
        actual=aliases.get(key,key);label=SOURCES[key]
        if key in UNIQUE:
            return [issue('PERIOD_AGGREGATION_REQUIRED',key,label+'의 동일 기간 중복 제거 집계가 없습니다. 일별 인원을 더해 대신하지 않습니다.')]
        ds=[str(date.fromisoformat(w['start'])+timedelta(days=i)) for i in range(w['days'])]
        present=sum(rows.get(d,{}).get(actual) is not None for d in ds)
        if present:
            return [issue('MISSING_DATES',key,f'{label}: {w["days"]}일 중 {w["days"]-present}일의 값이 없어 기간 합계를 계산하지 않습니다.')]
        ads=(context or {}).get('analysis',{}).get('advertising',{})
        if key in {'ad_spend','impressions','clicks','ad_conversions','ad_revenue'} and ads.get('reason'):
            reason=ads['reason'];mapping='상품' in reason and '광고' in reason and '연결' in reason
            return [issue('AD_MAPPING_REQUIRED' if mapping else 'AD_DATA_UNAVAILABLE',key,reason)]
        if key in {'completed_orders','refunded_orders'}:
            return [issue('COHORT_AGGREGATION_REQUIRED',key,label+'의 동일 주문 집단 기준 집계가 없습니다.')]
        if key in {'cogs','variable_costs','ad_profit'}:
            return [issue('COST_INPUT_REQUIRED',key,label+' 자료를 입력하거나 연결해야 합니다.')]
        if key in {'product_views','product_visits','add_to_cart'} and (context or {}).get('source_mode')=='capture':
            return [issue('SOURCE_NOT_CONNECTED',key,label+' 자료가 현재 수집본에 연결되어 있지 않습니다.')]
        return [issue('SOURCE_UNAVAILABLE',key,label+'의 해당 기간 원자료가 제공되지 않았습니다.')]
    def annotate(comparison,key,previous,recent):
        issues=[dict(period=period,**i) for period,w in [('previous',previous),('recent',recent)] for i in explain(key,w,True)]
        if metric_value(key,previous)==0 and comparison['recent'] is not None:
            issues.append(dict(period='change_percent',**issue('ZERO_BASELINE',key,'이전 값이 0이므로 변화율을 계산할 수 없습니다. 차이는 계산 가능합니다.')))
        comparison['issues']=issues
        if issues:
            names={'previous':'이전','recent':'최근','change_percent':'변화율'}
            comparison['reason']=' / '.join(names[i['period']]+': '+i['message'] for i in issues)
        return comparison
    output={};signals=[]
    for key,m in cfg['metrics'].items():
        vals={k:metric_value(key,w) for k,w in ws.items()};reason='필요 원자료·전체 날짜 커버리지 미확보 또는 분모 0' if m['enabled'] else '지표 사용 안 함'
        long=annotate(comparison(m,vals['previous'],vals['recent'],refs,reason),key,ws['previous'],ws['recent']);short=annotate(comparison(m,vals['previous_short'],vals['recent_short'],refs,reason),key,ws['previous_short'],ws['recent_short'])
        additive=m['operation']!='ratio' and m['numerator'] not in UNIQUE
        avg7=vals['recent_short']/ws['recent_short']['days'] if additive and vals['recent_short'] is not None else None
        avg28=vals['recent']/ws['recent']['days'] if additive and vals['recent'] is not None else None
        base7,base28=(avg7,avg28) if additive else (vals['recent_short'],vals['recent'])
        unique_count=m['operation']!='ratio' and m['numerator'] in UNIQUE
        vs=ratio(base7-base28 if base7 is not None and base28 is not None else None,abs(base28) if base28 is not None else None) if not unique_count else None
        points=[metric_value(key,{'start':str(date.fromisoformat(ws['recent_short']['start'])+timedelta(days=i)),'end':str(date.fromisoformat(ws['recent_short']['start'])+timedelta(days=i)),'days':1}) for i in range(ws['recent_short']['days'])]
        trend=None;change=None
        if m['enabled'] and len(points)>=cfg['trend_minimum_days'] and all(v is not None for v in points):
            n=Decimal(len(points));xm=(n-1)/2;ym=sum(points)/n
            slope=sum((Decimal(i)-xm)*(v-ym) for i,v in enumerate(points))/sum((Decimal(i)-xm)**2 for i in range(len(points)))
            change=ratio(slope*(n-1),abs(ym));threshold=Decimal(str(cfg['trend_threshold_percent']))
            trend='FLAT' if ym==0 or abs(change or 0)<=threshold else 'UP' if change>0 else 'DOWN'
        output[key]={**long,'group':m['group'],'enabled':m['enabled'],'formula':{k:m[k] for k in ['operation','numerator','denominator','subtract','multiplier']},'short':short,'recent_daily_average':rounded(avg7),'baseline_daily_average':rounded(avg28),'vs_baseline_percent':rounded(vs),'baseline_comparison_basis':'일평균' if additive else '기간 길이가 달라 순 인원 기준선 비교하지 않음' if unique_count else '기간별 비율 비교','trend':trend,'trend_change_percent':rounded(change),'trend_method':'일별 값의 최소제곱 직선 기울기 × (일수−1) / |일평균| × 100','trend_reason':None if trend else '일별 자료·최소 관측 일수 미충족','variable_aliases':{f'{key}_last_7d':short['recent'],f'{key}_prev_7d':short['previous'],f'{key}_wow_rate':short['change_percent'],f'{key}_avg_7d':rounded(avg7),f'{key}_avg_28d':rounded(avg28),f'{key}_vs_28d_rate':rounded(vs),f'{key}_trend_7d':trend} if int(policy['short_days'])==7 and int(policy['comparison_days'])==28 else {}}
        a=vals['previous_short'];pct=short['change_percent']
        if m['enabled'] and a is not None and abs(a)>=Decimal(str(m['minimum_baseline'])) and pct is not None:
            direction='DOWN' if Decimal(pct)<=Decimal(str(m['decline_percent'])) else 'UP' if Decimal(pct)>=Decimal(str(m['rise_percent'])) else None
            if direction:signals.append(dict(code='MARKETING_'+key.upper()+'_'+direction,kind='observed_change',metric_ref='/analysis/marketing/metrics/'+key+'/short',evidence_refs=refs))
    return {'periods':ws,'metrics':output,'definition':{'order_basis':cfg['order_basis'],'revenue_basis':cfg['revenue_basis'],'quantity_basis':cfg['quantity_basis'],'unique_count_rule':'순 방문자·구매자 수는 동일 기간 중복 제거 집계만 사용','baseline_note':'최근 기준선은 단기 기간을 포함. 전후 효과를 검증하는 대조군이 아님','missing_rule':'누락·분모 0은 null, 관측한 0만 0'},'source_notes':source.get('notes',[])},signals

def source_from_context(ctx,extra=None):
    daily={}
    for r in ctx['analysis']['orders']['daily']:
        daily[r['date']]={'date':r['date'],'values':{'initial_revenue':r['initial_payment_amount'],'remaining_revenue':r['remaining_payment_amount'],'initial_quantity':r['initial_quantity'],'remaining_quantity':r['remaining_quantity'],'product_orders':r['product_order_count']}}
    mapping={'cost':'ad_spend','purchase_conversions':'ad_conversions','purchase_revenue':'ad_revenue'}
    for r in ctx['analysis']['advertising']['daily']:
        d=daily.setdefault(r['date'],{'date':r['date'],'values':{}})
        d['values'].update({mapping.get(k,k):v for k,v in r['metrics'].items()})
    return merge_source({'period_end':ctx['periods']['recent']['end'],'daily':list(daily.values()),'periods':[],'evidence_refs':[e['evidence_id'] for e in ctx['evidence'] if 'ORDERS' in e['evidence_id'] or 'ADS' in e['evidence_id']],'notes':[]},extra)

def question_missing(cfg,conditions,codes):
    results=[]
    for key,q in cfg['questions'].items():
        answered=conditions.get(key) is not None or (key=='marketing_goal' and bool(conditions.get('goal')))
        matched=sorted(set(q['on_signals'])&set(codes))
        if q['enabled'] and q['required'] and (not q['on_signals'] or matched) and not answered:results.append({'key':key,'reason':q['reason'],'related_signals':matched,'blocks':['판매자 조건에 맞춘 최종 대응 선택']})
    return results

def question_constraints(conditions):
    c=conditions;blocked=[]
    if c.get('fulfillment_capacity')=='at_limit' or c.get('inventory_status') in ['low','nearly_out'] or c.get('ad_budget_flexibility') in ['maintain','none']:blocked.append('광고비 증액·즉시 수요 확대')
    if c.get('available_actions') is not None:
        for key,label in [('price','가격 조정'),('discount','쿠폰·할인'),('detail','상세페이지 수정'),('ad_increase','광고비 증액'),('ad_decrease','광고비 감액'),('title_thumbnail','상품명·썸네일 수정')]:
            if key not in c['available_actions']:blocked.append(label)
    return blocked


def validate_conditions(cfg,conditions):
    for key,q in cfg['questions'].items():
        v=getattr(conditions,key)
        if v is None:continue
        if q['type']=='number':
            if not q['minimum']<=v<=q['maximum']:raise ValueError(q['label']+': 입력 범위 오류')
        elif any(x not in {o['value'] for o in q['options']} for x in (v if q['type']=='multiselect' else [v])):raise ValueError(q['label']+': 선택지 연결값 오류')
    if conditions.marketing_goal and not conditions.goal:
        conditions.goal=next(o['label'] for o in cfg['questions']['marketing_goal']['options'] if o['value']==conditions.marketing_goal)

def action_conflict(action,b,c):
    c=c.model_dump() if hasattr(c,'model_dump') else c
    key={'ADJUST_PRICE':'price','UPDATE_PRODUCT_DESCRIPTION':'detail','REVISE_PRODUCT_TITLE':'title_thumbnail'}.get(action)
    if c.get('available_actions') is not None and key and key not in c['available_actions']:return '판매자가 허용하지 않은 변경'
    if action=='ADJUST_AD_BUDGET' and b is not None:
        up=Decimal(str(b))>0
        if c.get('available_actions') is not None and ('ad_increase' if up else 'ad_decrease') not in c['available_actions']:return '판매자가 허용하지 않은 광고비 변경'
        if up and '광고비 증액·즉시 수요 확대' in question_constraints(c):return '공급·재고·예산 제약과 광고 확대가 충돌'
    return None
