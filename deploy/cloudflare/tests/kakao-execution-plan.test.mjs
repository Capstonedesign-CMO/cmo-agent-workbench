import test from 'node:test';import assert from 'node:assert/strict';
import {buildExecutionPlan,validateExecutionPlan,dailyStoreSummary} from '../kakao-execution-plan.mjs';
import {kakaoTurn,validateKakaoResponse} from '../kakao-pilot.mjs';
import {ownerPilotResults} from '../chat-pilot.mjs';
const ad={id:'AD02',name:'일예산 감액',task_kind:'data_check',readiness:{status:'needs_check',required_fact_ids:['ad_budget_state','ad_age']},steps:['하루예산 확인'],conditions:[],evidence_refs:['ads:PRODUCT:2026-11-22']};
function view(){return {store:{id:'imwood'},snapshot:{id:'S1',end:'2026-11-22'},seller_flow:'store-brief.v1',execution_flow:true,recommendation_request_id:'REQUEST1',compared_products:52,
 store_summary:{orders_28d:{previous:117,recent:170,covered_products:52},biggest_gain:{name:'평화 십자가',previous:11,recent:43},order_change:{biggest_declines:[{name:'C형 십자가',previous:21,recent:14}]}},
 top3:[{product_id:'PRODUCT',name:'아임우드 원목 상품',primary:{reason:'광고비 발생',evidence_refs:['ads:PRODUCT:2026-11-22']},metrics:{paid_quantity:{previous:'4',recent:'1'}},
 ad_period:{recent:{cost:16980,clicks:32,purchase_conversions:0}},comparison_context:{facts:{ad_budget_state:{status:'not_collected'},ad_age:{status:'not_collected'}}},actions:[ad],comparison_candidates:[ad],selector:{method:'jev_score',model:'jev-1.13',model_called:true,action_ids:['AD02'],candidate_ids:['AD02','OB02'],scores:{AD02:2.48},cache_key:'K1'}}]};}
