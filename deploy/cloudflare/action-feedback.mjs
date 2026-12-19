// Bounded, traceable ranking hints from reviewed observations. Never causal rewards
// and never an alternative to the current action's prerequisite/permission gates.
export const FEEDBACK_VERSION='action-feedback.v1';
export const FEEDBACK_POLICY=Object.freeze({min_dimensions:3,min_similarity:.7,half_life_days:90,prior_weight:2,max_adjustment:.25,max_cases:5});
const number=v=>v!==null&&v!==undefined&&v!==''&&typeof v!=='boolean'&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const stamp=v=>date(v)?Date.parse(v+'T23:59:59+09:00'):Date.parse(v);
const level=(v,cap)=>v===null?null:clamp(Math.log1p(v)/Math.log1p(cap));
const round=v=>Math.round(v*1e6)/1e6;
export function stateVector(product={}){
 const q=product.metrics?.paid_quantity||{},previous=number(q.previous),recent=number(q.recent),ad=product.ad_period?.recent||{};
 const features={orders_level:level(recent,1000),orders_change:previous===null||recent===null?null:(1+(recent-previous)/(recent+previous+1))/2,
  ad_spend:level(number(ad.cost),1000000),ad_purchase_present:number(ad.purchase_conversions)===null?null:Number(Number(ad.purchase_conversions)>0),
  sale_active:typeof product.sale_status==='string'?Number(product.sale_status==='SALE'):null};
 return {version:FEEDBACK_VERSION,features:Object.fromEntries(Object.entries(features).filter(([,v])=>v!==null).map(([k,v])=>[k,round(v)]))};
}
export function stateSimilarity(a,b){
 if(a?.version!==FEEDBACK_VERSION||b?.version!==FEEDBACK_VERSION)return null;
 const names=['orders_level','orders_change','ad_spend','ad_purchase_present','sale_active'];
 const keys=names.filter(k=>typeof a.features?.[k]==='number'&&typeof b.features?.[k]==='number'&&[a.features[k],b.features[k]].every(v=>Number.isFinite(v)&&v>=0&&v<=1));
 if(keys.length<FEEDBACK_POLICY.min_dimensions)return null;
 // Mask absent fields; missing values are never coerced into observed zeroes.
 return round(clamp(1-Math.sqrt(keys.reduce((s,k)=>s+(a.features[k]-b.features[k])**2,0)/keys.length)));
}
export function reviewedFeedbackCase({applied,review,before,after,previous,recent,snapshot_id}){
 if(applied?.type!=='applied'||review?.type!=='reviewed'||review.parent_id!==applied.id||review.origin!=='seller_confirmed'||
    !applied.action_id||applied.action?.task_kind==='data_check'||applied.action?.task_kind==='blocked'||
    applied.store_id!==review.store_id||applied.product_id!==review.product_id||applied.action_id!==review.action_id)return null;
 if(![before?.start,before?.end,after?.start,after?.end,applied.applied_on].every(date))return null;
 const length=w=>Date.parse(w.end)-Date.parse(w.start);
 if(length(before)<0||length(before)!==length(after)||before.end>=applied.applied_on||after.start<=applied.applied_on||
    !Number.isFinite(stamp(review.created_at))||stamp(review.created_at)<Date.parse(after.end+'T00:00:00+09:00'))return null;
 previous=number(previous);recent=number(recent);if(previous===null||recent===null||!snapshot_id)return null;
 const state=applied.source?.feedback_state||stateVector({metrics:applied.source?.metrics,ad_period:applied.source?.ad_period});
 if(stateSimilarity(state,state)===null)return null;
 return {version:FEEDBACK_VERSION,case_id:review.id,execution_id:applied.id,store_id:applied.store_id,product_id:applied.product_id,
  action_id:applied.action_id,action_vector:{['action.'+applied.action_id]:1},state,review_status:'reviewed',reviewed_at:review.created_at,
  applied_on:applied.applied_on,before,after,metric:'paid_quantity',previous,recent,concurrent_changes_status:'not_recorded',
  outcome_type:'observational',evidence:{snapshot_id,review_event_id:review.id,applied_event_id:applied.id,source:'complete_order_daily'}};
}
function checkedCase(c,storeId,asOf,dataEnd){
 if(c?.version!==FEEDBACK_VERSION||c.review_status!=='reviewed'||c.store_id!==storeId||!c.execution_id||!c.case_id||
    c.metric!=='paid_quantity'||c.outcome_type!=='observational'||c.evidence?.source!=='complete_order_daily'||
    !c.evidence.snapshot_id||c.evidence.review_event_id!==c.case_id||c.evidence.applied_event_id!==c.execution_id||
    !Number.isFinite(stamp(c.reviewed_at))||stamp(c.reviewed_at)>asOf||number(c.previous)===null||number(c.recent)===null||
    ![c.applied_on,c.before?.start,c.before?.end,c.after?.start,c.after?.end].every(date))return false;
 const span=w=>Date.parse(w.end)-Date.parse(w.start);
 return span(c.before)>=0&&span(c.before)===span(c.after)&&c.before.end<c.applied_on&&c.after.start>c.applied_on&&
  Date.parse(c.after.end+'T00:00:00+09:00')<=stamp(c.reviewed_at)&&Date.parse(c.after.end+'T00:00:00+09:00')<=asOf&&
  (!dataEnd||date(dataEnd)&&c.after.end<=dataEnd)&&c.action_vector?.['action.'+c.action_id]===1;
}
export function feedbackMemory(product,cases,{storeId,asOf}={}){
 const cutoff=stamp(asOf),state=stateVector(product),adjustments={},summaries=[];
 if(!storeId||!Number.isFinite(cutoff))return {version:FEEDBACK_VERSION,status:'no_reviewed_cases',state,adjustments,past_cases:[]};
 const seen=new Set(),valid=[];
 for(const c of [...cases].sort((a,b)=>String(a?.case_id).localeCompare(String(b?.case_id)))){
  if(!checkedCase(c,storeId,cutoff,product.source?.data_end)||seen.has(c.execution_id))continue;
  seen.add(c.execution_id);valid.push(c);
 }
 for(const a of product.comparison_candidates||[]){
  if(a.task_kind==='data_check'||a.task_kind==='blocked'||a.readiness?.status==='blocked'||a.readiness?.status==='needs_data')continue;
  const matches=valid.filter(c=>c.action_id===a.id).map(c=>({c,similarity:stateSimilarity(state,c.state)}))
   .filter(x=>x.similarity!==null&&x.similarity>=FEEDBACK_POLICY.min_similarity)
   .sort((a,b)=>b.similarity-a.similarity||stamp(b.c.reviewed_at)-stamp(a.c.reviewed_at)||a.c.case_id.localeCompare(b.c.case_id))
   .slice(0,FEEDBACK_POLICY.max_cases);
  if(!matches.length)continue;
  let weighted=0,total=0;
  const contributions=matches.map(({c,similarity})=>{
   const age=Math.max(0,(cutoff-Date.parse(c.after.end+'T00:00:00+09:00'))/86400000),recency=2**(-age/FEEDBACK_POLICY.half_life_days);
   // Concurrent conditions were not fully recorded: halve the observational hint.
   const reliability=c.concurrent_changes_status==='checked_none'?1:.5;
   const weight=similarity*recency*reliability,reward=(Number(c.recent)-Number(c.previous))/(Number(c.recent)+Number(c.previous)+1);
   weighted+=weight*reward;total+=weight;
   const summary={case_id:c.case_id,execution_id:c.execution_id,product_id:c.product_id,action_id:c.action_id,similarity,
    metric:c.metric,previous:Number(c.previous),recent:Number(c.recent),before:c.before,after:c.after,
    outcome_type:c.outcome_type,evidence:c.evidence,concurrent_changes_status:c.concurrent_changes_status};
   summaries.push(summary);return {case_id:c.case_id,similarity,weight:round(weight),observational_signal:round(reward)};
  });
  const delta=round(clamp(FEEDBACK_POLICY.max_adjustment*weighted/(FEEDBACK_POLICY.prior_weight+total),-FEEDBACK_POLICY.max_adjustment,FEEDBACK_POLICY.max_adjustment));
  adjustments[a.id]={delta,case_count:matches.length,contributions};
 }
 return {version:FEEDBACK_VERSION,status:Object.keys(adjustments).length?'applied':'no_reviewed_cases',state,policy:FEEDBACK_POLICY,adjustments,
  past_cases:[...new Map(summaries.map(c=>[c.case_id,c])).values()],interpretation:'관측 사례 기반의 제한된 순위 보정. 인과 효과·학습된 성공 확률이 아님.'};
}
export function withFeedbackMemory(product,cases,options){
 const memory=feedbackMemory(product,cases,options);if(memory.status!=='applied')return product;
 const scored=a=>({...a,feedback_adjustment:memory.adjustments[a.id]||{delta:0,case_count:0,contributions:[]}});
 return {...product,actions:product.actions.map(scored).sort((a,b)=>a.priority-b.priority||b.feedback_adjustment.delta-a.feedback_adjustment.delta||a.id.localeCompare(b.id)),
  comparison_candidates:product.comparison_candidates.map(scored),comparison_context:{...product.comparison_context,past_cases:memory.past_cases,feedback_memory:memory}};
}
export function feedbackScoreResult(result){
 const adjustments=result.feedback_adjustments;if(!adjustments||!Object.keys(adjustments).length)return result;
 const delta=id=>{const d=adjustments[id]?.delta;return typeof d==='number'&&Number.isFinite(d)?clamp(d,-FEEDBACK_POLICY.max_adjustment,FEEDBACK_POLICY.max_adjustment):0;};
 const ids=Object.keys(result.scores),ranking_scores=Object.fromEntries(ids.map(id=>[id,round(clamp(result.scores[id]+delta(id),0,3))]));
 return {...result,ranking_scores,action_ids:ids.sort((a,b)=>ranking_scores[b]-ranking_scores[a]||a.localeCompare(b)).slice(0,4),ranking_method:FEEDBACK_VERSION};
}
