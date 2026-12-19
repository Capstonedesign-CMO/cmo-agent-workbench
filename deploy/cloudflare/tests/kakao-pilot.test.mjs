import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';import {readFileSync} from 'node:fs';
import {kakaoDraftReply,kakaoTurn,validateKakaoResponse} from '../kakao-pilot.mjs';
import {kakaoDraftCallback,deliverDraftCallback,postDraftCallback} from '../kakao-content.mjs';
import {ownerPilotResults,pilotDayOffset} from '../chat-pilot.mjs';
import worker,{authorizeKakao,kakaoActorHash,saveKakaoTurn} from '../kakao-pilot-worker.mjs';
const now=new Date('2026-11-03T03:00:00Z');
test('connection check responds without seller data or a DB and still requires the bot and header',async()=>{
 const token='test-secret-with-at-least-32-characters';
 const env={KAKAO_SKILL_TOKEN:token,KAKAO_BOT_ID:'BOT',KAKAO_CONNECTION_CHECK:'1'};
 const request=(botId,header)=>new Request('https://test/kakao/skill',{
  method:'POST',headers:header?{'X-CMO-Kakao-Token':header}:{},
  body:JSON.stringify({bot:{id:botId},userRequest:{utterance:'오늘의 제안'}})
 });
 const response=await worker.fetch(request('BOT',token),env);
 assert.equal(response.status,200);
 const answer=await response.json();
 validateKakaoResponse(answer);
 assert.equal(answer.template.outputs[0].simpleText.text,'크모 스킬 연결이 확인됐어요.');
 assert.equal((await worker.fetch(request('OTHER',token),env)).status,403);
 assert.equal((await worker.fetch(request('BOT'),env)).status,401);
 assert.equal((await worker.fetch(request('BOT',token),{...env,KAKAO_CONNECTION_CHECK:'0'})).status,503);
});
const action={id:'AD02',name:'광고비 점검',reason:'확인한 광고 지표 검토',task_kind:'data_check',steps:['상품 연결과 전환 집계 확인'],conditions:['예산 확인'],follow_up:{description:'적용 후 관측'},evidence_refs:['E1']};
const overview={store:{id:'test',name:'테스트'},snapshot:{id:'S1',end:'2026-11-02'},periods:{},top3:[{product_id:'P1',name:'테스트 상품',actions:[action],comparison_candidates:[action],primary:{name:'광고 효율 점검',reason:'확인한 지표에서 광고 점검'},metrics:{paid_quantity:{previous:5,recent:1}},ad_period:{recent:{cost:12000,purchase_conversions:0}}}]};
function harness(){let session={},events=[];return {get events(){return events;},get session(){return session;},async say(utterance,extra={}){const r=await kakaoTurn({payload:{userRequest:{utterance},action:{clientExtra:extra}},session,overview,events,now});session=r.session;if(r.event&&!events.some(e=>e.id===r.event.id))events.push(r.event);validateKakaoResponse(r.response);return r;}};}
async function select(h){await h.say('오늘의 제안');await h.say('상품',{cm_cmd:'product',product_id:'P1',snapshot_id:'S1'});return h.say('광고비 점검',{cm_cmd:'action',product_id:'P1',action_id:'AD02',snapshot_id:'S1'});}
function ownerHarness(initial,drafts){
 let session={},events=[],current=initial;
 return {events,setOverview(value){current=value;},async say(utterance,extra={}){
  const r=await kakaoTurn({payload:{userRequest:{utterance},action:{clientExtra:extra}},session,overview:current,events,now,ownerPilot:true,guideOrigin:'https://test.example',drafts});
  session=r.session;
  if(r.event)events.push(r.event);
  validateKakaoResponse(r.response);
  return r.response.useCallback?r.response:r.response.template;
 }};
}
const cardButtons=template=>template.outputs.flatMap(output=>Object.values(output)[0].buttons||[]);
const firstText=template=>template.outputs[0].simpleText?.text||template.outputs[0].textCard?.description;
async function tap(h,item){return h.say(item.messageText,item.extra);}
async function firstOwnerAction(h){
 const top=await h.say('오늘의 제안');
 return tap(h,top.outputs[0].listCard.items[0]);
}
test('owner pilot shows three products, counts an opened action once and keeps a check separate from application',async()=>{
 const three={...overview,top3:['P1','P2','P3'].map((product_id,i)=>({...overview.top3[0],product_id,name:`상품 ${i+1}`}))};
 const selection=ownerHarness(three);
 const top=await selection.say('오늘의 제안');
 assert.deepEqual(top.outputs[0].listCard.items.map(row=>row.extra.product_id),['P1','P2','P3']);
 assert.equal(selection.events.length,0);
 const option=top.outputs[0].listCard.items[1];
 await tap(selection,option);
 assert.equal(selection.events[0].product_id,'P2');
 await tap(selection,option);
 assert.equal(selection.events.length,1);
 const h=ownerHarness(overview);
 assert.deepEqual(cardButtons(await h.say('시작')).map(b=>b.label),['가게 현황·추천 작업','홍보글 만들기','작업 기록·성과 확인','피드백 남기기']);
 const card=await firstOwnerAction(h);
 assert.equal(card.outputs.length,3);
 assert.match(JSON.stringify(card),/적용 여부를 따로 입력하지/);
 assert.equal(card.quickReplies,undefined);
 assert.ok(!cardButtons(card).some(b=>b.label==='적용했어요'));
 const steps=await h.say('작업 방법');
 assert.match(JSON.stringify(steps),/상품 연결과 전환 집계 확인/);
 const guide=await tap(h,cardButtons(steps).find(b=>b.label==='그림으로 보기'));
 assert.match(guide.outputs[0].basicCard.thumbnail.imageUrl,/ad02-history\.png$/);
 await firstOwnerAction(h);
 await h.say('적용했어요');
 await h.say('확인했어요');
 await h.say('광고 소재의 연결 상품 번호 확인');
 await h.say('확인했어요');
 await h.say('오늘의 제안');
 assert.deepEqual(h.events.map(e=>e.type),['offered','checked']);
 assert.equal(h.events[1].offer_id,h.events[0].id);
 assert.match(JSON.stringify(await h.say('기록·결과')),/광고 소재의 연결 상품 번호 확인/);
});
test('owner pilot links review and application to the same offer and observes disjoint periods after leaving Top3',async()=>{
 const change={...action,task_kind:'action_review'};
 const h=ownerHarness({...overview,top3:[{...overview.top3[0],actions:[change],comparison_candidates:[change]}]});
 const card=await firstOwnerAction(h);
 // Existing explicit recording commands remain compatible; the new UI does not ask for them.
 const apply={messageText:'적용했어요',extra:{cm_cmd:'owner_applied',offer_id:h.events[0].id}};
 await h.say('확인했어요');
 await h.say('광고 설정 확인');
 // A recommendation remains identifiable even after a new snapshot changes the Top3.
 const updated={...overview,snapshot:{id:'S2',end:'2026-11-03'},top3:[]};
 h.setOverview(updated);
 await h.say(apply.messageText,apply.extra);
 await h.say('일예산을 1만원에서 8천원으로 조정');
 await h.say('2026-11-04');
 assert.equal(h.events.length,2);
 await h.say('오늘 적용');
 await h.say('오늘 적용');
 assert.deepEqual(h.events.map(e=>e.type),['offered','checked','applied']);
 assert.equal(h.events[2].snapshot_id,'S1');
 assert.match(JSON.stringify(await h.say('기록·결과')),/적용 후 7일치 자료를 기다리는 중/);
 const orderDays=Array.from({length:15},(_,i)=>({date:pilotDayOffset('2026-11-03',i-7),status:'complete',initial_quantity:i===7?999:i<7?2:3}));
 const ads={items:[{verification:'verified',product_id:'P1',valid_from:orderDays[0].date}],daily:orderDays.filter((_,i)=>i!==7).map(({date,status})=>({date,status,metrics:{cost:1000,clicks:10,impressions:100,purchase_conversions:1,purchase_revenue:3000}}))};
 const collected={...updated,snapshot:{id:'S3',end:'2026-11-10'},pilot_observations:{P1:{orders:orderDays,advertising:ads}}};
 h.setOverview(collected);
 const result=ownerPilotResults(h.events,collected);
 assert.deepEqual([result.served,result.responded,result.checked,result.applied,result.observed],[1,1,1,1,1]);
 assert.deepEqual(result.outcomes[0].orders,[14,21]);
 assert.deepEqual(result.outcomes[0].ad.map(a=>a.cost),[7000,7000]);
 assert.equal(result.primary_observed,1);
 assert.match(JSON.stringify(await h.say('기록·결과')),/주문 수량 14 → 21개/);
 const missing={...collected,pilot_observations:{P1:{orders:orderDays.slice(1),advertising:{...ads,items:[{...ads.items[0],valid_from:'2026-11-01'}]}}}};
 assert.equal(ownerPilotResults(h.events,missing).outcomes[0].status,'missing');
});
test('owner skip is saved with the seller note and the action-specific measurement survives snapshot changes',async()=>{
 const keyword={...action,id:'AD05',name:'제외검색어 등록',task_kind:'action_review'};
 const h=ownerHarness({...overview,top3:[{...overview.top3[0],actions:[keyword],comparison_candidates:[keyword]}]});
 await firstOwnerAction(h);
 assert.match(h.events[0].action.measurement.detail,/대상 검색어/);
 assert.equal(h.events[0].action.measurement.manual,true);
 const skip=await h.say('이번엔 안 할게요');
 assert.match(firstText(skip),/이유를 한 줄로/);
 assert.equal(h.events.length,1);
 await h.say('아직 검색어별 클릭이 적음');
 assert.deepEqual(h.events.map(e=>e.type),['offered','rejected']);
 assert.match(JSON.stringify(await h.say('기록·결과')),/검색어별 클릭이 적음/);
});
test('owner searches the full catalog and reads a long draft with its link inside Kakao',async()=>{
 let job;
 const drafts={
  async start(selection){job={...selection,status:'queued'};return {...job,callbackScheduled:true};},
  async get(){return job;},
 };
 const extraProduct={product_id:'P9',name:'원목 보관함'};
 const o={...overview,qa_products:[...overview.top3,extraProduct]};
 const h=ownerHarness(o,drafts);
 const start=await h.say('홍보글 만들기');
 await tap(h,cardButtons(start).find(b=>b.label==='상품명으로 찾기'));
 const results=await h.say('보관함');
 const select=results.outputs[0].listCard.items[0];
 assert.equal(select.extra.product_id,'P9');
 const channels=await tap(h,select);
 assert.deepEqual(channels.outputs[0].listCard.items.map(b=>b.extra.channel),['blog','threads','x','daangn']);
 const queued=await tap(h,channels.outputs[0].listCard.items[0]);
 assert.equal(job.product_id,'P9');
 assert.equal(job.channel,'blog');
 assert.equal(queued.useCallback,true);
 assert.equal(queued.template,undefined);
 const link='https://test.example/r/123';
 job.status='done';
 job.output=JSON.stringify({result:{title:'원목 보관함',body:'제품 설명입니다. '.repeat(320)+link}});
 const {template:draft}=kakaoDraftReply(job);
 assert.match(firstText(draft),/원목 보관함/);
 const next=await tap(h,cardButtons(draft)[0]);
 assert.match(JSON.stringify(next.outputs),new RegExp(link));
 assert.doesNotMatch(JSON.stringify(next),/webLink/);
 h.setOverview({...overview,snapshot:{...overview.snapshot,id:'S2'}});
 assert.match(JSON.stringify(await tap(h,channels.outputs[0].listCard.items[0])),/상품 자료가 바뀌었어요/);
 assert.equal(h.events.length,0);
});
test('native Kakao menu, list cards and action card use only supported components',async()=>{const h=harness();await h.say('시작');const list=await h.say('오늘의 제안');assert.equal(list.response.template.outputs[1].listCard.items.length,1);const r=await select(h);assert.equal(r.response.template.outputs[0].textCard.buttons.length,3);assert.equal(r.response.template.outputs[0].textCard.buttons[1].action,'webLink');assert.ok(!JSON.stringify(r.response).includes('<form'));});
test('deferral is a multi-turn confirmation; replayed confirm saves only once',async()=>{const h=harness();await select(h);await h.say('보류',{cm_cmd:'deferred'});assert.equal(h.events.length,0);await h.say('재고 부족',{cm_cmd:'reason',text:'재고 부족'});const summary=await h.say('7일 뒤',{cm_cmd:'followup',days:7});assert.equal(h.events.length,0);assert.equal(summary.session.draft.stage,'confirm');const token=h.session.draft.id;await h.say('확인하고 저장',{cm_cmd:'confirm',token});assert.equal(h.events.length,1);assert.equal(h.events[0].followup_on,'2026-11-10');assert.equal(h.events[0].type,'deferred');await h.say('확인하고 저장',{cm_cmd:'confirm',token});assert.equal(h.events.length,1);});
test('actual application asks note, date and followup separately and rejects future dates',async()=>{const h=harness();await select(h);await h.say('적용 기록',{cm_cmd:'applied'});await h.say('관리자에서 조건 확인 후 작업 적용');assert.equal(h.session.draft.stage,'applied_date');await h.say('2026-11-04');assert.equal(h.session.draft.stage,'applied_date');await h.say('오늘 적용',{cm_cmd:'applied_date',date:'2026-11-03'});await h.say('3일 뒤',{cm_cmd:'followup',days:3});await h.say('확인하고 저장',{cm_cmd:'confirm',token:h.session.draft.id});assert.equal(h.events[0].applied_on,'2026-11-03');assert.equal(h.events[0].followup_on,'2026-11-06');assert.equal(h.events[0].store_write,false);const result=await h.say('결과 확인');assert.match(JSON.stringify(result.response),/확인일 전|새 수집/);});
test('freeform feedback cannot become applied state; cancellation writes nothing',async()=>{const h=harness();await select(h);await h.say('의견 남기기',{cm_cmd:'note'});await h.say('어제 바꿨어요');assert.equal(h.events.length,0);assert.equal(h.session.draft.type,'note');await h.say('취소');assert.equal(h.events.length,0);});
test('snapshot changes and forged actions cannot modify old recommendations',async()=>{const h=harness();await select(h);await h.say('보류',{cm_cmd:'deferred'});const r=await kakaoTurn({payload:{userRequest:{utterance:'재고 부족'}},session:h.session,overview:{...overview,snapshot:{id:'S2',end:'2026-11-03'}},events:[],now});assert.equal(r.event,null);assert.equal(r.session.draft,undefined);const bad=await h.say('가짜 후보',{cm_cmd:'action',product_id:'P1',action_id:'BAD',snapshot_id:'S1'});assert.equal(bad.event,null);});
test('unsupported Instagram generation stays a recorded brief plus explicit handoff',async()=>{const h=harness();await h.say('홍보글 준비');await h.say('상품',{cm_cmd:'content_product',product_id:'P1',snapshot_id:'S1'});await h.say('인스타 기획안',{cm_cmd:'channel',channel:'instagram'});await h.say('확인한 소재와 용도를 소개');const r=await h.say('확인하고 저장',{cm_cmd:'confirm',token:h.session.draft.id});assert.equal(h.events[0].type,'content_brief');assert.equal(h.events[0].channel,'instagram');assert.equal(r.response.template.outputs[1].textCard.buttons[0].action,'webLink');});
test('empty products and long product/action text remain valid native responses',async()=>{const r=await kakaoTurn({payload:{userRequest:{utterance:'홍보글 준비'}},overview:{...overview,top3:[]},now});validateKakaoResponse(r.response);const h=await kakaoTurn({payload:{userRequest:{utterance:'상품'},action:{clientExtra:{cm_cmd:'action',product_id:'P1',action_id:'AD02',snapshot_id:'S1'}}},overview:{...overview,top3:[{...overview.top3[0],name:'상품'.repeat(200),comparison_candidates:[{...action,name:'작업'.repeat(100),reason:'설명'.repeat(500)}]}]},now});validateKakaoResponse(h.response);});
test('public skill requires secret header, configured bot and exactly bound pilot seller',async()=>{const payload={bot:{id:'BOT'},userRequest:{user:{id:'SELLER',type:'botUserKey'}}},env={KAKAO_SKILL_TOKEN:'test-secret-with-at-least-32-characters',KAKAO_BOT_ID:'BOT',KAKAO_PILOT_USER_HASH:await kakaoActorHash('BOT','SELLER')};const r=()=>new Request('https://test/kakao/skill',{headers:{'X-CMO-Kakao-Token':env.KAKAO_SKILL_TOKEN}});assert.equal((await authorizeKakao(r(),payload,env)).ok,true);assert.equal((await authorizeKakao(new Request('https://test/kakao/skill'),payload,env)).status,401);assert.equal((await authorizeKakao(r(),{...payload,userRequest:{user:{id:'OTHER',type:'botUserKey'}}},env)).status,403);assert.equal((await authorizeKakao(r(),payload,{})).status,503);});
test('an unpaired production skill gives a registration code only for the chat user without opening store data',async()=>{
 const token='test-secret-with-at-least-32-characters';
 const env={KAKAO_SKILL_TOKEN:token,KAKAO_BOT_ID:'BOT',KAKAO_OWNER_MVP:'1',
  DB:{prepare(){assert.fail('Unpaired request read store data');}},
  CONTENT_API:{fetch(){assert.fail('Unpaired request called the model');}}};
 const request=(utterance,type='botUserKey')=>new Request('https://test/kakao/skill',{
  method:'POST',headers:{'X-CMO-Kakao-Token':token},
  body:JSON.stringify({bot:{id:'BOT'},userRequest:{utterance,user:{id:'SELLER',type}}}),
 });
 const normal=await worker.fetch(request('오늘의 제안'),env);
 assert.match((await normal.json()).template.outputs[0].simpleText.text,/판매자 연결을 준비 중/);
 const enrollment=await worker.fetch(request('판매자 연결 확인'),env);
 const message=(await enrollment.json()).template.outputs[0].simpleText.text;
 assert.ok(message.endsWith(await kakaoActorHash('BOT','SELLER')));
 assert.doesNotMatch(message,/SELLER/);
 assert.equal((await worker.fetch(request('판매자 연결 확인','accountId'),env)).status,403);
 const restricted=await worker.fetch(request('판매자 연결 확인'),{...env,KAKAO_PILOT_USER_HASH:'a'.repeat(64)});
 assert.equal(restricted.status,200);
 assert.match((await restricted.json()).template.outputs[0].simpleText.text,/승인된 테스트 계정만/);
});
test('unregistered chat users get a valid restriction message without store, session or model access',async()=>{
 const token='test-secret-with-at-least-32-characters';
 const forbidden={prepare(){assert.fail('Unregistered user accessed a database');}};
 const env={KAKAO_SKILL_TOKEN:token,KAKAO_BOT_ID:'BOT',KAKAO_OWNER_MVP:'1',
  KAKAO_PILOT_USER_HASH:await kakaoActorHash('BOT','SELLER'),KAKAO_PILOT_TEST_USER_HASH:await kakaoActorHash('BOT','TESTER'),KAKAO_PILOT_TEST_USER_HASH_2:await kakaoActorHash('BOT','TESTER2'),
  DB:forbidden,PILOT_DB:forbidden,CONTENT_API:{fetch(){assert.fail('Unregistered user called a model');}},
  DECISION_API:{selectActions(){assert.fail('Unregistered user called Jev');}}};
 const request=(utterance,id='OTHER',type='botUserKey',bot='BOT',header=token)=>new Request('https://test/kakao/skill',{
  method:'POST',headers:{'X-CMO-Kakao-Token':header},body:JSON.stringify({bot:{id:bot},userRequest:{utterance,user:{id,type}}}),
 });
 for(const utterance of ['판매자 연결 확인','테스트 연결 확인','메뉴','가게 현황','홍보글 만들기']){
  const response=await worker.fetch(request(utterance),env);
  assert.equal(response.status,200);
  const answer=await response.json();validateKakaoResponse(answer);
  assert.match(answer.template.outputs[0].simpleText.text,/추가 계정 연결은 크모 담당자/);
  assert.doesNotMatch(JSON.stringify(answer),/[a-f0-9]{64}|SELLER|TESTER|OTHER/);
 }
 assert.equal((await worker.fetch(request('메뉴','OTHER','botUserKey','BOT','invalid-header'),env)).status,401);
 assert.equal((await worker.fetch(request('메뉴','OTHER','botUserKey','WRONG'),env)).status,403);
 assert.equal((await worker.fetch(request('메뉴','OTHER','accountId'),env)).status,403);
 assert.equal((await worker.fetch(request('메뉴',''),env)).status,403);
 for(const id of ['SELLER','TESTER']){
  const p={bot:{id:'BOT'},userRequest:{user:{id,type:'botUserKey'}}};
  assert.equal((await authorizeKakao(request('메뉴',id),p,env)).ok,true);
 }
});
test('an explicitly approved tester can use the operating bot before and after seller registration',async()=>{
 const token='test-secret-with-at-least-32-characters';
 const sellerHash=await kakaoActorHash('BOT','SELLER');
 const env={KAKAO_SKILL_TOKEN:token,KAKAO_BOT_ID:'BOT',KAKAO_OWNER_MVP:'1'};
 const request=new Request('https://test/kakao/skill',{headers:{'X-CMO-Kakao-Token':token}});
 const payload=(id,utterance)=>({bot:{id:'BOT'},userRequest:{user:{id,type:'botUserKey'},utterance}});
 const tester=payload('TESTER','테스트 연결 확인');
 const enrollment=await authorizeKakao(request,tester,{...env,KAKAO_PILOT_USER_HASH:sellerHash});
 assert.equal(enrollment.registration,await kakaoActorHash('BOT','TESTER'));
 const withTester={...env,KAKAO_PILOT_TEST_USER_HASH:enrollment.registration};
 assert.equal((await authorizeKakao(request,tester,withTester)).tester,true);
 const withSeller={...withTester,KAKAO_PILOT_USER_HASH:sellerHash};
 assert.equal((await authorizeKakao(request,tester,withSeller)).tester,true);
 assert.equal((await authorizeKakao(request,payload('SELLER'),withSeller)).tester,undefined);
 const pending=await authorizeKakao(request,payload('UNAPPROVED','테스트 연결 확인'),withSeller);
 assert.equal(pending.awaitingSeller,true);assert.equal(pending.registrationKind,'tester');
 assert.equal(pending.actor,undefined);assert.equal(pending.tester,undefined);
 const withSecond={...withSeller,KAKAO_PILOT_TEST_USER_HASH_2:pending.registration};
 assert.equal((await authorizeKakao(request,payload('UNAPPROVED','메뉴'),withSecond)).testerSlot,2);
 assert.equal((await authorizeKakao(request,payload('TESTER','메뉴'),withSecond)).tester,true);
 assert.equal((await authorizeKakao(request,payload('SELLER','메뉴'),withSecond)).tester,undefined);
 assert.equal((await authorizeKakao(request,payload('THIRD','테스트 연결 확인'),withSecond)).status,403);
});
test('a second tester can request a connection code without data access or automatic approval',async()=>{
 const token='test-secret-with-at-least-32-characters';
 const forbidden={prepare(){assert.fail('Pending tester accessed a database');}};
 const env={KAKAO_SKILL_TOKEN:token,KAKAO_BOT_ID:'BOT',KAKAO_OWNER_MVP:'1',
  KAKAO_PILOT_USER_HASH:await kakaoActorHash('BOT','SELLER'),KAKAO_PILOT_TEST_USER_HASH:await kakaoActorHash('BOT','TESTER'),
  DB:forbidden,PILOT_DB:forbidden};
 const request=utterance=>new Request('https://test/kakao/skill',{method:'POST',headers:{'X-CMO-Kakao-Token':token},
  body:JSON.stringify({bot:{id:'BOT'},userRequest:{utterance,user:{id:'TESTER2',type:'botUserKey'}}})});
 const pending=await worker.fetch(request('테스트 연결 확인'),env);assert.equal(pending.status,200);
 const answer=await pending.json();validateKakaoResponse(answer);
 assert.match(answer.template.outputs[0].simpleText.text,/^테스트 연결 확인 코드예요/);
 assert.ok(answer.template.outputs[0].simpleText.text.endsWith(await kakaoActorHash('BOT','TESTER2')));
 const notApproved=await worker.fetch(request('메뉴'),env);
 assert.match((await notApproved.json()).template.outputs[0].simpleText.text,/추가 계정 연결은/);
});
test('session compare-and-swap prevents a concurrent draft from inserting an orphan event',async()=>{const sql=new DatabaseSync(':memory:');for(const file of ['../chat-pilot.sql','../kakao-pilot.sql'])sql.exec(readFileSync(new URL(file,import.meta.url),'utf8'));sql.prepare('INSERT INTO kakao_pilot_sessions VALUES(?,?,?,?)').run('ACTOR',0,'{}',now.toISOString());const db={prepare(q){const st=sql.prepare(q);return {bind(...args){return {run:()=>({meta:{changes:st.run(...args).changes}})};}};},async batch(statements){sql.exec('BEGIN');try{const results=statements.map(s=>s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};const event={id:'E1',store_id:'test',created_at:now.toISOString(),request_hash:'HASH',type:'note'};assert.equal(await saveKakaoTurn(db,'ACTOR',0,{session:{selected:'one'},event}),true);assert.equal(await saveKakaoTurn(db,'ACTOR',0,{session:{selected:'two'},event:{...event,id:'E2'}}),false);assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM cmo_chat_events').get().n,1);assert.equal(JSON.parse(sql.prepare('SELECT body FROM kakao_pilot_sessions').get().body).selected,'one');sql.close();});

test('development webhook separates seller records and returns GPT-selected evidence without invented numbers', async t => {
  const sql = new DatabaseSync(':memory:');
  for (const file of ['../chat-pilot.sql', '../kakao-pilot.sql']) {
    sql.exec(readFileSync(new URL(file, import.meta.url), 'utf8'));
  }
  const db = {
    prepare(query) {
      const statement = sql.prepare(query);
      return {bind(...args) {
        return {
          run: () => ({meta: {changes: statement.run(...args).changes}}),
          all: () => ({results: statement.all(...args)}),
          first: () => statement.get(...args),
        };
      }};
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.run());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  let calls = 0;
  let releaseBatch;
  const holdBatch = new Promise(resolve => { releaseBatch = resolve; });
  const token = 'test-secret-with-at-least-32-characters';
  const env = {
    KAKAO_SKILL_TOKEN: token, KAKAO_BOT_ID: 'BOT', KAKAO_DEV_PILOT: '1', DEV_DB: db, OPENAI_API_KEY: 'mock', KAKAO_GUIDE_ASSETS: {},
    async MODEL_FETCH(url, request) {
      calls++;
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(request.redirect, 'manual');
      const parameters = JSON.parse(request.body);
      assert.equal(parameters.store, false);
      assert.equal(parameters.max_output_tokens, 1024);
      assert.ok(Buffer.byteLength(request.body) <= 16 * 1024);
      const input = JSON.parse(parameters.input);
      assert.equal(input.products.length, 3);
      assert.ok(!request.body.includes('DEV-'));
      assert.ok(!request.body.includes('botUserKey'));
      if (input.question.startsWith('동시 시험')) await holdBatch;
      const evidence = Object.entries(input.products[0].evidence);
      const ids = evidence.filter(([, label]) => /최근 14일 광고비|^점검 1순위|제외검색어 등록/.test(label)).map(([id]) => Number(id));
      return Response.json({status: 'completed', output: [{type: 'message', content: [{type: 'output_text', text: JSON.stringify({evidence_ids: ids})}]}]});
    },
  };
  const tasks = [];
  const turn = async (utterance, extra = {}, userId = 'tester', bindings = env, callbackUrl) => {
    const bot = bindings.KAKAO_DEV_OWNER_MVP ? {id:'BOT'} : {id:'BOT!'};
    const response = await worker.fetch(new Request('https://test/kakao/skill', {
      method: 'POST', headers: {'X-CMO-Kakao-Token': token},
      body: JSON.stringify({bot, userRequest: {utterance, callbackUrl, user: {id: userId, type: 'accountId'}}, action: {clientExtra: extra}}),
    }), bindings, {waitUntil: task => tasks.push(task)});
    if(!response.ok)return {status:response.status};
    const value=validateKakaoResponse(await response.json());
    return value.useCallback?value:value.template;
  };
  const press = (button, user) => turn(button.messageText, button.extra, user);
  assert.equal((await turn('오늘의 제안', {}, 'tester', {...env, DB: {}})).status, 503);
  const top = await turn('오늘의 제안');
  assert.equal(top.outputs[1].listCard.items.length, 3);
  const candidates = await press(top.outputs[1].listCard.items[0]);
  assert.equal(candidates.outputs[1].listCard.items[0].extra.action_id, 'AD05');
  const selected = await press(candidates.outputs[1].listCard.items[0]);
  assert.match(selected.outputs[0].textCard.title, /자료 확인/);
  assert.match(selected.outputs[0].textCard.description, /지금 할 일\n.*검색어별 비용/);
  assert.equal(selected.quickReplies[1].label, '확인 결과 남기기');
  const report = await press(selected.quickReplies[0]);
  assert.match(report.outputs[0].basicCard.thumbnail.imageUrl, /ad05-report\.png$/);
  const compare = await press(report.quickReplies[0]);
  assert.match(compare.outputs[0].basicCard.thumbnail.imageUrl, /ad05-compare\.png$/);
  const review = await press(compare.quickReplies[1]);
  assert.match(review.outputs[0].basicCard.thumbnail.imageUrl, /ad05-review\.png$/);
  assert.equal(review.quickReplies[1].label, '진행상태 남기기');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM cmo_chat_events').get().n, 0);
  await turn('진행상태 남기기');
  await turn('적용 기록');
  const applyDate = await turn('테스트에서 소재를 점검했어요.');
  const followup = await turn(applyDate.quickReplies[0].messageText);
  const confirm = (await turn(followup.quickReplies[0].messageText)).outputs[0].textCard.buttons[0];
  await press(confirm);
  await press(confirm);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM cmo_chat_events').get().n, 1);
  assert.match((await turn('진행 중')).outputs[0].simpleText.text, /테스트에서 소재/);
  assert.match((await turn('진행 중', {}, 'other')).outputs[0].simpleText.text, /아직 진행 중인 작업이 없/);
  const question = '테스트 원목 받침대의 광고 효율과 할 일을 같이 알려줘';
  const reply = await turn(question);
  assert.equal(reply.quickReplies[0].label, '오늘의 제안');
  await turn(question.replace('같이 ', '같이  '));
  await Promise.all(tasks);
  assert.equal(calls, 1);
  const answer = reply.outputs[0].simpleText.text;
  assert.match(answer, /최근 14일 광고비 16,800원/);
  assert.equal(answer.match(/16,800원/g).length, 1);
  assert.match((await turn('답변 확인',{},'other')).outputs[0].simpleText.text, /아직 접수한 데이터 질문이 없/);
  const previousCall = sql.prepare("INSERT INTO kakao_qa_jobs(id,actor_hash,day,created_at,status) SELECT ?,?,day,created_at,'done' FROM kakao_qa_jobs LIMIT 1");
  for (let i = 0; i < 7; i++) previousCall.run('used-' + i, 'another-dev-user');
  assert.match((await turn('안녕하세요!')).outputs[0].simpleText.text, /안녕하세요, 크모/);
  assert.match((await turn('최근 14일 광고비 얼마야?')).outputs[0].textCard.description, /최근 14일 광고비 16,800원/);
  assert.match((await turn('테스트 원목 받침대 최근 14일 광고 구매 전환 몇 건이야?')).outputs[0].textCard.description, /광고 구매 전환 0건/);
  assert.match((await turn('테스트 나무 수납함 광고비 얼마야?')).outputs[0].textCard.description, /광고비 미확인/);
  assert.match((await turn('최근 7일 광고비 얼마야?')).outputs[0].simpleText.text, /14일 단위/);
  const storeView = await turn('우리 가게 어떤것 같아');
  assert.match(storeView.outputs[0].simpleText.text, /직전 28일 140개에서 최근 28일 112개/);
  assert.match(storeView.outputs[0].simpleText.text, /늘어난 상품.*테스트 원목 찻상/);
  assert.match(storeView.outputs[0].simpleText.text, /먼저 테스트 원목 받침대/);
  assert.equal(storeView.quickReplies[0].extra.action_id, 'AD05');
  assert.match((await turn('왜?')).outputs[0].simpleText.text, /광고비 16,800원/);
  assert.match((await turn('그럼 뭐부터 할까?')).outputs[0].simpleText.text, /검색어별 비용·클릭·구매/);
  assert.match((await turn('첫 작업 보기')).outputs[0].textCard.title, /제외검색어 등록/);
  assert.match((await turn('왜?', {}, 'other')).outputs[0].simpleText.text, /어떤 상품이나 제안/);
  assert.match((await turn('테스트 원목 받침대 주문량')).outputs[0].textCard.description, /28개/);
  assert.match((await turn('그럼 그 상품 광고비')).outputs[0].textCard.description, /16,800원/);
  const decline = (await turn('우리 가게 주문이 왜 줄었어?')).outputs[0].simpleText.text;
  assert.match(decline, /전체 28개 줄었어요/);
  assert.match(decline, /합계 84개 감소.*다른 상품에서는 56개 늘었어요/);
  assert.match(decline, /나무 수납함  56 → 0개 \(−56개\)\n  .*품절·판매 중지·옵션 변경/);
  assert.match(decline, /원목 받침대  56 → 28개 \(−28개\)\n  .*광고 클릭·구매/);
  const selling = await turn('너가 봤을때 우리가게의 소구점은 뭐야?');
  assert.match(selling.outputs[0].simpleText.text, /소구점 후보는 원목·나무 소재와 쓰임새/);
  assert.match(selling.outputs[0].simpleText.text, /원목 찻상.*최근 28일 주문 84개/);
  assert.doesNotMatch(selling.outputs[0].simpleText.text, /140개|112개/);
  assert.match((await turn('요즘 뭐가 잘 팔려?')).outputs[0].simpleText.text, /원목 찻상.*84개/);
  assert.match((await turn('그럼 그 상품 재고 몇 개야?')).outputs[0].simpleText.text, /등록 재고 정보가 아직 수집되지 않았어요/);
  assert.equal(calls, 1);
  const afterEight = await turn('지출을 어떻게 줄일까요?');
  assert.match(afterEight.outputs[0].simpleText.text, /16,800원/);
  await Promise.all(tasks);
  assert.equal(calls, 2);
  const batch = await Promise.all([
    turn('동시 시험 첫 질문', {}, 'user-a'),
    turn('동시 시험 두번째 질문', {}, 'user-b'),
    turn('동시 시험 세번째 질문', {}, 'user-c'),
  ]);
  assert.ok(batch.every(result => result.quickReplies[0].label === '답변 확인'));
  const duplicate = await turn('동시 시험 첫 질문', {}, 'user-a');
  assert.equal(duplicate.quickReplies[0].extra.qa_id, batch[0].quickReplies[0].extra.qa_id);
  assert.match((await turn('동시 시험 추가 질문', {}, 'user-a')).outputs[0].simpleText.text, /앞 질문/);
  assert.match((await turn('동시 시험 네번째 질문', {}, 'user-d')).outputs[0].simpleText.text, /잠시 후/);
  assert.equal(calls, 5);
  releaseBatch();
  await Promise.all(tasks);
  const queued=[];
  let contentCalls=0;
  const contentEnv={...env,KAKAO_DEV_OWNER_MVP:'1',KAKAO_DEV_CONTENT_SAMPLE:'1',
    KAKAO_CONTENT_QUEUE:{async send(message){queued.push({body:message});}},
    async MODEL_FETCH(url,request){
      contentCalls++;
      assert.equal(url,'https://api.openai.com/v1/responses');
      assert.match(request.body,/테스트 원목 받침대/);
      const copy='테스트 원목 받침대';
      const post={title:'원목 받침대 소개',body:copy,hashtags:[],claims:[{text:copy,source_ref:'product_name',source_quote:copy}],warnings:[]};
      return Response.json({status:'completed',id:'test',model:'gpt-5-mini',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(post)}]}]});
    },
  };
  const callbackUrl='https://bot-api.kakao.com/v1/bots/BOT/callback/test';
  const callbacks=[];
  let callbackFailure=false;
  t.mock.method(globalThis,'fetch',async (url, options)=>{
    assert.equal(url,callbackUrl);
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'manual');
    callbacks.push(JSON.parse(options.body));
    if(callbackFailure){callbackFailure=false;throw Error('temporary network failure');}
    return Response.json({status:'SUCCESS'});
  });
  const say=(utterance,extra={},user='seller-dev',callback=callbackUrl)=>turn(utterance,extra,user,contentEnv,callback);
  const tapContent=entry=>say(entry.messageText,entry.extra);
  const products=await say('홍보글 만들기');
  const channels=await tapContent(products.outputs[0].listCard.items[0]);
  const write=channels.outputs[0].listCard.items[0];
  const unavailable=await say(write.messageText,write.extra,'seller-dev',null);
  assert.match(firstText(unavailable),/자동 답변을 보낼 수 없/);
  assert.equal(queued.length,0);
  const pending=await tapContent(write);
  const duplicateDraft=await tapContent(write);
  assert.equal(pending.useCallback,true);
  assert.equal(pending.template,undefined);
  assert.doesNotMatch(JSON.stringify(pending),/초안 확인/);
  assert.match(firstText(duplicateDraft),/이미 홍보글을 쓰고 있어요/);
  assert.equal(contentCalls,0);
  assert.equal(queued.length,1);
  await worker.queue({messages:[...queued,...queued]},contentEnv);
  assert.equal(contentCalls,1);
  assert.equal(callbacks.length,1);
  const result=validateKakaoResponse(callbacks[0]).template;
  assert.match(firstText(result),/개발용 예시 · 네이버 블로그/);
  assert.match(firstText(result),/테스트 원목 받침대/);
  assert.equal(result.quickReplies,undefined);
  // A failed transport retries only the callback, not the paid generation.
  sql.prepare("UPDATE kakao_content_jobs SET output=json_set(output,'$.delivery.status','failed') WHERE id=?").run(queued[0].body.id);
  callbackFailure=true;
  const retries=[];
  await worker.queue({messages:[{...queued[0],attempts:1,retry:options=>retries.push(options)}]},contentEnv);
  assert.deepEqual(retries,[{delaySeconds:3}]);
  assert.equal(contentCalls,1);
  await worker.queue({messages:[{...queued[0],attempts:2}]},contentEnv);
  assert.equal(contentCalls,1);
  assert.equal(callbacks.length,3);
  assert.equal(JSON.parse(sql.prepare('SELECT output FROM kakao_content_jobs WHERE id=?').get(queued[0].body.id).output).delivery.status,'sent');
  assert.match(firstText(await say('초안 확인',{id:queued[0].body.id},'another-seller')),/아직 작성한 초안이 없/);
  sql.close();
});

test('draft callbacks accept only allowlisted Kakao URLs for the authenticated bot',()=>{
 const get=(callbackUrl,params)=>kakaoDraftCallback({bot:{id:'BOT'},userRequest:{callbackUrl,params}},0);
 assert.deepEqual(get('https://bot-api.kakao.com/v1/bots/BOT/callback/123'),{
  url:'https://bot-api.kakao.com/v1/bots/BOT/callback/123',expiresAt:300_000,
 });
 for(const url of [
  'http://bot-api.kakao.com/v1/bots/BOT/callback/123',
  'https://bot-api.kakao.com:8080/v1/bots/BOT/callback/123',
  'https://bot-api.kakao.com/v1/bots/OTHER/callback/123',
  'https://bot-api.kakao.com.example.org/v1/bots/BOT/callback/123',
 ])assert.equal(get(url),null);
 assert.equal(get('https://bot-api.kakao.com/v1/bots/BOT/callback/123',{surface:'BuilderBotTest'}),null);
});

test('callback delivery distinguishes completion from rejection without retaining callback credentials',async()=>{
 const callback={url:'https://bot-api.kakao.com/v1/bots/BOT/callback/SECRET',expiresAt:Date.now()+300000};
 const payload={version:'2.0',template:{outputs:[{simpleText:{text:'완성글'}}]}};
 const rejected=await deliverDraftCallback(callback,'BOT',payload,async()=>Response.json({status:'FAIL',message:'Invalid json response from bot-skill.'},{status:400}));
 assert.equal(rejected.status,'failed');
 assert.equal(rejected.http_status,400);
 assert.equal(rejected.reason,'Invalid json response from bot-skill.');
 assert.equal(rejected.retryable,false);
 assert.doesNotMatch(JSON.stringify(rejected),/SECRET|bot-api/);
 const unknown=await deliverDraftCallback(callback,'BOT',payload,async()=>Response.json({status:'FAIL',message:callback.url},{status:400}));
 assert.equal(unknown.reason,undefined);
 assert.equal(await postDraftCallback(callback,'BOT',payload,async()=>Response.json({status:'SUCCESS'})),true);
 const redirect=await deliverDraftCallback(callback,'BOT',payload,async(url,options)=>{
  assert.equal(options.redirect,'manual');
  return new Response(null,{status:302,headers:{Location:'https://untrusted.example/'}});
 });
 assert.equal(redirect.status,'failed');
 assert.equal(redirect.http_status,302);
 assert.equal(redirect.retryable,false);
});

test('expired or network-failed callback does not masquerade as delivery',async()=>{
 const callback={url:'https://bot-api.kakao.com/v1/bots/BOT/callback/test',expiresAt:0};
 let sent=0;
 assert.equal((await deliverDraftCallback(callback,'BOT',{},async()=>{sent++;})).error_code,'INVALID_OR_EXPIRED_CALLBACK');
 assert.equal(sent,0);
 const result=await deliverDraftCallback({...callback,expiresAt:Date.now()+300000},'BOT',{},async()=>{throw Error('secret credentials');});
 assert.equal(result.error_code,'CALLBACK_NETWORK_ERROR');
 assert.equal(result.retryable,true);
 assert.doesNotMatch(JSON.stringify(result),/secret credentials/);
});
