// Snapshot-level baskets; neither a recommender ranking nor a future probability model.
export const ASSOCIATION_RULES={minimum_anchor_orders:5,minimum_pair_orders:3,minimum_pair_customers:3,minimum_lift_exclusive:"1.000000",maximum_pairs:8};
const integer=v=>typeof v==='string'&&/^\d+(?:\.0+)?$/.test(v)?BigInt(v.split('.')[0]):null;
const ratio=(n,d,scale=1n)=>d?((BigInt(n)*scale*1000000n/BigInt(d))/1000000n)+'.'+String(BigInt(n)*scale*1000000n/BigInt(d)%1000000n).padStart(6,'0'):null;
const metric=(label,unit,value)=>({label,unit,previous:null,recent:value==null?null:String(value),difference:null,change_percent:null,status:value==null?'unavailable':'complete',evidence_refs:['E_PURCHASE_ASSOCIATIONS']});
export function purchaseAssociations(rows,meta,pid=null,names={}){
 const excluded={missing_link:0,missing_values:0,zero_payment:0,cancelled_or_returned:0},orders=new Map(),seen=new Set();
 for(const r of rows){
  if(seen.has(r.line_ref))continue;seen.add(r.line_ref);
  if(r.link_status!=='linked'||!r.customer_ref||!r.order_ref){excluded.missing_link++;if(r.order_ref){const o=orders.get(r.order_ref)||{customer:null,products:new Set(),invalid:true};o.invalid=true;orders.set(r.order_ref,o);}continue;}
  const values=['initial_quantity','remaining_quantity','initial_payment_amount','remaining_payment_amount'].map(k=>integer(r[k]));
  let reason=null;
  if(values.some(v=>v===null))reason='missing_values';
  else if(values[0]===0n||values[2]===0n)reason='zero_payment';
  else if(values[0]!==values[1]||values[2]!==values[3])reason='cancelled_or_returned';
  const order=orders.get(r.order_ref)||{customer:r.customer_ref,products:new Set(),invalid:false};
  if(reason){excluded[reason]++;order.invalid=true;}
  // Whole basket is excluded if any linked line is free, incomplete or changed.
  // This prevents promotion/gift and return lines silently changing the denominator.
  order.products.add(r.product_id);orders.set(r.order_ref,order);
 }
 const baskets=[...orders.values()].filter(o=>!o.invalid),counts=new Map(),pairs=new Map();
 for(const o of baskets){const products=[...o.products].sort();for(const p of products)counts.set(p,(counts.get(p)||0)+1);
  for(let i=0;i<products.length;i++)for(let j=i+1;j<products.length;j++){const key=JSON.stringify([products[i],products[j]]),p=pairs.get(key)||{ids:[products[i],products[j]],orders:0,customers:new Set()};p.orders++;p.customers.add(o.customer);pairs.set(key,p);}}
 const items=[];
 for(const p of pairs.values()){
  if(pid&&!p.ids.includes(pid))continue;
  const anchor=pid||p.ids[0],other=p.ids.find(x=>x!==anchor),a=counts.get(anchor),b=counts.get(other),candidate=a>=ASSOCIATION_RULES.minimum_anchor_orders&&p.orders>=ASSOCIATION_RULES.minimum_pair_orders&&p.customers.size>=ASSOCIATION_RULES.minimum_pair_customers&&BigInt(p.orders)*BigInt(baskets.length)>BigInt(a)*BigInt(b);
  items.push({pair_key:[anchor,other].sort().join(':'),anchor_product:{product_id:anchor,name:names[anchor]||anchor},companion_product:{product_id:other,name:names[other]||other},assessment:candidate?'experiment_candidate':'insufficient_sample',metrics:{anchor_orders:metric('기준 상품 포함 주문','건',a),companion_orders:metric('함께 볼 상품 포함 주문','건',b),pair_orders:metric('같은 주문에서 함께 구매','건',p.orders),pair_customers:metric('함께 구매한 가명 구매자','명',p.customers.size),observed_conditional_percent:metric('기준 상품 주문 중 함께 산 비율','%',ratio(p.orders,a,100n)),companion_baseline_percent:metric('전체 유효 주문 중 상대 상품 포함 비율','%',ratio(b,baskets.length,100n)),lift:metric('관측 동시 구매 lift','배',ratio(BigInt(p.orders)*BigInt(baskets.length),BigInt(a)*BigInt(b)))}});
 }
 items.sort((a,b)=>Number(b.metrics.pair_orders.recent)-Number(a.metrics.pair_orders.recent)||a.companion_product.product_id.localeCompare(b.companion_product.product_id));
 const expected=meta?Math.round((Date.parse(meta.end)-Date.parse(meta.start))/86400000)+1:0,complete=meta?.customer_linkage?.coverage_days.length===expected&&excluded.missing_link===0;
 return {version:'purchase-associations-1.0.0',status:!baskets.length?'no_eligible_orders':!items.length?'no_pairs':'observed',snapshot_id:meta?.snapshot_id??null,period:{start:meta?.start??null,end:meta?.end??null},scope:'same_checkout_retained_paid_baskets',coverage_status:complete?'complete':'partial',rules:{...ASSOCIATION_RULES},metrics:{eligible_orders:metric('가게 전체 유효 주문','건',baskets.length),excluded_orders:metric('무료·취소·반품·누락으로 제외된 연결 주문','건',[...orders.values()].filter(o=>o.invalid).length)},excluded_rows:excluded,total_pair_count:items.length,pairs:items.slice(0,ASSOCIATION_RULES.maximum_pairs),interpretation:'같은 결제 주문의 상품 조합입니다. 여러 옵션 행은 상품 하나로 셉니다. 분모는 선택 상품만이 아니라 가게 전체의 유효 주문입니다. 무료 행·취소/반품으로 수량 또는 금액이 달라진 행·미확보 수치가 있는 연결 주문은 통째로 제외합니다. 유료 증정품이나 묶음 행사 여부는 이 자료만으로 확인할 수 없습니다. 비율과 lift는 이 기간의 관측이며 향후 구매 확률·원인·추천 효과를 뜻하지 않습니다. 기준을 넘겨도 통계적 유의성이나 실행 효과가 검증된 것은 아닙니다. 판매 상태·제작 여력·마진·행사 조건을 확인한 뒤 함께 소개하는 실험 후보로 사용합니다.'};
}
export function checkAssociationClaims(result,ctx,issue){
 if(!ctx.analysis?.customer_purchase?.associations)return;
 const currentPairs=ctx.analysis.customer_purchase.associations.pairs||[];
 const answeredRequest=(text,pair)=>pair.seller_confirmation&&Object.entries({independent_purchase:/(?:증정|의무\s*세트|독립.{0,8}구매)/,can_introduce:/(?:판매|함께.{0,5}소개).{0,10}가능\s*(?:여부|한지|합니까|하나요)/}).some(([key,re])=>['yes','no'].includes(pair.seller_confirmation[key])&&re.test(text));
 if(result.type==='hold'&&currentPairs.some(p=>p.decision_support?.workflow_version==='association-intro-2')){
  const selected=[...new Set((result.context_refs||[]).map(r=>r.match(/^\/analysis\/customer_purchase\/associations\/pairs\/(\d+)(?:\/|$)/)?.[1]).filter(v=>v!==undefined))].map(i=>currentPairs[Number(i)]).filter(Boolean);
  for(const [i,text] of (result.required_information||[]).entries()){
   if(/(?:동시\s*구매|함께\s*(?:산|구매|담긴)|조합\s*주문).{0,15}(?:건수|주문\s*수|발생\s*여부|비율)/.test(text))issue('WEAK_JUSTIFICATION','/result/required_information/'+i,'이미 제공된 동시 구매 집계를 추가 정보로 요구할 수 없음');
   if(selected.length&&selected.every(p=>answeredRequest(text,p)))issue('WEAK_JUSTIFICATION','/result/required_information/'+i,'판매자가 이미 답한 소개·독립 구매 조건을 다시 요구할 수 없음');
  }
 }
 const risky=/(?:다음|향후|앞으로).{0,12}구매.{0,5}확률|(?:네이버|스마트스토어).{0,25}(?:개인별|고객별|유사도).{0,25}(?:노출\s*(?:순서|순위)|우선\s*노출|자동\s*추천)/;
 function walk(v,path='/result'){if(typeof v==='string'&&v.split(/[。.!?\n]/).some(t=>risky.test(t)&&!/(?:아닙|않|없|금지|불가|단정하지|확정하지|뜻하지)/.test(t)))issue('CONDITION_CONFLICT',path,'동시 구매 집계로 미래 구매 확률이나 네이버 개인별 노출 제어를 확정할 수 없음');else if(Array.isArray(v))v.forEach((x,i)=>walk(x,path+'/'+i));else if(v&&typeof v==='object')Object.entries(v).forEach(([k,x])=>walk(x,path+'/'+k));}walk(result);
 for(const [i,p] of (result.proposals||[]).entries()){
  const refs=[...(p.context_refs||[]),...(p.execution_plan?.context_refs||[])];
  const declared=[...new Set(refs.map(r=>r.match(/^\/analysis\/customer_purchase\/associations\/pairs\/(\d+)(?:\/|$)/)?.[1]).filter(v=>v!==undefined))];
  const pairs=ctx.analysis.customer_purchase.associations.pairs||[];
  // Missing self-declared references must not switch off the condition checks.
  // Match newly introduced literal names, not names already in preserved source.
  const plan=p.execution_plan||{},normalize=s=>String(s||'').normalize('NFKC').replace(/\s+/g,'');
  const next=String(plan.replacement_text||''),source=String(plan.current_text||'');
  const added=plan.mode==='change'?(source&&next.startsWith(source)?next.slice(source.length):next.replace(source,'')):'';
  const inferred=pairs.flatMap((pair,j)=>{const name=normalize(pair.companion_product?.name);return name.length>=4&&normalize(added).includes(name)?[String(j)]:[];});
  const introCue=/(?:함께\s*(?:살펴볼\s*상품|살펴보|구매|소개)|연관\s*상품)/.test(added);
  const related=refs.some(r=>r.startsWith('/analysis/customer_purchase/associations'))||inferred.length>0||introCue;
  const selected=[...new Set([...declared,...inferred])];
  for(const index of inferred)if(!declared.includes(index))issue('UNKNOWN_REFERENCE','/result/proposals/'+i+'/context_refs','새로 소개한 상대 상품의 조합 경로가 누락됨: /analysis/customer_purchase/associations/pairs/'+index);
  // Old archived contexts keep their original validation behavior.
  if(related&&pairs.some(pair=>pair.decision_support)){
   if(!selected.length)issue('MISSING_CONDITION','/result/proposals/'+i,'사용한 상품 조합의 실제 경로가 필요함');
   if(!(p.evidence_refs||[]).includes('E_PURCHASE_ASSOCIATIONS'))issue('UNKNOWN_REFERENCE','/result/proposals/'+i,'동시 구매 집계 근거가 제안에 누락됨');
   for(const index of selected){
    const pair=pairs[Number(index)];if(!pair?.decision_support)continue;
    const support=pair.decision_support,plan=p.execution_plan||{};
    if(support.workflow_version==='association-intro-2'){
     const knownRequest=/(?:동시\s*구매|함께\s*(?:산|구매|담긴)|조합\s*주문).{0,15}(?:건수|주문\s*수|발생\s*여부|비율).{0,12}(?:확인|점검|집계|계산|추적)/;
     for(const text of [...(p.steps||[]),...(plan.checks_before_execution||[])]){
      if(knownRequest.test(text)&&!/(?:실행\s*(?:후|이후)|소개\s*(?:후|이후)|새로\s*발생|향후|앞으로|다음\s*수집)/.test(text))issue('WEAK_JUSTIFICATION','/result/proposals/'+i,'이미 계산한 동시 구매 건수·비율을 판매자에게 다시 확인시키지 말고 누락된 판매자 조건만 확인하세요');
      if(plan.mode==='check'&&answeredRequest(text,pair))issue('WEAK_JUSTIFICATION','/result/proposals/'+i,'판매자가 이미 답한 소개·독립 구매 조건을 반복 점검하지 마세요');
     }
     if(plan.mode==='check'&&['intro_test_ready','intro_pilot_ready'].includes(support.status)&&ctx.seller_conditions?.available_actions?.includes('detail')&&ctx.product?.detail_text?.trim())issue('WEAK_JUSTIFICATION','/result/proposals/'+i,'소개 조건과 원문이 확보됐습니다. 반복 점검 대신 상세 설명의 정확한 위치와 붙여 넣을 소개 문구를 작성하세요');
     if(plan.mode==='change'&&p.action_code==='UPDATE_PRODUCT_DESCRIPTION'){
      const normalize=s=>String(s||'').normalize('NFKC').replace(/\s+/g,'');
      const source=String(plan.current_text||'').trim(),next=String(plan.replacement_text||'').trim();
      const anchor=source.split(/\n+/).map(s=>s.trim().replace(/^\d+[.)]\s*/, '')).filter(s=>s.length>=4).some(s=>normalize(plan.target).includes(normalize(s.slice(0,12))));
      if(!anchor||!/(?:아래|뒤|다음|하단|덧붙|이어서)/.test(plan.target||''))issue('MISSING_CONDITION','/result/proposals/'+i+'/execution_plan/target','확보한 원문의 식별 문구와 그 바로 아래에 추가할 위치를 명시하세요');
      if(!source||!next.startsWith(source)||next.slice(source.length).trim().length<10)issue('FACT_LOSS','/result/proposals/'+i+'/execution_plan/replacement_text','기존 문단을 그대로 보존하고 그 뒤에 완성된 조합 소개 문구를 덧붙이세요');
      const names=String(pair.companion_product?.name||'').split(/[\s/.,·]+/).filter(s=>s.length>=2&&!/\d/.test(s)&&!['아임우드','심상무','상품','선물','나무'].includes(s));
      if(names.length&&!names.some(s=>normalize(next.slice(source.length)).includes(normalize(s))))issue('MISSING_CONDITION','/result/proposals/'+i+'/execution_plan/replacement_text','추가 소개 문구에 함께 소개할 상대 상품을 실제 이름으로 명시하세요');
      if(support.status==='intro_pilot_ready'&&!(result.limitations||[]).some(s=>/(?:사례|표본|주문).*(?:적|부족)|소규모.*시험/.test(s)))issue('MISSING_CONDITION','/result/limitations','사례가 적은 조합은 제한된 소개 시험이며 효과가 확인되지 않았다는 한계를 표시하세요');
      if(/인기\s*(?:조합|상품)|검증된\s*조합|많은\s*(?:고객|분).*(?:함께|선택)|구매\s*확률/.test(next.slice(source.length)))issue('UNSUPPORTED_FACT','/result/proposals/'+i+'/execution_plan/replacement_text','동시 구매 관측을 인기·검증된 조합 또는 미래 구매 확률로 홍보할 수 없음');
     }
    }
    if(p.execution_plan?.mode==='change'){
     if(!['intro_test_ready','intro_pilot_ready'].includes(pair.decision_support.status)||!['enough','some'].includes(ctx.seller_conditions?.fulfillment_capacity))issue('CONDITION_CONFLICT','/result/proposals/'+i,'독립 구매·판매 가능·공급 조건 확인 전 조합 소개를 변경할 수 없음');
     if(p.action_code==='UPDATE_PRODUCT_DESCRIPTION'&&!ctx.seller_conditions?.available_actions?.includes('detail'))issue('CONDITION_CONFLICT','/result/proposals/'+i,'판매자가 상세페이지 수정을 가능한 작업으로 선택하지 않음');
     const follow=p.execution_plan.follow_up_metric_refs||[];
     if(!['anchor_orders','pair_orders'].every(k=>follow.includes('/analysis/customer_purchase/associations/pairs/'+index+'/metrics/'+k)))issue('MISSING_CONDITION','/result/proposals/'+i,'조합 시험에 기준 상품 주문 수와 조합 주문 수의 추적 경로가 필요함');
    }
   }
  }
  if(refs.some(r=>r.startsWith('/analysis/customer_purchase/associations'))&&(p.action_code==='ADJUST_PRICE'||p.action_code==='ADJUST_AD_BUDGET'))issue('CONDITION_CONFLICT','/result/proposals/'+i,'함께 구매 집계만으로 가격·광고 예산 변경을 결정하지 않습니다. 마진·광고 성과를 별도로 확인하세요.');
 }
}

