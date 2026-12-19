import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {DatabaseSync} from 'node:sqlite';
import {recordPilotRequest,markPilotDelivery,pilotAdminSnapshot,attachPilotOutcomes} from '../kakao-activity.mjs';
import {storeBrief,briefTasks,briefTaskCandidates} from '../kakao-store-brief.mjs';
import {kakaoTurn,validateKakaoResponse,kakaoDraftReply} from '../kakao-pilot.mjs';
import {kakaoDrafts,runKakaoDraft} from '../kakao-content.mjs';
function database(){const c=new DatabaseSync(':memory:');for(const f of ['chat-pilot.sql','kakao-pilot.sql'])c.exec(fs.readFileSync(new URL('../'+f,import.meta.url),'utf8'));
 const stmt=(sql,args=[])=>({bind:(...a)=>stmt(sql,a),async all(){return {results:c.prepare(sql).all(...args)};},async first(){return c.prepare(sql).get(...args)||null;},async run(){return {meta:{changes:c.prepare(sql).run(...args).changes}};}});
 return {c,prepare:sql=>stmt(sql),async batch(items){c.exec('BEGIN');try{const r=[];for(const s of items)r.push(await s.run());c.exec('COMMIT');return r;}catch(e){c.exec('ROLLBACK');throw e;}}};}
