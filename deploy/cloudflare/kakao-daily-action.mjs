// Separate seller entry point: only concrete, reversible edits supported by observed facts.
// Existing Top3/Jev recommendations remain unchanged. No generated bid/budget amounts.
import {koreaDay,ownerMeasurement} from './chat-pilot.mjs';
export const DAILY_ACTION_POLICY='material-action.2';

export function dailyTitleEdit(name){
 const seen=new Set(),removed=[];
 const after=String(name||'').replace(/[^\s()[\]\/·,]+/gu,token=>{
  const key=token.normalize('NFKC').toLowerCase();
  if(!/^[가-힣]{2,}$/u.test(key))return token;
  if(seen.has(key)){removed.push(token);return '';}
  seen.add(key);return token;
 }).replace(/[ \t]{2,}/g,' ').trim();
 return removed.length&&after?{before:name,after,removed:[...new Set(removed)]}:null;
}
export function chooseDailyAction(overview,events=[],now=new Date()){
 return assessDailyActions(overview,events,now).selected;
}
export function assessDailyActions(overview,events=[],now=new Date()){
 const today=koreaDay(now),snapshot=overview.snapshot;
 const collected=Date.parse(snapshot?.collected_at),age=now.getTime()-collected;
 const result={policy:DAILY_ACTION_POLICY,selected:null,maintenance:[],excluded:[],reason:'no_material_executable_action'};
 if(!snapshot?.end||!Number.isFinite(collected)||age<0||age>3*86400000||snapshot.end>today||Date.parse(today+'T00:00:00Z')-Date.parse(snapshot.end+'T00:00:00Z')>3*86400000)return {...result,reason:'stale_source'};
 const candidates=[];
 for(const p of overview.daily_candidates||overview.top3||[]){
  const context=p.comparison_context;
  const titleEdit=dailyTitleEdit(p.name);
  if(titleEdit&&titleEdit.removed.every(word=>p.seo_review?.repeated?.includes(word.normalize('NFKC').toLowerCase())))result.maintenance.push({product_id:p.product_id,action_id:'CT02',reason:'low_priority_listing_cleanup',edit:titleEdit});
  if(p.cases?.some(c=>c.id==='I03')||context?.source?.snapshot_id!==snapshot.id||context.product?.name!==p.name)continue;
  // The first material plan supported here is stopping one verified active ad for
  // a currently unavailable product. Other action types must gain concrete plans
  // and measurement evidence before joining this menu; readiness alone is insufficient.
  const a=p.comparison_candidates?.find(a=>a.id==='AD15');
  if(!a)continue;
  const exclude=reason=>result.excluded.push({product_id:p.product_id,action_id:a.id,reason});
  if(a.task_kind!=='action_review'||a.readiness?.status!=='review_ready'||a.readiness.missing_fact_ids?.length||a.readiness.blocked_reasons?.length||!a.required_facts?.length||a.required_facts.some(f=>f.status!=='observed')){exclude('missing_prerequisites');continue;}
  if(!p.cases?.some(c=>c.id==='C06')||!['SUSPENSION','OUTOFSTOCK','CLOSE','UNADMISSION','REJECTION'].includes(p.sale_status)||context.facts?.sale_status?.value!==p.sale_status){exclude('no_verified_sale_block');continue;}
  const spend=context.facts?.ad_recent;
  if(spend?.status!=='observed'||!Number.isFinite(spend.value?.cost)||spend.value.cost<10000||spend.period?.days!==14){exclude('insufficient_material_spend');continue;}
  const statuses=context.facts?.ad_status;
  // This explicit contract is not currently collected by the production adapter.
  // Aggregate spend or ad-link dates must never be promoted to current ad status.
  const ads=Array.isArray(statuses?.value?.items)?statuses.value.items:[];
  const active=ads.filter(ad=>ad.product_id===p.product_id&&ad.status==='ACTIVE'&&ad.scope==='single_product'&&typeof ad.ad_id==='string'&&/^[-a-zA-Z0-9_]{1,100}$/.test(ad.ad_id)&&typeof ad.name==='string'&&ad.name.trim()&&ad.source_ref&&Number.isFinite(Date.parse(ad.observed_at))&&now.getTime()-Date.parse(ad.observed_at)>=0&&now.getTime()-Date.parse(ad.observed_at)<=86400000);
  if(statuses?.status!=='observed'||active.length!==1||ads.length!==1||!context.ad_link?.items?.some(link=>String(link.product_id)===String(p.product_id)&&link.verification==='verified'&&link.valid_from<=snapshot.end&&(!link.valid_to||link.valid_to>=today))){exclude('no_fresh_single_product_ad_target');continue;}
  const allowed=context.seller_conditions?.available_actions;
  if(!Array.isArray(allowed)||!allowed.includes('ad_pause')){exclude('ad_pause_permission_unconfirmed');continue;}
  // A completed edit is not suggested again; a seller skip is respected for the same source.
  if(events.some(e=>e.product_id===p.product_id&&e.action_id===a.id&&(e.type==='applied'||e.type==='rejected'&&e.snapshot_id===snapshot.id)))continue;
  const ad=active[0],measure=ownerMeasurement(a.id);
  const plan={version:'daily-action.2',policy:DAILY_ACTION_POLICY,kind:'pause_unavailable_product_ad',title:'판매 중지 상품에 연결된 광고 한 건 중지하기',
   what:`‘${ad.name}’ 광고 소재 한 건을 중지해 주세요. 같은 그룹의 다른 상품 광고는 유지해 주세요.`,
   before:`광고 소재 ${ad.name} (${ad.ad_id}) · 집행 중`,after:`같은 광고 소재 ${ad.ad_id} · 중지`,
   why:`최근 14일 이 상품에 연결된 광고비는 ${spend.value.cost.toLocaleString('ko-KR')}원이고, 현재 상품 판매 상태는 ${p.sale_status}예요. 집행 중으로 확인된 해당 소재를 중지해 추가 집행을 막는 작업이에요. 최근 비용 전부가 판매 중지 후 발생했다는 뜻은 아니에요.`,
   where:`네이버 검색광고 → 해당 광고그룹 → 소재 목록 → ${ad.name} (${ad.ad_id})`,
   open_url:'https://searchad.naver.com/',open_label:'광고 관리 열기',
   steps:['광고 관리에서 위 소재 번호와 연결 상품이 일치하는지 대조해 주세요.','해당 소재만 중지하고, 같은 그룹의 다른 상품 광고와 예산은 유지해 주세요.','실제로 중지한 뒤 적용 내용과 날짜를 남겨주세요.'],
   record:'중지한 광고 소재 번호와 실제 변경 내용을 알려주세요.',
   tracking:'적용일을 남기면 당일을 뺀 전후 7일의 상품 광고비·클릭·구매와 주문 수량을 비교해요. 해당 소재의 중지 상태는 광고 관리에서 다시 확인해 주세요. 다른 변경도 함께 기록해 주세요.',
   measurement:measure,assessment:{problem:'verified_unavailable_product_with_active_ad',intervention:'pause_one_verified_product_ad',material_spend_14d:spend.value.cost,measurement:'verified_product_ad_cost_and_orders_7d',effect:'추가 광고 집행 방지',effect_status:'hypothesis_to_check',source_refs:[...a.evidence_refs||[],ad.source_ref]}};
  const action={...a,daily_plan:plan,steps:plan.steps,reason:plan.why};
  candidates.push({...p,actions:[action],comparison_candidates:[action],selector:{method:'daily_material_action',policy:DAILY_ACTION_POLICY,model_called:false,snapshot_id:snapshot.id,action_ids:[a.id]},daily_action_id:a.id});
 }
 candidates.sort((a,b)=>(a.priority??999)-(b.priority??999)||(b.impact?.ad_cost||0)-(a.impact?.ad_cost||0)||String(a.product_id).localeCompare(String(b.product_id)));
 return {...result,selected:candidates[0]||null,reason:candidates.length?'material_action_ready':result.reason};
}
export function dailyActionScope(overview,product,requestId){
 return {...overview,top3:product?[product]:[],daily_action:product?{product_id:product.product_id,action_id:product.daily_action_id}:null,daily_mode:true,recommendation_request_id:requestId};
}
