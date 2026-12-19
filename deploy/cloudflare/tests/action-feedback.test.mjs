import test from 'node:test';import assert from 'node:assert/strict';
import {stateVector,stateSimilarity,reviewedFeedbackCase,feedbackMemory,withFeedbackMemory,feedbackScoreResult,FEEDBACK_VERSION} from '../action-feedback.mjs';
import {prepareChatEvent} from '../chat-pilot.mjs';
import {comparisonInput,modelRequest,scoreProduct,fingerprint} from '../mvp-v2-compare.mjs';
import {withJevActions} from '../kakao-decision.mjs';
// Contract fixtures only: these are not seller records or measured feature effects.
const action=(id,priority=2)=>({id,priority,name:id,task_kind:'action_review',readiness:{status:'review_ready'},conditions:[],case_ids:[],steps:[],follow_up:{description:'관측'}});
const product=()=>({product_id:'SYNTHETIC',name:'합성 테스트',sale_status:'SALE',source:{snapshot_id:'S2',data_end:'2026-12-09'},metrics:{paid_quantity:{previous:4,recent:5}},ad_period:{recent:{cost:10000,purchase_conversions:1}},actions:[action('CT04'),action('CT05')],comparison_candidates:[action('CT04'),action('CT05')],comparison_context:{},cases:[],weekly:[]});
const options={storeId:'test',asOf:'2026-12-10'};
function example(previous=1,recent=4){
 const applied={id:'applied_123',type:'applied',store_id:'test',product_id:'PAST',action_id:'CT05',action:action('CT05'),applied_on:'2026-12-01',source:{feedback_state:stateVector(product())}};
 const review={id:'review_123',type:'reviewed',parent_id:applied.id,store_id:'test',product_id:'PAST',action_id:'CT05',origin:'seller_confirmed',created_at:'2026-12-09T03:00:00Z'};
 return reviewedFeedbackCase({applied,review,before:{start:'2026-11-24',end:'2026-11-30'},after:{start:'2026-12-02',end:'2026-12-08'},previous,recent,snapshot_id:'S2'});
}
test('missing observations are masked; observed zero remains a real feature',()=>{
 const missing=stateVector({}),zero=stateVector({metrics:{paid_quantity:{previous:0,recent:0}},ad_period:{recent:{cost:0,purchase_conversions:0}}});
 assert.deepEqual(missing.features,{});assert.equal(zero.features.ad_spend,0);assert.equal(zero.features.orders_level,0);assert.equal(stateSimilarity(zero,zero),1);assert.equal(stateSimilarity(missing,zero),null);
});
test('signed hints shrink small samples and stay finite at a zero baseline',()=>{
 for(const [before,after,sign] of [[0,3,1],[3,0,-1],[3,3,0]]){const m=feedbackMemory(product(),[example(before,after)],options),d=m.adjustments.CT05.delta;assert.equal(Math.sign(d),sign);assert.ok(Number.isFinite(d)&&Math.abs(d)<.25);assert.equal(m.past_cases[0].outcome_type,'observational');}
});
test('unreviewed, cross-store, future, incomplete and unbound cases cannot affect ranking',()=>{
 for(const mutate of [c=>c.review_status='pending',c=>c.store_id='other',c=>c.reviewed_at='2026-12-11',c=>c.after.end='2026-12-09',c=>c.previous=null,c=>c.evidence.applied_event_id='other',c=>c.action_vector={},c=>c.before.start='2026-02-30']){
  const c=example();mutate(c);assert.equal(feedbackMemory(product(),[c],options).status,'no_reviewed_cases');
 }
 const c=example();assert.equal(feedbackMemory({...product(),source:{data_end:'2026-12-07'}},[c],options).status,'no_reviewed_cases');
});
test('one execution cannot be counted repeatedly and no review case is synthesized',()=>{
 const c=example(),once=feedbackMemory(product(),[c],options),twice=feedbackMemory(product(),[c,{...c}],options);assert.deepEqual(once,twice);assert.equal(withFeedbackMemory(product(),[],options).comparison_context.feedback_memory,undefined);
});
test('feedback only reorders the existing same-priority pool; unavailable actions remain unavailable',()=>{
 const p=product(),c=example();assert.deepEqual(withFeedbackMemory(p,[c],options).actions.map(a=>a.id),['CT05','CT04']);
 p.actions[0].priority=1;assert.deepEqual(withFeedbackMemory(p,[c],options).actions.map(a=>a.id),['CT04','CT05']);
 for(const change of [a=>a.task_kind='data_check',a=>a.readiness.status='blocked',a=>a.readiness.status='needs_data']){const q=product();change(q.comparison_candidates[1]);assert.equal(feedbackMemory(q,[c],options).adjustments.CT05,undefined);}
 const q=product();q.comparison_candidates=q.comparison_candidates.slice(0,1);assert.equal(feedbackMemory(q,[c],options).status,'no_reviewed_cases');
});
test('provider scores and the original Jev qualification threshold are preserved',()=>{
 const scores={CT04:2.01,CT05:1.99},result=feedbackScoreResult({status:'completed',model:'jev-1.13',model_called:true,product_id:'SYNTHETIC',snapshot_id:'S2',scores,feedback_adjustments:{CT05:{delta:.2}}});
 assert.deepEqual(result.scores,scores);assert.equal(result.ranking_scores.CT05,2.19);assert.equal(result.action_ids[0],'CT05');
 assert.deepEqual(withJevActions({snapshot:{id:'S2'},top3:[product()]},result).top3[0].actions.map(a=>a.id),['CT04']);
 const bounded=feedbackScoreResult({scores:{A:2,B:2},feedback_adjustments:{A:{delta:Infinity},B:{delta:999}}});assert.equal(bounded.ranking_scores.A,2);assert.equal(bounded.ranking_scores.B,2.25);
});
test('review creation requires a bound execution and equal complete observation windows',()=>{
 assert.ok(example());const c=example();assert.ok(c.evidence.snapshot_id);assert.equal(c.version,FEEDBACK_VERSION);
 // No inferred application, invented completion, or missing order count.
 const applied={type:'applied',id:'a',store_id:'s',product_id:'p',action_id:'CT05',applied_on:'2026-12-01'},review={type:'reviewed',id:'r',parent_id:'a',store_id:'s',product_id:'p',action_id:'CT05',origin:'seller_confirmed',created_at:'2026-12-10'};
 assert.equal(reviewedFeedbackCase({applied,review,previous:null,recent:3,snapshot_id:'s',before:c.before,after:c.after}),null);
});
test('execution → complete observations → reviewed Context → provider ranking runs end to end without live model calls',async()=>{
 const p=product(),base={store:{id:'test'},snapshot:{id:'S1',end:'2026-12-01'},periods:{},top3:[p]};
 const input={request_id:'execution_test',type:'applied',snapshot_id:'S1',product_id:p.product_id,action_id:'CT05',note:'합성 테스트 적용',applied_on:'2026-12-01',followup_on:'2026-12-09'};
 const applied=await prepareChatEvent(input,base,[],new Date('2026-12-01T03:00:00Z'));
 const days=Array.from({length:15},(_,i)=>({date:new Date(Date.UTC(2026,10,24+i)).toISOString().slice(0,10),status:'complete',initial_quantity:i>7?'1':'0'}));
 const next={...base,snapshot:{id:'S2',end:'2026-12-09'},pilot_observations:{[p.product_id]:{orders:days}}};
 const review=await prepareChatEvent({...input,request_id:'reviewed_test',type:'reviewed',snapshot_id:'S2',parent_id:applied.id,note:'합성 테스트 결과 검토'},next,[applied],new Date('2026-12-10T03:00:00Z'));
 assert.ok(review.feedback_case);assert.equal(review.feedback_case.previous,0);assert.equal(review.feedback_case.recent,7);
 const enriched=withFeedbackMemory(p,[review.feedback_case],options),context=comparisonInput(enriched);
 assert.equal(context.past_cases.length,1);assert.deepEqual(JSON.parse(JSON.stringify(modelRequest('jev',context).state)),JSON.parse(modelRequest('gpt',context).input[1].content));
 assert.notEqual(await fingerprint(p,'jev'),await fingerprint(enriched,'jev'));
 let calls=0;const result=await scoreProduct(enriched,'jev',{OPENCODE_API_KEY:'test',MODEL_FETCH:async()=>{calls++;return Response.json({model:'jev-1.13',answers:{CT04:{type:'score',score:2,probabilities:{'0':0,'1':0,'2':1,'3':0}},CT05:{type:'score',score:2,probabilities:{'0':0,'1':0,'2':1,'3':0}}}});}});
 assert.equal(calls,1);assert.deepEqual(result.scores,{CT04:2,CT05:2});assert.equal(result.action_ids[0],'CT05');assert.equal(result.ranking_method,FEEDBACK_VERSION);
 const missing={...next,pilot_observations:{[p.product_id]:{orders:days.slice(1)}}};
 const noCase=await prepareChatEvent({...input,request_id:'review_missing',type:'reviewed',snapshot_id:'S2',parent_id:applied.id,note:'누락 자료 테스트'},missing,[applied],new Date('2026-12-10T03:00:00Z'));assert.equal(noCase.feedback_case,undefined);
});
