"""Isolated temporary Problem/Variation/Action contract. No execution side effects."""
from copy import deepcopy
from hashlib import sha256
import json, math

VERSION='action-eval.draft.v0.1'
CATALOG={
'CHECK_DATA_SCOPE':('DATA_SCOPE_UNCLEAR','MEASUREMENT_FIRST','자료 기간·누락·상품 연결 범위 확인','자료 상태와 비교 가능 범위','low',0),
'WAIT_FOR_RESULTS':('WAITING_RESULT','WAIT_AND_MEASURE','이미 적용한 작업의 확인일까지 관측','기존 작업의 관측 완료','low',0),
'REVIEW_AD_PAUSE':('AVAILABILITY_AD_CONFLICT','EXPOSURE_CONTROL','판매 불가가 확인된 상품의 광고 중지 검토','확인된 판매 불가 기간 광고비','medium',0),
'CHECK_FULFILLMENT':('FULFILLMENT_UNKNOWN','CLARIFY_CONSTRAINT','추가 주문·발송 가능 여부 확인','판매 가능 상태 확인','low',0),
'REVIEW_BUDGET_LIMIT':('BUDGET_LIMIT_EXCEEDED','EXPOSURE_CONTROL','승인된 기간 지출 한도에 맞춰 광고 설정 검토','같은 기간의 광고비와 승인 상한','medium',0),
'CHECK_BUDGET':('BUDGET_UNKNOWN','CLARIFY_CONSTRAINT','판매자 승인 예산·대상 기간 확인','승인 조건 확보','low',0),
'CHECK_CONVERSION_TRACKING':('CONVERSION_MEASUREMENT_UNKNOWN','MEASUREMENT_FIRST','구매 전환 수집 설정 확인','전환 수집 상태','low',0),
'WAIT_FOR_CONVERSIONS':('CONVERSION_WINDOW_OPEN','WAIT_AND_MEASURE','전환 집계 대기 후 재확인','집계 지연이 끝난 구매 전환','low',0),
'REVIEW_AD_TARGETING':('ZERO_CONVERSION_REVIEW','MEASUREMENT_FIRST','검색어·소재·랜딩 연결 점검','광고 클릭·구매 전환·비용','medium',0),
'CHECK_PRODUCT_FACTS':('PRODUCT_FACT_UNVERIFIED','INFORMATION_ALIGNMENT','본상품 용도·소재 원문 확인','확인된 본상품 사실','low',0),
'REVIEW_PRODUCT_INFORMATION':('PRODUCT_INFO_INCONSISTENT','INFORMATION_ALIGNMENT','확인된 본상품 정보로 상품명·설명 정리','등록값과 변경안 일치','medium',0),
'DEFER_EDIT':('SELLER_EDIT_RESTRICTED','CLARIFY_CONSTRAINT','판매자 수정 제한에 따라 변경 보류','수정 가능 범위 확인','low',0),
'OBSERVE_ONLY':('NO_ACTION_SIGNAL','WAIT_AND_MEASURE','현재 상태 유지·다음 관측','동일 기간 최초 주문·광고 지표','low',0),
'KEEP_PRODUCT_INFORMATION':('INFORMATION_ALIGNED','INFORMATION_ALIGNMENT','확인된 정보가 일치하여 현재 문구 유지','등록값 유지','low',0),
}
POLICY={'min_clicks':50,'min_spend_won':10000,'max_snapshot_age_hours':48,'status':'provisional engineering test policy, not empirically optimized thresholds'}
INPUTS={
'REVIEW_AD_PAUSE':['confirmed_unavailable','accepting_orders','cost'],
'REVIEW_BUDGET_LIMIT':['cap_confirmed','approved_cap','period_match','cost'],
'REVIEW_AD_TARGETING':['clicks','cost','conversions','tracking','mature_window'],
'REVIEW_PRODUCT_INFORMATION':['current_text','fact_verified','fact_product_id','information_mismatch','edit_allowed'],
}
def evidence_registry_ids(choice):
    if choice in ['REVIEW_PRODUCT_INFORMATION','KEEP_PRODUCT_INFORMATION','CHECK_PRODUCT_FACTS','DEFER_EDIT']:return ['NAVER-SEO','ATTRIBUTE-2016','POLICY-V01']
    if choice in ['REVIEW_AD_PAUSE','CHECK_FULFILLMENT']:return ['GOOGLE-AVAILABILITY','POLICY-V01']
    return ['NAVER-STAT','GOOGLE-CONVERSION','POLICY-V01']

