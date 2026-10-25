import {fault,clone,now,compareDecimal} from './core.mjs';
import {captureCatalog} from './collector-sync.mjs';
import {customerSummary} from './customers.mjs';

const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const localDay=d=>new Date(d).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
export function weekStart(day){const n=new Date(day+'T00:00:00Z').getUTCDay();return shift(day,-((n+6)%7));}
const usable=m=>m&&m.recent!=null&&['complete','partial'].includes(m.status);
const complete=m=>m?.status==='complete'&&m.previous!=null&&m.recent!=null;
const number=v=>Number(v).toLocaleString('ko-KR',{maximumFractionDigits:2});
const orderMetrics=[{key:'paid_quantity',label:'최초 주문 수량',context_ref:'/analysis/orders/initial_quantity'},{key:'payment_amount',label:'최초 상품주문 결제금액',context_ref:'/analysis/orders/initial_payment_amount'}];
// Parsed HTML often wraps a sentence across lines. Do not suggest moving an unfinished fragment.
const closed=s=>/[.!?。]$/.test(s);
function passage(lines,start){
 let text='';
 for(let i=start;i<Math.min(lines.length,start+5);i++){
  text+=(text?'\n':'')+lines[i];if(text.length>350)return null;
  if(closed(lines[i]))return {text,end:i};
 }
 return null;
}