test('execution compiles Jev-selected AD02 into a scoped check without inventing a budget or permitting a cut',()=>{
 const v=view(),p=v.top3[0],x=buildExecutionPlan(p,ad,v);
 assert.equal(x.action_id,'AD02');assert.equal(x.task_kind,'data_check');assert.equal(x.mode,'check');assert.equal(x.selection.cache_key,'K1');
 assert.match(x.reason,/16,980원/);assert.match(x.reason,/32회/);assert.match(x.steps[0],/PRODUCT/);assert.match(x.steps[2],/예산을 유지/);
 assert.match(x.limit,/감액 금액은 정하지/);assert.equal(x.requires_seller_record,false);assert.equal(x.store_write,false);assert.deepEqual(x.missing_fact_ids,['ad_budget_state','ad_age']);
 for(const change of [{action_id:'AD05'},{product_id:'OTHER'},{snapshot_id:'old'},{mode:'change'},{store_write:true}])assert.throws(()=>validateExecutionPlan({...x,...change},p,ad,v));
});
test('unselected, weak, missing or failed model choices cannot become a claimed Jev task',()=>{
 for(const selector of [null,{method:'unavailable'}, {...view().top3[0].selector,snapshot_id:'old'},{...view().top3[0].selector,action_ids:['OB02']},{...view().top3[0].selector,scores:{AD02:1.9}}]){
  const v=view();v.top3[0].selector=selector;assert.equal(buildExecutionPlan(v.top3[0],ad,v),null);
 }
 const v=view();assert.equal(buildExecutionPlan(v.top3[0],{...ad,readiness:{status:'blocked'}},v),null);
});
test('yesterday is claimed only for data ending yesterday; changes retain count and period context',()=>{
 const v=view();const s=dailyStoreSummary(v,'2026-11-23');assert.equal(s.title,'어제까지의 가게 변화');assert.match(s.description,/이전 117개 → 최근 170개\n\[53개 증가\]/);assert.match(s.description,/11개 → 43개/);assert.match(s.description,/21개 → 14개/);
 const stale=dailyStoreSummary(v,'2026-11-27');assert.doesNotMatch(stale.title,/어제/);assert.match(stale.description,/최신 수집 전 자료/);
});
test('today returns actual task immediately, freezes selection and plan, and saves no application',async()=>{
 const v=view(),now=new Date('2026-11-23T03:00:00Z'),payload={userRequest:{utterance:'가게 현황·추천 작업'}};
 const turn=await kakaoTurn({payload,session:{},overview:v,events:[],ownerPilot:true,now});validateKakaoResponse(turn.response);
 assert.equal(turn.response.template.outputs.length,3);assert.match(turn.response.template.outputs[0].textCard.title,/어제까지/);
 assert.match(JSON.stringify(turn.response),/오늘 할 일/);assert.match(JSON.stringify(turn.response),/16,980원/);assert.match(JSON.stringify(turn.response),/PRODUCT/);
 const buttons=turn.response.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]);assert.equal(buttons.some(b=>['owner_checked','owner_applied'].includes(b.extra?.cm_cmd)),false);
 assert.equal(turn.event.type,'offered');assert.equal(turn.event.action_id,'AD02');assert.equal(turn.event.recommendation_request_id,'REQUEST1');
 assert.equal(turn.event.action.execution.selection.cache_key,'K1');assert.equal(turn.event.action.execution.baseline.advertising.recent.cost,16980);
 assert.equal(ownerPilotResults([turn.event],v).applied,0);assert.equal(turn.event.applied_on,null);
 const button=buttons.find(b=>b.extra?.cm_cmd==='owner_steps');assert.ok(button);
 const detail=await kakaoTurn({payload:{userRequest:{utterance:button.messageText},action:{clientExtra:button.extra}},session:turn.session,overview:v,events:[turn.event],ownerPilot:true,now});
 assert.match(JSON.stringify(detail.response),/감액 금액은 정하지/);assert.equal(detail.event,null);
});
test('no usable selector gives summary without manufacturing a daily task or logging an offer',async()=>{
 const v=view();v.top3[0].actions=[];v.selection_unavailable=1;
 const t=await kakaoTurn({payload:{userRequest:{utterance:'가게 현황·추천 작업'}},session:{},overview:v,events:[],ownerPilot:true,now:new Date('2026-11-23T03:00:00Z')});
 assert.equal(t.event,null);assert.match(JSON.stringify(t.response),/아직 확인하지 못/);assert.doesNotMatch(JSON.stringify(t.response),/16,980원/);
});
test('a single eligible candidate is labelled code selection, never Jev inference',()=>{
 const v=view();v.top3[0].selector={method:'single_candidate',model_called:false,action_ids:['AD02'],candidate_ids:['AD02']};
 assert.equal(buildExecutionPlan(v.top3[0],ad,v).selection.model_called,false);
});
test('mobile summary bridges the selected product; AD02 branches do not invent a three-day cutoff or authorize stopping',async()=>{
 const v=view();v.top3[0].product_id='4800075442';v.top3[0].name='차량용 십자가 / 아임우드 심상무 O';
 const x=buildExecutionPlan(v.top3[0],ad,v),s=dailyStoreSummary(v,'2026-11-23',x);
 assert.match(s.description,/C형 십자가/);assert.match(s.description,/\[오늘 먼저 볼 상품\]\n심상무 O\n광고비/);
 assert.match(x.mobile_text,/상품번호\n4800075442\n/);assert.match(x.mobile_text,/다른 상품도 있음 → 그룹 전체 감액 보류/);assert.match(x.mobile_text,/이 상품만 있음 → 다음 항목 확인/);
 assert.match(x.mobile_text,/집계 기간 경과 후에도 구매 0/);assert.doesNotMatch(x.mobile_text,/3일|끄셔도|즉시 중지/);assert.ok(x.mobile_text.length<=340);
 assert.match(x.reason,/광고 구매 \[0건\]/);assert.doesNotMatch(x.reason,/주문.{0,3}0건/);assert.equal(v.top3[0].metrics.paid_quantity.recent,'1');
 const now=new Date('2026-11-23T03:00:00Z');
 const t=await kakaoTurn({payload:{userRequest:{utterance:'가게 현황·추천 작업'}},session:{},overview:v,events:[],ownerPilot:true,now});
 const number=t.response.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]).find(b=>b.extra?.cm_cmd==='owner_product_number');assert.ok(number);
 const n=await kakaoTurn({payload:{userRequest:{utterance:number.messageText},action:{clientExtra:number.extra}},session:t.session,overview:v,events:[t.event],ownerPilot:true,now});
 assert.deepEqual(n.response.template.outputs,[{simpleText:{text:'4800075442'}}]);assert.equal(n.event,null);assert.equal(ownerPilotResults([t.event],v).applied,0);
});
