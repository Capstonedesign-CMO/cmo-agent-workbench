import copy
from datetime import date,timedelta
from cmo_context.marketing import calculate,DEFAULTS

def material():
    end=date(2026,10,2)
    daily=[]
    for i in range(56):
        values={'initial_revenue':'100000','remaining_revenue':'90000','initial_quantity':'10','remaining_quantity':'9','product_orders':'5','distinct_orders':'4','canceled_product_orders':'1','completed_product_orders':'4','refunded_product_orders':'1','product_views':'100','product_visits':'80','add_to_cart':'20','ad_spend':'10000','impressions':'1000','clicks':'50','ad_conversions':'3','ad_revenue':'60000','cogs':'30000','variable_costs':'5000','ad_profit':'15000'}
        daily.append({'date':str(end-timedelta(days=55-i)),'values':values})
    return {'period_end':str(end),'daily':daily,'periods':[{'start':str(end-timedelta(days=n-1+offset)),'end':str(end-timedelta(days=offset)),'status':'complete','values':{'visitors':'500','buyers':'25'}} for n,offset in [(28,0),(28,28),(7,0),(7,7)]],'evidence_refs':['E_TEST']}

def test_all_teammate_metrics_and_ratio_aggregation():
    cfg=copy.deepcopy(DEFAULTS)
    for m in cfg['metrics'].values():m['enabled']=True
    a,s=calculate(material(),{'comparison_days':28,'short_days':7,'marketing_plan':cfg})
    assert len(a['metrics'])==26
    expected={'revenue':'700000.000000','orders':'35.000000','units_sold':'70.000000','aov':'20000.000000','cancel_rate':'20.000000','refund_rate':'25.000000','product_views':'700.000000','visitors':'500.000000','buyers':'25.000000','purchase_cvr':'5.000000','add_to_cart':'140.000000','cart_rate':'25.000000','ad_spend':'70000.000000','impressions':'7000.000000','clicks':'350.000000','ctr':'5.000000','cpc':'200.000000','ad_conversions':'21.000000','ad_cvr':'6.000000','cpa':'3333.333333','ad_revenue':'420000.000000','roas':'600.000000','gross_profit':'490000.000000','gross_margin':'70.000000','contribution_profit':'385000.000000','poas':'150.000000'}
    assert {k:m['short']['recent'] for k,m in a['metrics'].items()}==expected
    assert a['metrics']['ctr']['recent_daily_average'] is None
    assert a['metrics']['revenue']['recent_daily_average']=='100000.000000'
    assert a['metrics']['revenue']['trend']=='FLAT'
    assert a['metrics']['visitors']['trend'] is None
    assert a['metrics']['visitors']['vs_baseline_percent'] is None

def test_missing_and_zero_denominators_are_never_fabricated():
    source=material();source['daily'][-1]['values']['clicks']=None
    a,_=calculate(source,{'comparison_days':28,'short_days':7})
    assert a['metrics']['ctr']['short']['recent'] is None
    assert a['metrics']['clicks']['trend'] is None
    for row in source['daily']:row['values']['clicks']='0'
    a,_=calculate(source,{'comparison_days':28,'short_days':7})
    assert a['metrics']['clicks']['short']['recent']=='0.000000'
    assert a['metrics']['cpc']['short']['recent'] is None
    source['periods']=[]
    # Daily unique counts must not accidentally become a period unique count.
    for row in source['daily']:row['values']['visitors']='100'
    a,_=calculate(source,{'comparison_days':28,'short_days':7})
    assert a['metrics']['visitors']['short']['recent'] is None