// Candidate selection is deterministic and provisional. No fabricated source, benefit or causal score.
export function buildWeeklyPlan(catalog,{products=[],associations=null,executions=[],decisions=[],reviews=[],states=[]}={},day=localDay(now())){
 const start=weekStart(day),state=new Map(states.map(s=>[s.product_id,s])),items=new Map(catalog.items.map(p=>[p.product_id,p]));
 const minimum=catalog.planning?.settings.selection.minimum_previous_quantity??5;
 const objective=catalog.planning?.settings.profile.objective||'unknown';
 const pending=[],blocked=new Set();
 for(const e of executions.filter(e=>!e.content_version_id)){
  const applied=e.executed_at?localDay(e.executed_at):null,check=applied?shift(applied,8):null;
  const reviewed=reviews.some(r=>r.execution_id===e.id&&r.status==='observed');
  if(e.state==='planned'||(applied&&(!reviewed||applied>=start))){
   blocked.add(e.product_id);
   pending.push({execution_id:e.id,product_id:e.product_id,product_name:items.get(e.product_id)?.name||e.product_id,title:e.proposal?.title||'선택한 작업',status:e.state==='planned'?'planned':check<=day?'review_due':'observing',next_check:check,executed_at:applied});
  }
 }
 for(const d of decisions)if(['accept','defer','reject'].includes(d.choice)&&localDay(d.created_at)>=start)blocked.add(d.product_id);
 const candidates=[],skipped={not_on_sale:0,in_progress:0,insufficient:0};
 for(const source of products){
  const p=items.get(source.product_id);if(!p)continue;
  if(p.sale_status!=='SALE'){skipped.not_on_sale++;continue;}
  if(blocked.has(p.product_id)){skipped.in_progress++;continue;}
  const c=state.get(p.product_id)?.seller_conditions||{},available=c.available_actions;
  const can=code=>!Array.isArray(available)||available.includes(code);
  const text=source.detail_text||'',paragraphs=text.split(/\n\s*\n|\n/).map(s=>s.trim()).filter(s=>s.replace(/[\s\u200b\ufeff]/g,'').length);
  const intro=passage(paragraphs,0),first=intro?.text||'',uses=[...new Set(p.name.match(/차량용?|탁상용?|세례|견진|성탄|결혼|답례|집들이|수납|선물/g)||[])];
  // Only move facts already in captured description; a product name alone is not new proof.
  let later=null;
  if(intro)for(let i=intro.end+1;i<paragraphs.length;i++){
   if(!uses.some(u=>paragraphs[i].includes(u)&&!first.includes(u)))continue;
   const block=passage(paragraphs,i);if(block&&block.text.length>=12){later=block.text;break;}
  }
  const add=(kind,title,reason,action,refs,metrics,extra={},tier=2)=>candidates.push({task_id:'week_'+start+'_'+p.product_id+'_'+kind,kind,product_id:p.product_id,product_ref:p.product_ref,product_name:p.name,image_url:p.image_url,title,reason,action_code:action,context_refs:refs,follow_up_metrics:metrics,baseline:{quantity:p.metrics.paid_quantity,payment_amount:p.metrics.payment_amount},status:'candidate',tier,focus:!!p.selection?.focus,goal:objective,...extra});
  const ads=source.advertising||{},am=ads.metrics||{};
  if(ads.status!=='unavailable'&&usable(am.cost)&&Number(am.cost.recent)>0&&usable(am.purchase_conversions)&&Number(am.purchase_conversions.recent)===0){
   const linked=ads.items?.length&&ads.items.every(a=>a.verification==='verified'&&String(a.product_id)===String(p.product_id));
   add('ad_review',linked?'클릭된 검색어가 이 상품 용도와 맞는지 확인':'비용이 나간 광고의 검색어·연결 상품 확인','최근 광고비 '+number(am.cost.recent)+'원에 광고 구매 전환은 0건이에요. '+(linked?'광고와 상품 연결은 확인됐으니, 클릭된 검색어부터 살펴봐요.':'광고 검색어와 상품 연결을 확인할 후보예요.'),'REVIEW_AD_SETTINGS',['/analysis/advertising'],[{key:'ad_clicks',label:'광고 클릭수',context_ref:'/analysis/advertising/metrics/clicks'},{key:'ad_cost',label:'광고비',context_ref:'/analysis/advertising/metrics/cost'},orderMetrics[0]],{target:linked?'검색광고 관리 → 이 상품 광고의 검색어 보고서':'검색광고 관리 → 이 상품에 연결된 광고·검색어',observed_ad_cost:am.cost.recent,limitations:['광고 구매 집계만으로 중단·손실을 확정하지 않아요.']},objective==='profit'?0:1);
  }
  if(first&&first.length<=350&&later&&can('detail'))add('detail_intro','구매 용도를 상세설명 앞에서 보여주기','뒤쪽에 있는 사용·선물 안내를 앞부분에서도 볼 수 있게 하는 작은 수정 후보예요.','UPDATE_PRODUCT_DESCRIPTION',['/product/detail_text','/product/name'],orderMetrics,{target:"상세 설명 → ‘"+first.slice(0,80)+"’ 문단",source_text:first,source_fact:later,draft:first+'\n\n'+later,draft_note:'확보한 두 문단으로 만든 초안이에요. 모델이 중복·누락·수정 필요성을 검토한 뒤 확정해요.',limitations:['방문·검색 순위 자료가 없어 노출·전환 개선을 보장하지 않아요.']},2);
  const pair=(associations?.pairs||[]).find(x=>{
   const answer=state.get(p.product_id)?.association_answers?.find(a=>a.snapshot_id===associations.snapshot_id&&a.pair_key===x.pair_key);
   return x.anchor_product.product_id===p.product_id&&x.assessment==='experiment_candidate'&&x.companion_product.facts?.sale_status==='SALE'&&answer?.can_introduce!=='no'&&answer?.independent_purchase!=='no';
  });
  if(pair&&can('detail')&&text.trim()&&!text.includes(pair.companion_product.name)&&c.fulfillment_capacity!=='at_limit')add('pair_intro','함께 산 상품을 사용 안내 옆에 소개하기',p.name+'과 '+pair.companion_product.name+'을 함께 산 기록이 '+number(pair.metrics.pair_orders.recent)+'건 있어요.','UPDATE_PRODUCT_DESCRIPTION',['/analysis/customer_purchase/associations','/product/detail_text'],orderMetrics,{companion_product:pair.companion_product,relationship:{pair_key:pair.pair_key,metrics:pair.metrics},limitations:['독립 구매·증정 여부와 함께 판매 가능 여부 중 미확인 조건만 제안 화면에서 확인해요.','동시 구매 변화는 관계 집계에서 따로 확인해요. 실험실 자동 전후 비교는 현재 주문·금액 기준이에요.']},2);
  const q=p.metrics.paid_quantity;
  if(complete(q)&&Number(q.change_percent)<0&&!p.selection?.low_baseline&&!p.selection?.large_order&&compareDecimal(q.previous,minimum)>=0&&Number(q.recent)>0&&can('detail')&&text.trim())add('sales_review','계속 팔리는 상품의 감소 구간부터 개선하기','최초 주문 수량 '+number(q.previous)+' → '+number(q.recent)+'개. 대량 주문·적은 기준값의 영향으로 제외된 상품은 아니에요.','UPDATE_PRODUCT_DESCRIPTION',['/analysis/orders/initial_quantity','/product/detail_text'],orderMetrics,{target:'상세 설명에서 구매 용도·구성·운영 안내를 대조',limitations:['감소 원인은 미확정이에요. 실제 부족한 안내가 없으면 변경하지 않아요.']},3);
 }
 const n=(v)=>v==null?null:String(v);
 candidates.sort((a,b)=>Number(b.focus)-Number(a.focus)||a.tier-b.tier||(a.kind==='ad_review'&&b.kind==='ad_review'?compareDecimal(b.observed_ad_cost,a.observed_ad_cost):0)||((n(b.baseline.payment_amount?.recent)!=null&&n(a.baseline.payment_amount?.recent)!=null)?compareDecimal(b.baseline.payment_amount.recent,a.baseline.payment_amount.recent):0)||a.product_id.localeCompare(b.product_id)||a.kind.localeCompare(b.kind));
 const seen=new Set(),kinds=new Set(),tasks=[],qualified=new Set(candidates.map(t=>t.product_id));
 for(const t of candidates){if(seen.has(t.product_id)||kinds.has(t.kind)||tasks.length>=3)continue;seen.add(t.product_id);kinds.add(t.kind);tasks.push({...t,rank:tasks.length+1});}
 skipped.insufficient=catalog.items.length-skipped.not_on_sale-skipped.in_progress-qualified.size;
 skipped.deferred=qualified.size-seen.size;
 return {version:'weekly-plan-1',store_id:catalog.store_id,snapshot_id:catalog.snapshot_id,policy_version:catalog.policy_version,planning_revision:catalog.planning?.revision??0,week:{start,end:shift(start,6)},compared_products:catalog.items.length,tasks,pending:pending.sort((a,b)=>Number(b.status==='review_due')-Number(a.status==='review_due')),skipped,selection_note:'진행 중인 상품 제외 → 지정 주력 상품 → 광고 확인·구매 안내·상품 조합·판매 감소 후보 순. 같은 유형은 하나만 골라요. 광고 확인은 지출액, 다른 후보는 최근 결제금액을 함께 봐요. 감소율만으로 고르지 않아요.',limitations:['이번 주 작업 후보예요. 실행 문구는 기존 출력 검사와 품질 검토를 통과해야 해요.','가게 목표·공급 조건과 맞지 않거나 개선 근거가 약하면 제안을 보류해요.'],source_period:{start:catalog.collection_start,end:catalog.sales_period_end}};
}