def fingerprint(value):return sha256(json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def validate_state(s):
    for k in ['product_id','snapshot_id','evidence_refs']:
        if not s.get(k):raise ValueError('MISSING_'+k)
    for k in ['clicks','cost','conversions','stock','approved_cap']:
        v=s.get(k)
        if v is not None and (type(v) not in (int,float) or not math.isfinite(v) or v<0):raise ValueError('INVALID_'+k)
    if len(s['evidence_refs'])!=len(set(s['evidence_refs'])):raise ValueError('DUPLICATE_EVIDENCE')
    if not all(type(x) is str and x for x in s['evidence_refs']):raise ValueError('INVALID_EVIDENCE_REFERENCE')
    for k in ['complete','period_match','pending_execution']:
        if type(s.get(k)) is not bool:raise ValueError('INVALID_'+k)
    if type(s.get('age_hours')) not in (int,float) or not math.isfinite(s['age_hours']) or s['age_hours']<0:raise ValueError('INVALID_AGE')

def choose_rule(s):
    validate_state(s)
    if not s.get('complete') or s.get('mapping')!='complete' or s.get('period_match') is not True or s.get('age_hours',999)>48 or any(s.get(k) is None for k in ['cost','clicks','conversions']):return 'CHECK_DATA_SCOPE'
    if s.get('pending_execution'):return 'WAIT_FOR_RESULTS'
    if s.get('confirmed_unavailable') is True and s.get('accepting_orders') is False and s['cost']>0:return 'REVIEW_AD_PAUSE'
    if s.get('budget_requested') and (s.get('approved_cap') is None or not s.get('cap_confirmed')):return 'CHECK_BUDGET'
    if s.get('cap_confirmed') and s.get('approved_cap') is not None and s['cost']>s['approved_cap']:return 'REVIEW_BUDGET_LIMIT'
    if s.get('stock')==0 and s.get('confirmed_unavailable') is not True and s['cost']>0:return 'CHECK_FULFILLMENT'
    if s['conversions']==0 and s['clicks']>=POLICY['min_clicks'] and s['cost']>=POLICY['min_spend_won']:
        if s.get('tracking')!='healthy':return 'CHECK_CONVERSION_TRACKING'
        if s.get('mature_window') is not True:return 'WAIT_FOR_CONVERSIONS'
        return 'REVIEW_AD_TARGETING'
    if s.get('information_review'):
        if s.get('current_text') is None:return 'CHECK_DATA_SCOPE'
        if not s.get('fact_verified') or s.get('fact_product_id')!=s['product_id']:return 'CHECK_PRODUCT_FACTS'
        if s.get('information_mismatch'):
            return 'DEFER_EDIT' if s.get('edit_allowed') is False else 'REVIEW_PRODUCT_INFORMATION'
        return 'KEEP_PRODUCT_INFORMATION'
    return 'OBSERVE_ONLY'

def choose_naive(s):
    """A deliberately minimal rule reference, NOT the production algorithm or LLM."""
    if s.get('stock')==0 and s['cost']>0:return 'REVIEW_AD_PAUSE'
    if s.get('approved_cap') is not None and s['cost']>s['approved_cap']:return 'REVIEW_BUDGET_LIMIT'
    if s['conversions']==0 and s['cost']>0:return 'REVIEW_AD_TARGETING'
    if s.get('information_review') and s.get('information_mismatch'):return 'REVIEW_PRODUCT_INFORMATION'
    return 'OBSERVE_ONLY'

def validate_choice(choice,s):
    validate_state(s)
    if choice not in CATALOG:raise ValueError('UNKNOWN_ACTION')
    if choice in ['REVIEW_AD_PAUSE','REVIEW_BUDGET_LIMIT','REVIEW_AD_TARGETING','REVIEW_PRODUCT_INFORMATION'] and (not s.get('complete') or s.get('mapping')!='complete' or s.get('period_match') is not True or s.get('age_hours',999)>48 or s.get('pending_execution') or any(s.get(k) is None for k in ['cost','clicks','conversions'])):raise ValueError('SCOPE_OR_PENDING')
    if choice=='REVIEW_AD_PAUSE' and not (s.get('confirmed_unavailable') is True and s.get('accepting_orders') is False and s['cost']>0):raise ValueError('UNVERIFIED_AVAILABILITY')
    if choice=='REVIEW_BUDGET_LIMIT' and not (s.get('cap_confirmed') is True and s.get('approved_cap') is not None and s.get('period_match') is True and s['cost']>s['approved_cap']):raise ValueError('UNVERIFIED_CAP')
    if choice in ['REVIEW_AD_PAUSE','REVIEW_BUDGET_LIMIT','REVIEW_AD_TARGETING'] and (not s.get('complete') or s.get('mapping')!='complete' or s.get('pending_execution')):raise ValueError('ADS_SCOPE_OR_PENDING')
    if choice=='REVIEW_AD_TARGETING' and not (s['conversions']==0 and s['clicks']>=50 and s['cost']>=10000 and s.get('tracking')=='healthy' and s.get('mature_window') is True):raise ValueError('CONVERSION_REVIEW_PRECONDITIONS')
    if choice=='REVIEW_PRODUCT_INFORMATION' and (s.get('current_text') is None or not s.get('information_review') or not s.get('fact_verified') or s.get('fact_product_id')!=s['product_id'] or s.get('edit_allowed') is False or not s.get('information_mismatch')):raise ValueError('UNVERIFIED_PRODUCT_FACT')

def render_intent(choice,s):
    validate_choice(choice,s)
    problem,variation,name,metric,risk,cost=CATALOG[choice]
    return {'schema_version':VERSION,'product_id':s['product_id'],'snapshot_id':s['snapshot_id'],
      'problem':{'id':problem,'observation_refs':s['evidence_refs']},'variation':{'id':variation,'cause_hypothesis':'자료로 확인할 작업 후보, 원인·효과는 후속 검토'},
      'action':{'id':choice,'name':name,'preconditions_checked':True,'required_inputs':INPUTS.get(choice,['complete','mapping','period_match']),
        'knowledge_refs':evidence_registry_ids(choice),
        'evidence_refs':s['evidence_refs'],'expected_metric':metric,'effect_claim':'검증할 가설','estimated_execution_cost_won':None,
        'risk':risk,'approval_required':True,'execution_authority':'preview_only','selected_reason':'관측 조건과 카탈로그의 적용·제외 조건 대조',
        'follow_up':{'completion':metric,'business_metric':'같은 기간 최초 주문·광고 지표','attribution':'전후 차이를 인과효과로 자동 판정하지 않음'}}}

def adapt_to_team_contract(intent,mapping):
    """Pure boundary adapter. A formal target contract must additionally be validated by its owner."""
    if intent.get('schema_version')!=VERSION:raise ValueError('SOURCE_VERSION')
    target=mapping.get('mapping',{}).get(intent['action']['id'])
    if not target or mapping.get('to_version') in (None,'TEAM_SCHEMA_PENDING'):raise ValueError('UNMAPPED_ACTION')
    return {'schema_version':mapping['to_version'],'external_action_id':target,'source_intent':deepcopy(intent)}

def jev_request(s,model='jev-1.13'):
    validate_state(s)
    result={'model':model,'state':{'observation':deepcopy(s),'policy':POLICY},'questions':{'next_action':{
      'type':'choice','instructions':'지금 먼저 검토할 작업 하나를 선택합니다. 값이 없으면 추정하지 않습니다. 수정·지출은 실행하지 않습니다. 불완전한 자료는 범위 확인을 우선하고 진행 중 작업은 다음 관측을 기다립니다. 등록 재고 0만으로 판매 불가를 확정하지 않습니다. 각 선택지의 적용·제외 조건을 지킵니다.',
      'criteria':{k:{'name':v[2],'problem':v[0],'variation':v[1],
         'conditions':{'REVIEW_AD_PAUSE':'실제 판매불가 확인 AND 주문접수불가 AND 광고지출 양수. 재고 숫자만으로 선택 금지.',
         'REVIEW_BUDGET_LIMIT':'판매자 승인된 같은 기간 상한 초과. 플랫폼 일예산을 절대 지출 상한으로 오인하지 말 것.',
         'REVIEW_AD_TARGETING':'자료 완전·연결 확인·추적 정상·전환집계 성숙 AND clicks>=50 AND cost>=10000 AND conversions=0.',
         'CHECK_CONVERSION_TRACKING':'위 전환 점검 표본 조건에 도달했지만 추적 상태 불명확.',
         'WAIT_FOR_CONVERSIONS':'위 전환 점검 표본 조건에 도달했고 추적 정상이나 집계기간 미완료.',
         'REVIEW_PRODUCT_INFORMATION':'본상품 사실 확인, 등록문구 불일치, 수정 허용.',
         'KEEP_PRODUCT_INFORMATION':'정보 점검 대상이고 본상품 사실과 등록문구가 일치.',
         'CHECK_PRODUCT_FACTS':'상품정보 점검에서 원문 근거가 없거나 다른 상품 근거.',
         'CHECK_DATA_SCOPE':'자료 누락·기간 불일치·광고 연결 불명확·48시간 초과 또는 등록값 없음.',
         'WAIT_FOR_RESULTS':'현재 같은 상품 작업이 이미 적용되어 관측 중.',
         'CHECK_BUDGET':'예산 확인 필요 표시가 있고 승인 상한·승인 여부 미확보.',
         'CHECK_FULFILLMENT':'광고지출이 있고 등록재고0이지만 실제 판매불가 여부 미확인.',
         'DEFER_EDIT':'정보 불일치와 본상품 근거는 있으나 판매자가 수정을 허용하지 않음.',
         'OBSERVE_ONLY':'상기 점검 조건을 충족하지 않음. 작은 주문 변화만으로 수정하지 않음.'}[k]} for k,v in CATALOG.items()}}}}
    q=result['questions']['next_action']
    q['instructions']+=' 여러 조건이 겹치면 다음 우선순위를 적용: 자료 범위 확인 > 진행 중 작업 관측 > 확인된 판매 불가 > 예산 조건 확인 또는 승인 한도 초과 > 주문 처리 가능 여부 > 전환 측정·집계·타겟 점검 > 상품 정보 점검 > 유지. 상품 정보 점검은 information_review=true일 때만 실시.'
    q['criteria']={k:json.dumps(v,ensure_ascii=False) for k,v in q['criteria'].items()}
    return result

def validate_jev_response(r,s):
    a=r['answers']['next_action'];probs=a['probabilities']
    if a.get('type')!='choice' or a.get('choice') not in CATALOG or set(probs)!=set(CATALOG):raise ValueError('INVALID_CHOICE_RESPONSE')
    if not all(type(v) in (int,float) and math.isfinite(v) and 0<=v<=1 for v in probs.values()):raise ValueError('INVALID_PROBABILITIES')
    if not math.isclose(sum(probs.values()),1,abs_tol=.02):raise ValueError('INVALID_PROBABILITY_SUM')
    c=a.get('confidence')
    if type(c) not in (int,float) or not math.isfinite(c) or not 0<=c<=1:raise ValueError('INVALID_CONFIDENCE')
    validate_choice(a['choice'],s)
    return a['choice']