def test_shared_formulas_windows_questions_and_immutable_context(client):
    base=client.get('/domain/settings').json();old=client.get('/products/1001/context').json()
    settings=copy.deepcopy(base['settings']);settings['short_days']=3;settings['comparison_days']=14
    settings['marketing_plan']['metrics']['aov']['numerator']='ad_revenue'
    settings['marketing_plan']['questions']['inventory_status']['required']=True
    settings['marketing_plan']['questions']['inventory_status']['label']='확인한 재고 상태'
    body={'settings':settings,'expected_revision':0,'change_note':'기간·계산식·운영 질문 변경'}
    preview=client.post('/domain/preview',json=body)
    assert preview.status_code==200,preview.text
    assert client.get('/domain/settings').json()['revision']==0
    assert preview.json()['input_after']['marketing']['periods']['recent_short']['days']==3
    assert client.post('/domain/settings',json=body).status_code==200
    new=client.post('/products/1001/context',json={'seller_conditions':{'marketing_goal':'profit','inventory_status':'low','available_actions':['detail']}}).json()
    assert new['analysis']['marketing']['metrics']['aov']['formula']['numerator']=='ad_revenue'
    assert new['seller_conditions']['goal']=='이익 극대화'
    assert not any(m['key']=='inventory_status' for m in new['missing_information'])
    assert '광고비 증액·즉시 수요 확대' in new['input_harness']['unavailable_actions']
    assert client.get('/contexts/'+old['context_id']).json()==old

def test_input_team_supplement_and_invalid_definitions(client):
    src=material();extra={k:src[k] for k in ['daily','periods']};extra['source_ref']='평가용 집계';[p.update(source_ref='기간별 집계') for p in extra['periods']]
    c=client.post('/products/1001/context',json={'marketing_data':extra})
    assert c.status_code==200,c.text
    assert c.json()['analysis']['marketing']['metrics']['purchase_cvr']['short']['recent']=='5.000000'
    assert any(e['evidence_id']=='E_MARKETING_INPUT' for e in c.json()['evidence'])
    assert client.post('/products/1001/context',json={'marketing_data':{'source_ref':'wrong','daily':[{'date':'2026-10-02','values':{'visitors':'100'}}]}}).status_code==422
    assert client.post('/products/1001/context',json={'seller_conditions':{'inventory_status':'invented'}}).status_code==422
    base=client.get('/domain/settings').json()
    for ref in ['eval(1)','aov']:
        s=copy.deepcopy(base['settings']);s['marketing_plan']['metrics']['aov']['numerator']=ref
        assert client.post('/domain/settings',json={'settings':s,'expected_revision':0,'change_note':'invalid'}).status_code==422


def test_missing_reasons_follow_formula_source_and_window():
    s=material();ctx={'source_mode':'capture','analysis':{'advertising':{'reason':'상품과 광고의 기간별 연결을 확인하지 못함'}}}
    for r in s['daily'][-7:]: r['values']['product_orders']='0'
    for r in s['daily']:
        for k in ['product_views','ad_spend','completed_product_orders','refunded_product_orders']:r['values'].pop(k)
    s['periods']=[]
    m=calculate(s,{'comparison_days':28,'short_days':7},ctx)[0]['metrics']
    codes=lambda key:{i['code'] for i in m[key]['short']['issues']}
    assert codes('aov')=={'ZERO_DENOMINATOR'}
    assert m['aov']['short']['issues'][0]['period']=='recent'
    assert codes('product_views')=={'SOURCE_NOT_CONNECTED'}
    assert codes('buyers')=={'PERIOD_AGGREGATION_REQUIRED'}
    assert codes('refund_rate')=={'COHORT_AGGREGATION_REQUIRED'}
    assert codes('ad_spend')=={'AD_MAPPING_REQUIRED'}
    # A supplied value overrides the missing mapping for that provided metric.
    for r in s['daily']:r['values']['ad_spend']='500'
    assert not calculate(s,{'comparison_days':28,'short_days':7},ctx)[0]['metrics']['ad_spend']['short']['issues']
    s['daily'][-1]['values']['ad_spend']=None
    assert {i['code'] for i in calculate(s,{'comparison_days':28,'short_days':7},ctx)[0]['metrics']['ad_spend']['short']['issues']}=={'MISSING_DATES'}
    cfg=copy.deepcopy(DEFAULTS);cfg['metrics']['aov']['denominator']='clicks'
    assert not calculate(s,{'comparison_days':28,'short_days':7,'marketing_plan':cfg},ctx)[0]['metrics']['aov']['short']['issues']
    cfg['metrics']['revenue']['enabled']=False
    assert {i['code'] for i in calculate(s,{'comparison_days':28,'short_days':7,'marketing_plan':cfg},ctx)[0]['metrics']['revenue']['short']['issues']}=={'DISABLED'}
