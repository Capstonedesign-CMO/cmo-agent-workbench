import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import fs from 'node:fs';
import {selectKakaoActions,withJevActions,requestJevOverview} from '../kakao-decision.mjs';
import {kakaoTurn,validateKakaoResponse} from '../kakao-pilot.mjs';
import {ownerMeasurement,ownerPilotResults,pilotDayOffset} from '../chat-pilot.mjs';
const action=(id,kind='action_review')=>({id,name:id,what:'지표 확인 후 변경',task_kind:kind,case_ids:['E01'],conditions:[],steps:['광고주센터에서 해당 상품 설정 확인'],readiness:{status:'ready'}});
const p={product_id:'P1',name:'원목 상품',catalog_version:'0.5',action_catalog_version:'0.5',source:{snapshot_id:'S1'},primary:{name:'광고 점검',reason:'광고비 발생'},cases:[{id:'E01',name:'광고비 발생',reason:'광고비 12,000원·구매 0'}],metrics:{},actions:[action('AD02')],comparison_candidates:[action('AD02'),action('AD11'),action('CT01'),action('OB02')]};
const overview={store:{id:'test'},snapshot:{id:'S1',end:'2026-11-20'},top3:[p]};
const result={status:'completed',model_called:true,model:'jev-1.13.0',snapshot_id:'S1',product_id:'P1',cache_key:'proof',action_ids:['AD11','AD02','CT01','OB02'],scores:{AD11:2.9,AD02:2.7,CT01:1.2,OB02:.8}};
function database(){const c=new DatabaseSync(':memory:');c.exec(fs.readFileSync(new URL('../mvp-v2-compare.sql',import.meta.url),'utf8'));return {prepare(sql){let args=[];return {bind(...a){args=a;return this;},async first(){return c.prepare(sql).get(...args)||null;},async run(){return {meta:{changes:c.prepare(sql).run(...args).changes}};}};},close(){c.close();}};}
function answer(score){return {type:'score',score,probabilities:{0:0,1:0,2:3-score,3:score-2}};}
test('Jev selection is cached and concurrent Kakao turns share one paid request',async()=>{
 const db=database();let calls=0;const tasks=[];
 const env={DB:db,OPENCODE_API_KEY:'fake',MODEL_FETCH:async()=>{calls++;return Response.json({model:'jev-1.13.0',answers:Object.fromEntries(p.comparison_candidates.map(a=>[a.id,answer(a.id==='AD11'?2.9:2.2)]))});}};
 const ctx={waitUntil(t){tasks.push(t);}};
 const [a,b]=await Promise.all([selectKakaoActions(overview,{product_id:'P1',snapshot_id:'S1'},env,ctx),selectKakaoActions(overview,{product_id:'P1',snapshot_id:'S1'},env,ctx)]);
 assert.equal(a.status,'completed');assert.equal(b.status,'completed');assert.equal(calls,1);
 assert.equal(a.action_ids[0],'AD11');await Promise.all(tasks);
 assert.equal((await selectKakaoActions(overview,{product_id:'P1',snapshot_id:'old'},env,ctx)).status,'stale');assert.equal(calls,1);db.close();
});
test('unknown, blocked, duplicate IDs and stale snapshots fail closed; weak scores never fill extra slots',async()=>{
 const selected=withJevActions(overview,result);assert.deepEqual(selected.top3[0].actions.map(a=>a.id),['AD11','AD02']);
 for(const changes of [{snapshot_id:'old'},{action_ids:['OTHER']},{action_ids:['AD11','AD11']},{scores:{...result.scores,AD02:NaN}},{model:'gpt'}])assert.throws(()=>withJevActions(overview,{...result,...changes}));
 assert.throws(()=>withJevActions({...overview,top3:[{...p,comparison_candidates:p.comparison_candidates.map(a=>a.id==='AD11'?{...a,readiness:{status:'blocked'}}:a)}]},result));
 await assert.rejects(requestJevOverview(overview,'P1',null),/JEV_NOT_CONNECTED/);
});
test('Kakao shows only Jev-selected tasks and freezes selection, change and follow-up through application',async()=>{
 const current=withJevActions(overview,result),now=new Date('2026-11-21T03:00:00Z');let session={},events=[];
 const say=async(utterance,extra={})=>{const turn=await kakaoTurn({payload:{userRequest:{utterance},action:{clientExtra:extra}},session,overview:current,events,now,ownerPilot:true});session=turn.session;if(turn.event)events.push(turn.event);validateKakaoResponse(turn.response);return turn.response;};
 const representative=await say('상품',{cm_cmd:'owner_product',product_id:'P1',snapshot_id:'S1'});
 assert.equal(events[0].action_id,'AD11');assert.ok(!representative.template.outputs.some(o=>o.listCard));
 const other=representative.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]).find(b=>b.label==='다른 방법 보기');assert.ok(other);
 const list=await say(other.messageText,other.extra);
 assert.deepEqual(list.template.outputs[1].listCard.items.map(a=>a.extra.action_id),['AD02']);
 const card=await say('작업',{cm_cmd:'owner_action',product_id:'P1',snapshot_id:'S1',action_id:'AD11'});
 assert.match(JSON.stringify(card),/자동으로 보관/);assert.match(JSON.stringify(card),/클릭률/);
 assert.equal(events[0].action.selection.cache_key,'proof');
 await say('적용했어요');await say('대표이미지에서 상품을 더 크게 보이도록 변경');await say('오늘 적용');
 const applied=events.at(-1);assert.equal(applied.type,'applied');assert.equal(applied.action_id,'AD11');assert.equal(applied.applied_on,'2026-11-21');
 assert.equal(applied.action.selection.model,'jev-1.13.0');assert.equal(applied.store_write,false);
 assert.equal(ownerPilotResults(events,current).outcomes[0].status,'waiting');
});
test('unverified candidates remain checks; seller can separately log a change already made',async()=>{
 const check={...overview,top3:[{...p,actions:[action('AD05','data_check')],comparison_candidates:[action('AD05','data_check')]}]};
 let session={},events=[];const say=async(text,extra={})=>{const turn=await kakaoTurn({payload:{userRequest:{utterance:text},action:{clientExtra:extra}},session,overview:check,events,ownerPilot:true});session=turn.session;if(turn.event)events.push(turn.event);return JSON.stringify(turn.response);};
 assert.match(await say('작업',{cm_cmd:'owner_action',product_id:'P1',snapshot_id:'S1',action_id:'AD05'}),/적용 여부를 따로 입력하지/);
 assert.equal(events[0].can_apply,false);assert.equal(events[0].can_record,true);
 await say('확인했어요');await say('검색어별 보고서를 확인함');
 assert.match(await say('적용했어요'),/이미 직접 바꾼/);await say('광고그룹 A의 무관 검색어를 제외');await say('오늘 적용');
 assert.equal(events.at(-1).condition_verification,'seller_reported_unverified');assert.equal(events.at(-1).action.measurement.manual,true);
 assert.match(await say('기록·결과'),/사전 적용 조건은 미확인/);
});
test('action metrics distinguish automatic CTR/ROAS from unavailable keyword and customer data',()=>{
 assert.equal(ownerMeasurement('AD11').ctr,true);assert.equal(ownerMeasurement('AD02').roas,true);
 assert.equal(ownerMeasurement('AD04').cpc,true);assert.equal(ownerMeasurement('CT01').manual,true);
 assert.match(ownerMeasurement('CT01').detail,/자동 수집하지 않아요/);
 assert.match(ownerMeasurement('CT04').detail,/문의/);assert.equal(ownerMeasurement('CH07').manual,true);
});

