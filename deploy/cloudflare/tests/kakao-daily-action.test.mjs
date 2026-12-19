import test from 'node:test';import assert from 'node:assert/strict';
import {dailyTitleEdit,chooseDailyAction,assessDailyActions,dailyActionScope,DAILY_ACTION_POLICY} from '../kakao-daily-action.mjs';
import {kakaoTurn,validateKakaoResponse,kakaoCommand} from '../kakao-pilot.mjs';
import {ownerPilotResults} from '../chat-pilot.mjs';
const now=new Date('2026-11-22T03:00:00Z');
const snapshot={id:'S1',end:'2026-11-21',collected_at:'2026-11-22T00:00:00Z'};
const name='원목 묵주 보관함 성당 선물 보관함 / 아임우드';
const fact=(id,value)=>({id,status:'observed',value,source:'test:'+id});
const adStatus=fact('ad_status',{items:[{product_id:'P1',ad_id:'ad-123',name:'보관함 광고',scope:'single_product',status:'ACTIVE',source_ref:'ad-status:ad-123',observed_at:'2026-11-22T02:00:00Z'}]});
const adRecent={...fact('ad_recent',{cost:18000}),period:{days:14}};
const action={id:'AD15',name:'판매 중지 상품 광고 중지',task_kind:'action_review',case_ids:['C06'],evidence_refs:['product:P1','advertising:P1'],readiness:{status:'review_ready',missing_fact_ids:[],blocked_reasons:[]},required_facts:[fact('sale_status','SUSPENSION'),adStatus,fact('inventory','unavailable')],steps:[],conditions:[]};
const product={product_id:'P1',name,sale_status:'SUSPENSION',image_url:'https://shop-phinf.pstatic.net/a.jpg',priority:0,cases:[{id:'C06'},{id:'I01'}],primary:{reason:'판매 중지'},comparison_context:{product:{name},source:{snapshot_id:'S1'},facts:{sale_status:fact('sale_status','SUSPENSION'),ad_status:adStatus,ad_recent:adRecent},ad_link:{items:[{product_id:'P1',verification:'verified',valid_from:'2026-10-01'}]},seller_conditions:{available_actions:['ad_pause']}},seo_review:{repeated:['보관함']},comparison_candidates:[action]};
const overview={store:{id:'imwood-test'},snapshot,top3:[],daily_candidates:[product]};
const buttons=r=>r.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]);
test('title duplication is optional cleanup and never wins todays material recommendation',()=>{
 assert.equal(dailyTitleEdit(name).after,'원목 묵주 보관함 성당 선물 / 아임우드');
 const v=structuredClone(overview),p=v.daily_candidates[0];p.sale_status='SALE';p.cases=[{id:'G02'}];p.comparison_candidates=[{...action,id:'CT02'}];
 const result=assessDailyActions(v,[],now);assert.equal(result.selected,null);assert.equal(result.maintenance.length,1);
});
test('material recommendation requires a concrete verified target, important spend and observed problem',()=>{
 const p=chooseDailyAction(overview,[],now);assert.equal(p.product_id,'P1');assert.equal(p.daily_action_id,'AD15');
 const plan=p.actions[0].daily_plan;assert.match(plan.after,/ad-123.*중지/);assert.equal(plan.policy,DAILY_ACTION_POLICY);
 assert.match(plan.what,/같은 그룹의 다른 상품 광고는 유지/);assert.match(plan.why,/18,000원/);
 assert.equal(plan.assessment.effect_status,'hypothesis_to_check');assert.equal(p.selector.model_called,false);
 assert.equal(kakaoCommand({userRequest:{utterance:'오늘 해볼 한 가지'}},true),'today');assert.equal(kakaoCommand({action:{clientExtra:{cm_cmd:'daily_action'}}},true),'today');assert.equal(overview.top3.length,0);
});
test('aggregate spend, readiness, old status or permission alone cannot authorize a recommendation',()=>{
 for(const mutate of [
  p=>p.cases=[],p=>p.sale_status='SALE',p=>p.cases.push({id:'I03'}),
  p=>p.comparison_candidates[0].required_facts[0].status='not_collected',p=>p.comparison_candidates[0].readiness.status='needs_data',
  p=>p.comparison_context.source.snapshot_id='OLD',p=>p.comparison_context.product.name='다른 이름',
  p=>p.comparison_context.facts.ad_recent.value.cost=500,p=>p.comparison_context.facts.ad_recent.period.days=7,
  p=>p.comparison_context.facts.ad_status.status='not_collected',p=>p.comparison_context.facts.ad_status.value.items[0].status='PAUSED',
  p=>p.comparison_context.facts.ad_status.value.items[0].observed_at='2026-11-01T00:00:00Z',
  p=>p.comparison_context.facts.ad_status.value.items[0].scope='shared_group',p=>p.comparison_context.facts.ad_status.value.items[0].product_id='OTHER',
  p=>p.comparison_context.facts.ad_status.value.items.push({...p.comparison_context.facts.ad_status.value.items[0],ad_id:'other'}),
  p=>p.comparison_context.ad_link.items[0].verification='unverified',p=>delete p.comparison_context.seller_conditions.available_actions,
  p=>p.comparison_context.seller_conditions.available_actions=[],
 ]){const v=structuredClone(overview);mutate(v.daily_candidates[0]);assert.equal(chooseDailyAction(v,[],now),null);}
 for(const collected_at of ['bad','2026-11-01T00:00:00Z','2026-12-01T00:00:00Z'])assert.equal(chooseDailyAction({...overview,snapshot:{...snapshot,collected_at}},[],now),null);
});
test('completed or skipped work does not return as a new daily task',()=>{
 for(const type of ['applied','rejected'])assert.equal(chooseDailyAction(overview,[{product_id:'P1',action_id:'AD15',type,snapshot_id:'S1'}],now),null);
 assert.ok(chooseDailyAction(overview,[{product_id:'P1',action_id:'AD15',type:'offered'}],now));
});
test('eligible material task retains application lineage and observes separate before/after periods',async()=>{
 const p=chooseDailyAction(overview,[],now);let current=dailyActionScope(overview,p,'daily_test'),session={},events=[];
 const say=async(utterance,extra={})=>{const t=await kakaoTurn({payload:{userRequest:{utterance},action:{clientExtra:extra}},session,overview:current,events,ownerPilot:true,now});session=t.session;if(t.event)events.push(t.event);validateKakaoResponse(t.response);return t.response;};
 const extra={cm_cmd:'owner_action',product_id:'P1',action_id:'AD15',snapshot_id:'S1',recommendation_request_id:'daily_test'};
 const r=await say('작업',extra);assert.match(JSON.stringify(r),/ad-123/);assert.match(JSON.stringify(r),/https:\/\/searchad.naver.com/);
 assert.equal(buttons(r).some(b=>b.label==='적용했어요'),false);assert.equal(events.length,1);assert.equal(events[0].recommendation_request_id,'daily_test');
 await say('작업',extra);assert.equal(events.length,1);
 await say('적용했어요',{cm_cmd:'owner_applied',offer_id:events[0].id});assert.equal(events.length,1);
 await say('ad-123 소재만 중지');await say('오늘 적용',{cm_cmd:'owner_date',offer_id:events[0].id,date:'2026-11-22'});
 assert.equal(events[1].type,'applied');assert.equal(events[1].followup_on,'2026-11-29');
 current={...overview,snapshot:{id:'S2',end:'2026-11-29'},top3:[],pilot_observations:{P1:{orders:Array.from({length:15},(_,i)=>({date:new Date(Date.parse('2026-11-15T00:00:00Z')+i*86400000).toISOString().slice(0,10),status:'complete',initial_quantity:1}))}}};
 const outcome=ownerPilotResults(events,current).outcomes[0];assert.deepEqual(outcome.orders,[7,7]);assert.equal(outcome.primary_observed,false);
 assert.match(JSON.stringify(await say('작업 기록·성과 확인')),/주문 수량 7 → 7개/);
});
test('no eligible action has no apply button, no invented benefit and no offered event',async()=>{
 const t=await kakaoTurn({payload:{userRequest:{utterance:'오늘 해볼 한 가지'}},overview:dailyActionScope(overview,null,'daily_empty'),session:{},events:[],ownerPilot:true,now});
 assert.match(JSON.stringify(t.response),/오늘 우선 점검할 상품이 없어요/);assert.equal(t.event,null);assert.equal(buttons(t.response).some(b=>b.label==='적용했어요'),false);
});
test('old cleanup recommendation is withdrawn, but an actual past change can be recorded explicitly',async()=>{
 let session={},events=[{id:'offer_legacy_123',pilot:'imwood-owner-v1',store_id:overview.store.id,type:'offered',product_id:'P1',product_name:name,action_id:'CT02',snapshot_id:'S1',created_at:now.toISOString(),can_apply:true,can_record:true,source:{snapshot},action:{id:'CT02',daily:true,plan:{version:'daily-action.1',record:'바꾼 내용을 남겨주세요.'}}}];
 const say=async(utterance,extra={})=>{const t=await kakaoTurn({payload:{userRequest:{utterance},action:{clientExtra:extra}},session,overview,events,ownerPilot:true,now});session=t.session;if(t.event)events.push(t.event);return t.response;};
 const r=await say('적용했어요',{cm_cmd:'owner_applied',offer_id:events[0].id});assert.match(JSON.stringify(r),/현재는 이 변경을 권하지 않아요/);assert.equal(events.length,1);
 const b=buttons(r).find(b=>b.label==='변경한 내용 기록');await say(b.messageText,b.extra);await say('이미 변경한 제목 기록');await say('오늘 적용',{cm_cmd:'owner_date',offer_id:events[0].id,date:'2026-11-22'});
 assert.equal(events[1].recommendation_status,'withdrawn_low_priority');
});
