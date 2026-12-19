import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {DatabaseSync} from 'node:sqlite';
import {kakaoTurn,validateKakaoResponse,kakaoDraftReply} from '../kakao-pilot.mjs';
import worker,{saveKakaoTurn} from '../kakao-pilot-worker.mjs';
import {pilotAdminSnapshot} from '../kakao-activity.mjs';
function database(){const c=new DatabaseSync(':memory:');for(const file of ['chat-pilot.sql','kakao-pilot.sql'])c.exec(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'));
 const stmt=(sql,args=[])=>({bind:(...a)=>stmt(sql,a),async all(){return {results:c.prepare(sql).all(...args)};},async first(){return c.prepare(sql).get(...args)||null;},async run(){return {meta:{changes:c.prepare(sql).run(...args).changes}};}});
 return {c,prepare:sql=>stmt(sql),async batch(items){c.exec('BEGIN');try{const r=[];for(const s of items)r.push(await s.run());c.exec('COMMIT');return r;}catch(e){c.exec('ROLLBACK');throw e;}}};}
const now=new Date('2026-11-21T03:00:00Z'),overview={store:{id:'imwood'},snapshot:{id:'SNAP',end:'2026-11-20'},top3:[]};
const buttons=response=>response.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]);
function harness({events=[],drafts}={}){const db=database();let state={},version=0,clock=now,last;
 db.c.prepare('INSERT INTO kakao_pilot_sessions VALUES(?,?,?,?)').run('SELLER',0,'{}',now.toISOString());
 return {db,get state(){return state;},get last(){return last;},setClock(date){clock=date;},async say(utterance,extra={}){last=await kakaoTurn({payload:{userRequest:{utterance},action:{clientExtra:extra}},session:state,overview,events,drafts,ownerPilot:true,now:clock});validateKakaoResponse(last.response);assert.equal(await saveKakaoTurn(db,'SELLER',version++,last,{audience:'seller',store_id:'imwood'}),true);state=last.session;return last.response;},async tap(b){assert.ok(b);return this.say(b.messageText,b.extra);}};
}
async function write(h,message){const topics=await h.say('피드백 남기기');await h.tap(buttons(topics).find(b=>b.extra.topic==='experience'));return h.say(message);}
test('menu exposes feedback; free text is previewed before saving and admin can read it separately',async()=>{
 const h=harness();assert.ok(buttons(await h.say('메뉴')).some(b=>b.label==='피드백 남기기'));
 const preview=await write(h,'어느 메뉴로 돌아가야 하는지 헷갈려요.');assert.equal(h.db.c.prepare('SELECT COUNT(*) n FROM kakao_seller_feedback').get().n,0);
 assert.match(JSON.stringify(preview),/어느 메뉴로 돌아가야/);const save=buttons(preview).find(b=>b.label==='의견 보내기');await h.tap(save);await h.tap(save);
 assert.equal(h.db.c.prepare('SELECT COUNT(*) n FROM kakao_seller_feedback').get().n,1);assert.equal(h.db.c.prepare('SELECT COUNT(*) n FROM cmo_chat_events').get().n,0);
 const admin=await pilotAdminSnapshot(h.db,{KAKAO_PILOT_USER_HASH:'SELLER',KAKAO_PILOT_TEST_USER_HASH:'TESTER'},{from:'2026-11-21',to:'2026-11-21',audience:'seller'});
 assert.equal(admin.feedback[0].message,'어느 메뉴로 돌아가야 하는지 헷갈려요.');assert.equal(admin.counts.feedback,1);assert.equal(admin.counts.applied,0);assert.equal(admin.counts.posted,0);assert.ok(!JSON.stringify(admin).includes('SELLER'));
 assert.equal((await pilotAdminSnapshot(h.db,{KAKAO_PILOT_USER_HASH:'SELLER'},{from:'2026-11-21',to:'2026-11-21',audience:'tester'})).feedback.length,0);
});
test('cancel, edit, expiry and navigation never store an unconfirmed opinion',async()=>{
 const h=harness();let preview=await write(h,'처음 쓴 내용');await h.tap(buttons(preview).find(b=>b.label==='다시 쓰기'));preview=await h.say('수정한 내용');await h.tap(buttons(preview).find(b=>b.label==='취소'));
 assert.equal(h.state.seller_feedback,undefined);assert.equal(h.db.c.prepare('SELECT COUNT(*) n FROM kakao_seller_feedback').get().n,0);
 preview=await write(h,'작성 중인 내용');h.setClock(new Date(now.getTime()+21*60000));assert.match(JSON.stringify(await h.tap(buttons(preview).find(b=>b.label==='의견 보내기'))),/시간이 지나/);
 assert.equal(h.db.c.prepare('SELECT COUNT(*) n FROM kakao_seller_feedback').get().n,0);
 await h.say('피드백');await h.say('메뉴');assert.equal(h.state.seller_feedback,undefined);
});
test('long Korean text is preserved within valid Kakao outputs; excess input is rejected',async()=>{
 const h=harness();await h.say('피드백');await h.tap(buttons(await h.say('피드백')).find(b=>b.extra.topic==='experience'));
 assert.match(JSON.stringify(await h.say('가'.repeat(1001))),/1,000자를 넘었/);
 const message='가'.repeat(1000),preview=await h.say(message);validateKakaoResponse(preview);assert.ok(preview.template.outputs.length<=3);await h.tap(buttons(preview).find(b=>b.label==='의견 보내기'));
 assert.equal(JSON.parse(h.db.c.prepare('SELECT body FROM kakao_seller_feedback').get().body).message,message);
});
test('feedback buttons bind only to owned offers or drafts and keep original recommendation context',async()=>{
 const offer={pilot:'imwood-owner-v1',store_id:'imwood',type:'offered',id:'O1',product_id:'P1',product_name:'원목 십자가',action_id:'AD02',action:{name:'일예산 감액'},snapshot_id:'ORIGINAL',recommendation_request_id:'R1'};
 const h=harness({events:[offer],drafts:{get:async id=>id==='JOB'?{id,product_id:'P1',channel:'blog',output:JSON.stringify({generation_id:'G1',result:{title:'제공한 글'}})}:null}});
 await h.say('피드백 남기기',{cm_cmd:'owner_feedback',offer_id:'O1'});const preview=await h.say('예산 변경 범위를 더 설명해 주세요.');await h.tap(buttons(preview).find(b=>b.label==='의견 보내기'));
 const saved=JSON.parse(h.db.c.prepare('SELECT body FROM kakao_seller_feedback').get().body);assert.equal(saved.context.offer_id,'O1');assert.equal(saved.context.snapshot_id,'ORIGINAL');assert.equal(saved.context.recommendation_request_id,'R1');
 assert.match(JSON.stringify(await h.say('피드백 남기기',{cm_cmd:'owner_feedback',offer_id:'FOREIGN'})),/다시 열고/);
 assert.match(JSON.stringify(await h.say('피드백 남기기',{cm_cmd:'owner_feedback',job_id:'FOREIGN'})),/본인의 완성글/);
 await h.say('피드백 남기기',{cm_cmd:'owner_feedback',job_id:'JOB'});assert.equal(h.state.seller_feedback.context.generation_id,'G1');assert.equal(h.state.seller_feedback.topic,'content');
 const draft=kakaoDraftReply({id:'JOB',channel:'blog',status:'done',output:JSON.stringify({result:{body:'완성한 글'}})});assert.ok(buttons(draft).some(b=>b.label==='피드백 남기기'&&b.extra.job_id==='JOB'));
});
test('session version mismatch cannot leave an orphan feedback record',async()=>{
 const h=harness(),db=h.db,f={id:'STALE',created_at:now.toISOString(),topic:'experience',message:'stale'};
 await h.say('메뉴');assert.equal(await saveKakaoTurn(db,'SELLER',0,{session:{},feedback:f},{audience:'seller',store_id:'imwood'}),false);
 assert.equal(db.c.prepare('SELECT COUNT(*) n FROM kakao_seller_feedback').get().n,0);
 await assert.rejects(saveKakaoTurn(db,'SELLER',1,{session:{},feedback:f}),/FEEDBACK_SCOPE/);
});
test('worker routes an opinion through the feedback flow without invoking QA or a model',async()=>{
 const db=database(),token='test-feedback-token-at-least-32-characters',env={KAKAO_SKILL_TOKEN:token,KAKAO_BOT_ID:'BOT',KAKAO_DEV_PILOT:'1',KAKAO_DEV_OWNER_MVP:'1',DEV_DB:db};
 const say=async(utterance,extra={})=>{const r=await worker.fetch(new Request('https://test/kakao/skill',{method:'POST',headers:{'X-CMO-Kakao-Token':token},body:JSON.stringify({bot:{id:'BOT'},userRequest:{user:{id:'feedback-tester',type:'botUserKey'},utterance},action:{clientExtra:extra}})}),env,{});assert.equal(r.status,200);const answer=await r.json();validateKakaoResponse(answer);return answer;};
 const categories=await say('피드백 남기기');const b=buttons(categories).find(b=>b.extra.topic==='content');await say(b.messageText,b.extra);
 const preview=await say('홍보글 첫 문장이 상품 사양만 나열해서 아쉬워요.');const send=buttons(preview).find(b=>b.label==='의견 보내기');assert.ok(send);await say(send.messageText,send.extra);
 assert.equal(db.c.prepare('SELECT COUNT(*) n FROM kakao_seller_feedback').get().n,1);assert.equal(db.c.prepare('SELECT COUNT(*) n FROM kakao_qa_jobs').get().n,0);
});