export async function weeklyPlan(db,meta,original,active){
 if(!meta)fault(409,'실제 수집 자료를 먼저 연결해 주세요');
 const catalog=await captureCatalog(db,meta,original,active);
 // No raw orders or customer identifiers in plan output; bounded text only for locating source passages.
 const [products,executions,decisions,reviews,states,customers]=await Promise.all([
  db.rows("SELECT product_id,substr(json_extract(body,'$.context.product.detail_text'),1,6000) AS detail_text,json_remove(json_extract(body,'$.context.analysis.advertising'),'$.daily') AS advertising FROM collector_products WHERE snapshot_id=?",meta.id),
  db.rows('SELECT body FROM executions WHERE store_id=?','imwood'),db.rows('SELECT body FROM decisions WHERE store_id=?','imwood'),db.rows('SELECT r.body FROM performance_reviews r JOIN executions e ON e.id=r.execution_id WHERE e.store_id=?','imwood'),db.rows('SELECT body FROM product_seller_state'),customerSummary(db,meta)
 ]);
 return buildWeeklyPlan(catalog,{products:products.map(p=>({...p,advertising:typeof p.advertising==='string'?JSON.parse(p.advertising):p.advertising})),executions:executions.map(r=>JSON.parse(r.body)),decisions:decisions.map(r=>JSON.parse(r.body)),reviews:reviews.map(r=>JSON.parse(r.body)),states:states.map(r=>JSON.parse(r.body)),associations:customers.associations});
}
export function taskContext(data,plan,id){
 const task=plan.tasks.find(t=>t.task_id===id);if(!task)fault(409,'이번 주 작업이 갱신됐어요. 홈에서 다시 골라 주세요');
 const out=clone(data),c=out.contexts[task.product_id];
 if(!c)fault(404,'작업 상품의 자료를 찾을 수 없습니다');
 c.analysis.store_planning={...c.analysis.store_planning,weekly_task_request:{...task,snapshot_id:plan.snapshot_id,week:plan.week,compared_products:plan.compared_products,selection_note:plan.selection_note}};
 return out;
}
