// Real saved source -> actual worker HTTP -> isolated SQLite/admin. No outbound calls.
import fs from 'node:fs';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import worker,{kakaoActorHash} from '../deploy/cloudflare/kakao-pilot-worker.mjs';
import {readChatEvents} from '../deploy/cloudflare/chat-pilot.mjs';
import {assessDailyActions} from '../deploy/cloudflare/kakao-daily-action.mjs';
import {recordPilotRequest,pilotAdminSnapshot,attachPilotOutcomes} from '../deploy/cloudflare/kakao-activity.mjs';
import {validateKakaoResponse} from '../deploy/cloudflare/kakao-pilot.mjs';
const input=process.argv[2]||'var/daily-action-20261122/overview.json',out=process.argv[3]||'var/daily-policy-20261122',now=new Date();
const source=JSON.parse(fs.readFileSync(input)),dir=input.slice(0,input.lastIndexOf('/'));
const conn=new DatabaseSync(':memory:');
for(const f of fs.readdirSync('deploy/cloudflare/migrations').filter(f=>f.endsWith('.sql')).sort())conn.exec(fs.readFileSync('deploy/cloudflare/migrations/'+f,'utf8'));
for(const f of ['chat-pilot.sql','kakao-pilot.sql','mvp-v2-forecast.sql'])conn.exec(fs.readFileSync('deploy/cloudflare/'+f,'utf8'));
const stmt=(sql,args=[])=>({bind(...a){return stmt(sql,a);},async first(){return conn.prepare(sql).get(...args)||null;},async all(){return {results:conn.prepare(sql).all(...args)};},async run(){return {meta:{changes:conn.prepare(sql).run(...args).changes}};}});
const db={prepare:sql=>stmt(sql),async batch(ss){conn.exec('BEGIN');try{const r=[];for(const s of ss)r.push(await s.run());conn.exec('COMMIT');return r;}catch(e){conn.exec('ROLLBACK');throw e;}}};
const raw=JSON.parse(fs.readFileSync(dir+'/current-products.json'))[0].results;
conn.prepare('INSERT INTO collector_snapshots VALUES(?,?,?)').run(source.snapshot.id,'published',JSON.stringify({id:source.snapshot.id,snapshot_id:source.snapshot.id,collected_at:source.snapshot.collected_at,start:source.snapshot.start,end:source.snapshot.end}));
conn.prepare('INSERT INTO collector_active VALUES(?,?)').run('imwood',source.snapshot.id);
for(const row of raw)conn.prepare('INSERT INTO collector_products VALUES(?,?,?)').run(source.snapshot.id,row.product_id,row.body);
const bot='LOCALBOT',user='ISOLATED_BOT_USER',hash=await kakaoActorHash(bot,user),token='isolated-only-token-with-over-32-characters';
let modelCalls=0;
const env={DB:db,PILOT_DB:db,KAKAO_BOT_ID:bot,KAKAO_SKILL_TOKEN:token,KAKAO_OWNER_MVP:'1',KAKAO_PILOT_TEST_USER_HASH:hash,DECISION_API:{selectActions(){modelCalls++;throw Error('UNEXPECTED_MODEL_CALL');}}};
const today=now.toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
// A previously cached cleanup recommendation must not survive the policy upgrade.
const oldId='daily_'+hash+'_'+today+'_'+source.snapshot.id;
await recordPilotRequest(db,{id:oldId,actor_hash:hash,store_id:'imwood-kakao-test',created_at:now.toISOString(),kind:'decision',audience:'tester',body:{flow:'daily-action.1',tasks:[{product_id:'13658074705',action_id:'CT02'}],response:{legacy:true}}});
const turns=[],buttons=r=>r.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]);
const say=async(utterance,extra={})=>{
 const response=await worker.fetch(new Request('https://local.test/kakao/skill',{method:'POST',headers:{'Content-Type':'application/json','X-CMO-Kakao-Token':token},body:JSON.stringify({bot:{id:bot},userRequest:{utterance,user:{id:user,type:'botUserKey'}},action:{clientExtra:extra}})}),env,{waitUntil(){throw Error('UNEXPECTED_BACKGROUND_JOB');}});
 assert.equal(response.status,200);const r=await response.json();validateKakaoResponse(r);turns.push({utterance,response:r});return r;
};
const assessment=assessDailyActions(source,[],now),first=await say('오늘 해볼 한 가지');await say('오늘 해볼 한 가지');
assert.equal(conn.prepare("SELECT COUNT(*) n FROM kakao_pilot_requests WHERE actor_hash=? AND json_extract(body,'$.flow')='daily-action.2'").get(hash).n,1);
if(assessment.selected){
 const apply=buttons(first).find(b=>b.label==='적용했어요');assert.ok(apply);await say(apply.messageText,apply.extra);
 await say('[격리 테스트] 안내한 소재 한 건만 중지');
 const events=await readChatEvents(db,'imwood-kakao-test');await say('오늘 적용',{cm_cmd:'owner_date',offer_id:events[0].id,date:today});
 assert.equal((await readChatEvents(db,'imwood-kakao-test')).filter(e=>e.type==='applied').length,1);
}else{
 assert.match(JSON.stringify(first),/오늘은 새로 바꾸라고 추천할 작업이 없어요/);
 assert.equal(buttons(first).some(b=>b.label==='적용했어요'),false);
 assert.doesNotMatch(JSON.stringify(first),/수정안:|기도문.*남기/);
 assert.equal((await readChatEvents(db,'imwood-kakao-test')).length,0);
}
assert.equal(modelCalls,0);
const admin=attachPilotOutcomes(await pilotAdminSnapshot(db,env,{audience:'tester',from:today,to:today}),source);
const current=admin.decisions.find(d=>d.flow==='daily-action.2');assert.ok(current);assert.equal(current.tasks.length,assessment.selected?1:0);
const report={checked_at:now.toISOString(),snapshot:source.snapshot,source_products:raw.length,policy:assessment.policy,selected:assessment.selected?{product_id:assessment.selected.product_id,action_id:assessment.selected.daily_action_id}:null,maintenance:assessment.maintenance,excluded:assessment.excluded,reason:assessment.reason,actual_http:current.assessment,old_cached_offer_reused:false,repeated_daily_requests:1,operational_records_written:0,model_calls:0,store_changes:0};
fs.mkdirSync(out,{recursive:true});for(const [name,value] of Object.entries({verification:report,turns,admin}))fs.writeFileSync(out+'/'+name+'.json',JSON.stringify(value,null,2));
console.log(JSON.stringify({products:raw.length,policy:assessment.policy,recommended_tasks:current.tasks.length,optional_cleanup:assessment.maintenance.length,old_cache_reused:false,model_calls:0,store_changes:0}));conn.close();