test('slow selection is automatically delivered once, and newer seller navigation cancels stale delivery',async()=>{
 const {decisionReply}=await import('../kakao-decision.mjs');
 for(const saved of [true,false]){
  let complete,delivered=0,reserved=0,rendered=0;const tasks=[];
  const response=await decisionReply({selection:new Promise(r=>complete=r),ctx:{waitUntil(t){tasks.push(t);}},callback:{},fastMs:1,
   reserve:async()=>{reserved++;return true;},render:async(value,background)=>{assert.equal(background,true);assert.equal(value,'selected');rendered++;return {saved,response:{version:'2.0'}};},
   failed:()=>{throw Error('unexpected');},deliver:async()=>{delivered++;}});
  assert.equal(response.useCallback,true);assert.equal(reserved,1);complete('selected');await Promise.all(tasks);
  assert.equal(rendered,1);assert.equal(delivered,saved?1:0);
 }
});
test('selection error is never disguised as Jev or a successful code fallback',async()=>{
 const {decisionReply}=await import('../kakao-decision.mjs');let rendered=0;
 const response=await decisionReply({selection:Promise.reject(Error('failed')),ctx:{waitUntil(){}},callback:null,render:()=>{rendered++;},failed:()=>({error:'연결 실패'})});
 assert.equal(response.error,'연결 실패');assert.equal(rendered,0);
});