// Seller confirmations belong to a specific capture and pair, never to an array index.
export function associationDecision(associations,state={}){
 if(!associations)return null;
 const result=structuredClone(associations),answers=state.association_answers||[];
 for(const [i,pair] of result.pairs.entries()){
  const confirmation=answers.find(a=>a.snapshot_id===result.snapshot_id&&a.pair_key===pair.pair_key);
  pair.seller_confirmation=confirmation?{can_introduce:confirmation.can_introduce,independent_purchase:confirmation.independent_purchase,answered_at:confirmation.answered_at}:{can_introduce:'unknown',independent_purchase:'unknown',answered_at:null};
  const facts=pair.companion_product.facts,own=pair.anchor_product.facts;
  const blocked=pair.seller_confirmation.can_introduce==='no'||pair.seller_confirmation.independent_purchase==='no'||(facts?.sale_status&&facts.sale_status!=='SALE')||(own?.sale_status&&own.sale_status!=='SALE');
  const ready=!blocked&&facts?.sale_status==='SALE'&&own?.sale_status==='SALE'&&pair.seller_confirmation.can_introduce==='yes'&&pair.seller_confirmation.independent_purchase==='yes'&&['enough','some'].includes(state.seller_conditions?.fulfillment_capacity);
  const pending=[];
  for(const key of ['can_introduce','independent_purchase'])if(pair.seller_confirmation[key]==='unknown')pending.push('/analysis/customer_purchase/associations/pairs/'+i+'/seller_confirmation/'+key);
  if(!['enough','some','at_limit'].includes(state.seller_conditions?.fulfillment_capacity))pending.push('/seller_conditions/fulfillment_capacity');
  if(facts?.sale_status!=='SALE'||own?.sale_status!=='SALE')pending.push('현재 판매 가능한지 판매자 확인 필요');
  pair.decision_support={workflow_version:'association-intro-2',status:blocked?'do_not_introduce':ready?(pair.assessment==='experiment_candidate'?'intro_test_ready':'intro_pilot_ready'):pair.assessment==='insufficient_sample'?'explore_only':'confirm_first',
   pending_seller_information:blocked?[]:pending,
   introduction_rule:'원문 식별 문구가 있는 문단 바로 아래에 소개 문구를 추가합니다. 기존 문단은 그대로 보존합니다. 미확인 혜택·세트·할인·인기·호환성은 추가하지 않습니다. 표본 부족은 소규모 시험으로만 취급합니다.',
   metric_refs:['pair_orders','anchor_orders','observed_conditional_percent'].map(k=>'/analysis/customer_purchase/associations/pairs/'+i+'/metrics/'+k),
   follow_up:'실제로 소개한 두 상품·위치·날짜를 기록하고, 같은 제외 조건과 같은 길이의 기간으로 기준 상품 주문 수·조합 주문 수를 비교합니다. 원인을 확정하지 않습니다.'};
 }
 return result;
}