const action={id:'AD02',name:'일예산 감액',task_kind:'data_check',steps:['집행 기간과 현재 하루예산 확인'],conditions:[],readiness:{status:'ready'}};
const overview={seller_flow:'store-brief.v1',recommendation_request_id:'R1',store:{id:'imwood'},snapshot:{id:'S1',end:'2026-11-20'},compared_products:52,store_summary:{orders_28d:{previous:114,recent:171,covered_products:52}},top3:[{product_id:'P1',name:'원목 십자가',primary:{name:'광고 구매 없음',reason:'최근 14일 광고비 18,244원·광고 구매 0건'},actions:[action],comparison_candidates:[action],selector:{method:'jev_score',model:'jev-1.13',model_called:true},ad_period:{recent:{cost:18244,purchase_conversions:0}}}]};
const env={KAKAO_PILOT_USER_HASH:'SELLER',KAKAO_PILOT_TEST_USER_HASH:'TESTER'};
const record=(id,actor='SELLER',audience='seller',at='2026-11-20T16:00:00Z')=>({id,actor_hash:actor,audience,kind:'decision',store_id:'imwood',created_at:at,body:{snapshot:overview.snapshot,summary:storeBrief(overview),tasks:briefTasks(overview)}});
test('admin separately filters and labels seller, tester1 and tester2 across recommendations, drafts and feedback',async()=>{
 const db=database(),scope={...env,KAKAO_PILOT_TEST_USER_HASH_2:'TESTER2'};
 for(const [i,actor] of ['SELLER','TESTER','TESTER2'].entries()){
  const audience=i?'tester':'seller',id='scope-'+i;
  // Even the same product/action/day must not merge two people's recommendations.
  await recordPilotRequest(db,record(id,actor,audience));await markPilotDelivery(db,id,'returned');
  db.c.prepare('INSERT INTO kakao_content_jobs VALUES(?,?,?,?,?,?,?)').run(id,actor,'P1','blog','2026-11-21T03:00:00Z','done',JSON.stringify({result:{title:'문안 '+i,body:'상품 소개',hashtags:[]}}));
  db.c.prepare('INSERT INTO kakao_seller_feedback VALUES(?,?,?,?,?,?,?)').run(id,actor,'imwood','2026-11-21T03:00:00Z',audience,'experience',JSON.stringify({message:'의견 '+i}));
 }
 for(const [audience,label] of [['seller','사장님'],['tester1','테스트1'],['tester2','테스트2']]){
  const data=await pilotAdminSnapshot(db,scope,{from:'2026-11-21',to:'2026-11-21',audience});
  for(const key of ['decisions','daily_recommendations','contents','feedback']){
   assert.equal(data[key].length,1,key);assert.equal(data[key][0].account_group,audience);assert.equal(data[key][0].account_label,label);
  }
  assert.deepEqual([data.counts.requests,data.counts.tasks,data.counts.content,data.counts.feedback],[1,1,1,1]);
  assert.doesNotMatch(JSON.stringify(data),/"actor_hash"|"TESTER2"|"TESTER"|"SELLER"/);
 }
 const all=await pilotAdminSnapshot(db,scope,{from:'2026-11-21',to:'2026-11-21',audience:'all'});
 assert.equal(all.daily_recommendations.length,3);
 const testers=await pilotAdminSnapshot(db,scope,{from:'2026-11-21',to:'2026-11-21',audience:'tester'});
 assert.equal(testers.daily_recommendations.length,2);assert.equal(testers.contents.length,2);assert.equal(testers.feedback.length,2);
 db.c.close();
});
test('both approved testers stay in tester reports and outside seller content totals',async()=>{
 const db=database(),scope={...env,KAKAO_PILOT_TEST_USER_HASH_2:'TESTER2'};
 for(const [i,actor] of ['SELLER','TESTER','TESTER2','UNAPPROVED'].entries()){
  const id=`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`;
  db.c.prepare('INSERT INTO kakao_content_jobs VALUES(?,?,?,?,?,?,?)').run(id,actor,'P1','blog','2026-11-21T03:00:00Z','done',JSON.stringify({result:{title:actor+' draft',body:'원목 상품',hashtags:[]}}));
 }
 const tester=await pilotAdminSnapshot(db,scope,{from:'2026-11-21',to:'2026-11-21',audience:'tester'});
 assert.equal(tester.contents.length,2);
 assert.deepEqual(tester.contents.map(x=>x.result.title).sort(),['TESTER draft','TESTER2 draft']);
 const seller=await pilotAdminSnapshot(db,scope,{from:'2026-11-21',to:'2026-11-21',audience:'seller'});
 assert.equal(seller.contents.length,1);assert.equal(seller.contents[0].result.title,'SELLER draft');db.c.close();
});
test('delivered proposals preserve baseline without seller input and never count as execution',async()=>{
 const db=database(),view=structuredClone(overview);view.top3[0].metrics={previous:20,recent:10};
 const r=record('AUTO1');r.body={record_mode:'proposal_only',snapshot:view.snapshot,summary:storeBrief(view),tasks:briefTasks(view)};
 await recordPilotRequest(db,r);await markPilotDelivery(db,'AUTO1','returned');
 view.top3[0].metrics.recent=999;view.top3[0].ad_period.recent.cost=999;
 const data=attachPilotOutcomes(await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21'}),view);
 const t=data.decisions[0].tasks[0];assert.equal(t.status,'proposed');assert.equal(t.opened,false);assert.deepEqual(t.records,[]);
 assert.equal(t.source.metrics.recent,10);assert.equal(t.source.ad_period.recent.cost,18244);assert.deepEqual(t.outcomes,[]);
 assert.equal(data.counts.tasks,1);assert.equal(data.counts.applied,0);assert.equal(db.c.prepare('SELECT COUNT(*) n FROM cmo_chat_events').get().n,0);
});
test('daily execution is counted once as provided inline, not seller-opened or applied',async()=>{
 const db=database(),view=structuredClone(overview);view.execution_flow=true;
 view.top3[0].selector={method:'jev_score',model:'jev-1.13',model_called:true,action_ids:['AD02'],candidate_ids:['AD02','OB02'],scores:{AD02:2.48},cache_key:'PROOF'};
 const turn=await kakaoTurn({payload:{userRequest:{utterance:'가게 현황·추천 작업'}},session:{},overview:view,events:[],ownerPilot:true,now:new Date('2026-11-21T03:00:00Z')});
 const x=turn.event.action.execution;const task=briefTaskCandidates(view).find(t=>t.action_id===x.action_id);
 const r=record('R1');r.body={flow:'store-daily.v1',record_mode:'proposal_only',snapshot:view.snapshot,tasks:[{...task,execution:x}]};
 await recordPilotRequest(db,r);await markPilotDelivery(db,'R1','returned');
 const e=turn.event;db.c.prepare('INSERT INTO cmo_chat_events VALUES(?,?,?,?,?)').run(e.id,e.store_id,e.created_at,e.request_hash,JSON.stringify(e));
 const result=attachPilotOutcomes(await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21'}),view),t=result.decisions[0].tasks[0];
 assert.equal(result.counts.tasks,1);assert.equal(result.counts.applied,0);assert.equal(t.provided_inline,true);assert.equal(t.opened,false);assert.equal(t.execution.selection.cache_key,'PROOF');assert.equal(t.status,'proposed');assert.deepEqual(t.outcomes,[]);
});
test('same-day requests stay independent; KST filters, delivery and actor scopes are respected',async()=>{
 const db=database();await recordPilotRequest(db,record('R1'));await recordPilotRequest(db,record('R2'));await recordPilotRequest(db,record('T1','TESTER','tester'));await recordPilotRequest(db,record('OLDER','SELLER','seller','2026-11-20T14:59:00Z'));
 await markPilotDelivery(db,'R1','returned');await markPilotDelivery(db,'R1','failed');await markPilotDelivery(db,'R2','failed');
 const data=await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21',audience:'seller'});
 assert.equal(data.decisions.length,2);assert.equal(data.counts.requests,1);assert.equal(data.counts.unanswered,1);assert.equal(data.decisions.find(r=>r.id==='R1').delivery,'returned');
 assert.ok(!JSON.stringify(data).includes('SELLER'));assert.equal((await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21',audience:'tester'})).decisions.length,1);
 await assert.rejects(pilotAdminSnapshot(db,env,{from:'2026-01-01',to:'2026-11-21'}));
});
test('seller store brief leads directly to one task per product and preserves request lineage in records',async()=>{
 const db=database();let session={},events=[];const now=new Date('2026-11-21T03:00:00Z');
 const say=async(text,extra={})=>{const turn=await kakaoTurn({payload:{userRequest:{utterance:text},action:{clientExtra:extra}},session,overview,events,ownerPilot:true,now});session=turn.session;if(turn.event)events.push(turn.event);validateKakaoResponse(turn.response);return turn.response;};
 const top=await say('가게 현황');assert.match(JSON.stringify(top),/114개에서 171개/);assert.equal(top.template.outputs[1].listCard.items.length,1);
 const item=top.template.outputs[1].listCard.items[0];assert.equal(item.extra.cm_cmd,'owner_action');assert.equal(item.extra.recommendation_request_id,'R1');
 await say(item.messageText,item.extra);await say('확인했어요');await say('실제 집행 기간과 예산 확인');
 await recordPilotRequest(db,record('R1'));await markPilotDelivery(db,'R1','sent');
 for(const event of events)db.c.prepare('INSERT INTO cmo_chat_events VALUES(?,?,?,?,?)').run(event.id,event.store_id,event.created_at,event.request_hash,JSON.stringify(event));
 const data=await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21',audience:'seller'});
 assert.equal(data.decisions[0].tasks[0].status,'checked');assert.equal(data.decisions[0].tasks[0].records[0].note,'실제 집행 기간과 예산 확인');assert.equal(data.counts.applied,0);
 const attached=attachPilotOutcomes(data,overview);assert.equal(attached.decisions[0].tasks[0].outcomes.length,0);
});
test('content confirmation is owned, idempotent and distinct from generation/delivery',async()=>{
 const db=database(),id='11111111-1111-4111-8111-111111111111';
 db.c.prepare('INSERT INTO kakao_content_jobs VALUES(?,?,?,?,?,?,?)').run(id,'SELLER','P1','blog','2026-11-21T03:00:00Z','done',JSON.stringify({result:{title:'제공한 글',body:'원목 상품 https://example.test/r/id',hashtags:[]},delivery:{status:'sent'}}));
 let calls=0;const drafts=kakaoDrafts(db,null,'SELLER',null,{contentApi:{async fetch(url,options){calls++;assert.match(url,/internal\/kakao\/content-record/);const body=JSON.parse(options.body);assert.equal(body.url,'');return Response.json({generation_id:'G1',tracking:{link_id:'L1'},publication:{id:'PUB1'}});}}});
 let data=await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21',audience:'seller'});assert.equal(data.contents[0].usage_status,'unanswered');
 const body={posted_at:'2026-11-21T00:00:00+09:00',url:''};await drafts.feedback(id,'posted',body);await drafts.feedback(id,'posted',body);assert.equal(calls,1);
 await assert.rejects(drafts.feedback(id,'unused',{}));await assert.rejects(kakaoDrafts(db,null,'TESTER',null).feedback(id,'posted',body));
 data=await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21',audience:'seller'});assert.equal(data.counts.posted,1);assert.equal(data.contents[0].result.title,'제공한 글');assert.ok(!JSON.stringify(data).includes('SELLER'));
});
test('failed publication can retry the same reservation; pending confirmation is not counted as published',async()=>{
 const db=database(),id='22222222-2222-4222-8222-222222222222';db.c.prepare('INSERT INTO kakao_content_jobs VALUES(?,?,?,?,?,?,?)').run(id,'SELLER','P1','blog','2026-11-21T03:00:00Z','done','{}');
 let calls=0;const drafts=kakaoDrafts(db,null,'SELLER',null,{contentApi:{async fetch(){if(++calls===1)return Response.json({detail:'다시 시도'},{status:503});return Response.json({generation_id:'G',publication:{id:'P'}});}}});
 const body={posted_at:'2026-11-21T00:00:00+09:00'};await assert.rejects(drafts.feedback(id,'posted',body));
 assert.equal((await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21',audience:'seller'})).counts.posted,0);
 await drafts.feedback(id,'posted',body);assert.equal(calls,2);assert.equal((await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21',audience:'seller'})).counts.posted,1);
});
test('draft footer supports publication feedback and Kakao can record a date without asking for a URL',async()=>{
 const id='33333333-3333-4333-8333-333333333333',job={id,channel:'blog',created_at:'2026-11-21T01:00:00Z',status:'done',output:JSON.stringify({result:{title:'원목 상품',body:'소개와 추적 링크',hashtags:[]}})};
 assert.match(JSON.stringify(kakaoDraftReply(job)),/게시했어요/);
 let session={},called=0;const drafts={get:async()=>job,feedback:async(jobId,kind,body)=>{called++;assert.equal(jobId,id);assert.equal(kind,'posted');assert.equal(body.url,'');}};
 const say=async(text,extra={})=>{const turn=await kakaoTurn({payload:{userRequest:{utterance:text},action:{clientExtra:extra}},session,overview,events:[],ownerPilot:true,drafts,now:new Date('2026-11-21T03:00:00Z')});session=turn.session;validateKakaoResponse(turn.response);return turn.response;};
 assert.match(JSON.stringify(await say('게시했어요')),/게시한 날짜/);
 await say('2026-11-22');assert.equal(called,0);
 assert.match(JSON.stringify(await say('오늘 게시')),/게시 기록을 남겼어요/);assert.equal(called,1);
});

test('an applied recommendation is not proposed as a new task on the next request',()=>{
 const applied={type:'applied',product_id:'P1',action_id:'AD02'};
 assert.equal(briefTasks(overview,[applied]).length,0);
 const offered={type:'offered',id:'O',product_id:'P1',action_id:'AD02',snapshot_id:'S1',can_apply:false,can_record:true};
 assert.equal(briefTasks(overview,[offered,{type:'checked',offer_id:'O'}]).length,1);
 assert.equal(briefTasks(overview,[offered,{type:'rejected',offer_id:'O'}]).length,0);
});

test('alternative stays linked to original recommendation and is counted only after opening',async()=>{
 const second={...action,id:'AD05',name:'제외검색어 검토'},third={...action,id:'AD11',name:'소재 점검'};
 const view={...overview,top3:[{...overview.top3[0],actions:[action,second,third],comparison_candidates:[action,second,third]}]};
 const db=database(),now=new Date('2026-11-21T03:00:00Z');let session={},events=[];
 await recordPilotRequest(db,{...record('R1'),body:{snapshot:view.snapshot,summary:storeBrief(view),tasks:briefTasks(view),candidate_tasks:briefTaskCandidates(view)}});await markPilotDelivery(db,'R1','returned');
 const run=async(text,extra={})=>{const t=await kakaoTurn({payload:{userRequest:{utterance:text},action:{clientExtra:extra}},session,overview:view,events,ownerPilot:true,now});session=t.session;if(t.event){events.push(t.event);db.c.prepare('INSERT INTO cmo_chat_events VALUES(?,?,?,?,?)').run(t.event.id,t.event.store_id,t.event.created_at,t.event.request_hash,JSON.stringify(t.event));}validateKakaoResponse(t.response);return t.response;};
 const buttons=r=>r.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]);
 const top=await run('가게 현황·추천 작업'),primary=top.template.outputs[1].listCard.items[0];
 const detail=await run(primary.messageText,primary.extra),other=buttons(detail).find(b=>b.label==='다른 방법 보기');assert.ok(other);
 const choices=await run(other.messageText,other.extra);assert.equal(events.length,1);
 let data=await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21'});assert.equal(data.counts.tasks,1);
 const alternative=choices.template.outputs[1].listCard.items[0];assert.equal(alternative.extra.action_id,'AD05');assert.equal(alternative.extra.recommendation_request_id,'R1');
 await run(alternative.messageText,alternative.extra);await run('이번엔 안 할게요');await run('지금은 대상 검색어를 확인하기 어려워요');
 data=await pilotAdminSnapshot(db,env,{from:'2026-11-21',to:'2026-11-21'});
 assert.equal(data.counts.tasks,2);const stored=data.decisions[0].tasks.find(t=>t.action_id==='AD05');assert.equal(stored.alternative,true);assert.equal(stored.status,'rejected');assert.match(stored.records[0].note,/확인하기 어려워요/);
 assert.ok(!data.decisions[0].tasks.some(t=>t.action_id==='AD11'));
});

test('channel selection starts immediately and repeated taps reuse the same queued or completed draft',async()=>{
 const db=database();let queued=0,session={};const now=new Date('2026-11-21T03:00:00Z');
 const drafts=kakaoDrafts(db,{async send(){queued++;}},'SELLER',{url:'https://bot-api.kakao.com/v1/bots/BOT/callback/test',expiresAt:Date.now()+300000});
 const run=async(text,extra={})=>{const t=await kakaoTurn({payload:{userRequest:{utterance:text},action:{clientExtra:extra}},session,overview,events:[],ownerPilot:true,drafts,now});session=t.session;validateKakaoResponse(t.response);return t.response;};
 const channels=await run('상품',{cm_cmd:'content_product',product_id:'P1',snapshot_id:'S1'}),item=channels.template.outputs[0].listCard.items[0];
 assert.match(channels.template.outputs[0].listCard.header.title,/바로 작성/);
 await run(item.messageText,{...item.extra,selection_id:crypto.randomUUID()});assert.equal(queued,0);
 const first=await run(item.messageText,item.extra);assert.equal(first.useCallback,true);assert.equal(first.template,undefined);assert.equal(queued,1);
 await run(item.messageText,item.extra);assert.equal(queued,1);assert.equal(db.c.prepare('SELECT COUNT(*) n FROM kakao_content_jobs').get().n,1);
 db.c.prepare("UPDATE kakao_content_jobs SET status='done',output=? WHERE id=?").run(JSON.stringify({result:{title:'완성한 글',body:'원목 상품 소개',hashtags:[]}}),item.extra.selection_id);
 assert.match(JSON.stringify(await run(item.messageText,item.extra)),/완성한 글/);assert.equal(queued,1);
 const second=channels.template.outputs[0].listCard.items[1];
 const unavailable={...drafts,canSend:false};
 const stopped=await kakaoTurn({payload:{userRequest:{utterance:second.messageText},action:{clientExtra:second.extra}},session,overview,events:[],ownerPilot:true,drafts:unavailable,now});
 assert.match(JSON.stringify(stopped.response),/자동 답변을 보낼 수 없어요/);assert.equal(queued,1);
});


test('recommendation sections use native card titles for emphasis and keep contextual controls',async()=>{
 const view={...overview,top3:[{...overview.top3[0],image_url:'https://shop-phinf.pstatic.net/product.jpg'}]};let session={},events=[];
 const run=async(text,extra={})=>{const t=await kakaoTurn({payload:{userRequest:{utterance:text},action:{clientExtra:extra}},session,overview:view,events,ownerPilot:true,now:new Date('2026-11-21T03:00:00Z')});session=t.session;if(t.event)events.push(t.event);validateKakaoResponse(t.response);return t.response;};
 const buttons=r=>r.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]);
 const top=await run('가게 현황·추천 작업'),item=top.template.outputs[1].listCard.items[0];
 assert.match(item.title,/일예산 감액 전 확인/);assert.equal(item.description,'원목 십자가');assert.equal(buttons(top).length,0);
 const detail=await run(item.messageText,item.extra);assert.equal(detail.template.outputs[0].basicCard.title,'① 할 일 · 일예산 감액 전 확인');
 assert.equal(detail.template.outputs.length,3);assert.equal(detail.template.outputs[1].textCard.title,'② 추천 이유');assert.equal(detail.template.outputs[2].textCard.title,'③ 이 작업 후 확인할 변화');
 assert.match(detail.template.outputs[0].basicCard.description,/예산/);assert.match(detail.template.outputs[1].textCard.description,/18,244원/);assert.match(detail.template.outputs[2].textCard.description,/자동으로 보관/);
 assert.ok(!buttons(detail).some(b=>['owner_checked','owner_applied','owner_skipped'].includes(b.extra?.cm_cmd)));assert.ok(buttons(detail).some(b=>b.label==='이 작업에 의견 남기기'));
 assert.ok(!buttons(detail).some(b=>['home','today','content','owner_results'].includes(b.extra?.cm_cmd)));
 assert.equal(events.length,1);assert.equal(events[0].type,'offered');assert.equal(events[0].record_mode,'proposal_only');
 const records=await run('작업 기록·성과 확인');assert.match(JSON.stringify(records),/새 자료 대기/);assert.match(JSON.stringify(records),/별도 입력은 필요 없어요/);assert.equal(events.length,1);
 const topics=await run('피드백 남기기');assert.ok(buttons(topics).some(b=>b.extra?.cm_cmd==='owner_feedback_topic'&&b.extra.topic==='decision'));
});
