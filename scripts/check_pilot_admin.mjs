// Replays archived real inputs in isolated SQLite. Never sends model, store or chat requests.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';import api from '../deploy/cloudflare/api.mjs';import {Store} from '../deploy/cloudflare/storage.mjs';
import {kakaoTurn,validateKakaoResponse} from '../deploy/cloudflare/kakao-pilot.mjs';import {saveKakaoTurn} from '../deploy/cloudflare/kakao-pilot-worker.mjs';
import {requestStoreJevOverview} from '../deploy/cloudflare/kakao-decision.mjs';import {recordPilotRequest,markPilotDelivery,pilotAdminSnapshot,attachPilotOutcomes} from '../deploy/cloudflare/kakao-activity.mjs';
import {briefTasks,briefTaskCandidates,storeBrief} from '../deploy/cloudflare/kakao-store-brief.mjs';import {kakaoDrafts,runKakaoDraft} from '../deploy/cloudflare/kakao-content.mjs';import {readChatEvents} from '../deploy/cloudflare/chat-pilot.mjs';
import {publicRedirect,trackingSummary} from '../deploy/cloudflare/tracking.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),arg=(flag,defaultValue)=>process.argv.includes(flag)?process.argv[process.argv.indexOf(flag)+1]:defaultValue;
const dir=path.join(root,arg('--output','var/pilot-admin-20261121'));
const read=p=>JSON.parse(fs.readFileSync(path.join(root,p)));
const source=read(arg('--overview','var/pilot-admin-20261121/overview.json'));
const results=read(arg('--selections','var/kakao-decision-20261121/rpc-results.json'));
const generated=read(arg('--generation','var/content-price-20261121/live-generation.json'));
const c=new DatabaseSync(':memory:');c.exec('PRAGMA foreign_keys=ON');
for(const f of fs.readdirSync(path.join(root,'deploy/cloudflare/migrations')).filter(f=>f.endsWith('.sql')).sort())c.exec(fs.readFileSync(path.join(root,'deploy/cloudflare/migrations',f),'utf8'));
for(const f of ['chat-pilot.sql','kakao-pilot.sql'])c.exec(fs.readFileSync(path.join(root,'deploy/cloudflare',f),'utf8'));
const stmt=(sql,args=[])=>({bind:(...a)=>stmt(sql,a),async all(){return {results:c.prepare(sql).all(...args)};},async first(){return c.prepare(sql).get(...args)||null;},async run(){return {meta:{changes:c.prepare(sql).run(...args).changes}};}});
const db={prepare:sql=>stmt(sql),async batch(items){c.exec('BEGIN');try{const rows=[];for(const s of items)rows.push(await s.run());c.exec('COMMIT');return rows;}catch(e){c.exec('ROLLBACK');throw e;}}};
const modelEnv={DB:db,CMO_PUBLIC_ORIGIN:'https://test.invalid',CMO_TRACKING_SECRET:'isolated-local-only-not-production-123456',ASSETS:{async fetch(value){const file=path.join(root,'deploy/cloudflare/.cloud-data',new URL(value).pathname);return fs.existsSync(file)?new Response(fs.readFileSync(file),{headers:{'Content-Type':'application/json'}}):new Response('',{status:404});}}};
const actor='LOCAL_TESTER',now=new Date(),today=now.toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),requestId='request_'+crypto.randomUUID();
const selected=await requestStoreJevOverview(source,{selectActions:async({product_id})=>{const r=results.find(r=>r.product_id===product_id);if(!r)throw Error('NO_ARCHIVED_RESULT');return r;}});
const view={...selected,recommendation_request_id:requestId};let session={},version=0,events=[];const turns=[];
c.prepare('INSERT INTO kakao_pilot_sessions VALUES(?,?,?,?)').run(actor,0,'{}',now.toISOString());
let drafts;
const say=async(utterance,extra={})=>{
 const turn=await kakaoTurn({payload:{userRequest:{utterance},action:{clientExtra:extra}},session,overview:view,events,ownerPilot:true,drafts,now});
 validateKakaoResponse(turn.response);assert.equal(await saveKakaoTurn(db,actor,version++,turn),true);session=turn.session;events=await readChatEvents(db,view.store.id);turns.push({utterance,response:turn.response});return turn;
};
const briefing=await say('가게 현황·추천 작업');assert.match(JSON.stringify(briefing.response),/114개에서 171개/);
await recordPilotRequest(db,{id:requestId,actor_hash:actor,store_id:view.store.id,kind:'decision',audience:'tester',created_at:now.toISOString(),body:{flow:'store-brief.v2',snapshot:view.snapshot,summary:storeBrief(view),tasks:briefTasks(view),candidate_tasks:briefTaskCandidates(view),response:briefing.response}});await markPilotDelivery(db,requestId,'returned');
const items=briefing.response.template.outputs[1].listCard.items;
for(const item of items){await say(item.messageText,item.extra);const offer=events.at(-1);await say('작업 방법');
 if(offer.can_record){await say('적용했어요');await say('[격리 DB 연결 검증용] '+offer.action.plan.record);await say('오늘 적용');}
 else{await say('확인했어요');await say('[격리 DB 연결 검증용] 확인 내용을 기록');}}
// Reuse one completed real draft; no fresh generation or live publication.
const g=structuredClone(generated),jobId=crypto.randomUUID(),versionId=g.current_version_id;
c.prepare('INSERT OR IGNORE INTO contexts VALUES(?,?)').run(g.context_id,JSON.stringify({context_id:g.context_id,product:{product_id:g.product_id,name:g.input.facts.product_name},created_at:g.created_at}));
c.prepare('INSERT INTO content_generations VALUES(?,?,?,?,?,?,?)').run(g.id,g.store_id,g.product_id,g.context_id,g.revision,'kakao-content-'+jobId,JSON.stringify(g));
c.prepare('INSERT INTO content_draft_versions VALUES(?,?,?,?,?)').run(versionId,g.id,null,'version-'+jobId,JSON.stringify({id:versionId,generation_id:g.id,parent_version_id:null,author_type:'model',created_at:g.created_at,output:g.result,validation:g.validation}));
const link=g.input.tracking;assert.ok(link?.link_id);
c.prepare('INSERT INTO tracking_links(link_id,generation_id,store_id,product_id,channel,destination_url,created_at) VALUES(?,?,?,?,?,?,?)').run(link.link_id,g.id,g.store_id,g.product_id,g.input.brief.channel,link.destination_url,link.created_at);
const localService={fetch:async(url,options)=>api.fetch(new Request(url,options),modelEnv)};
drafts=kakaoDrafts(db,{async send(){}},actor,{url:'local-only'}, {audience:'tester',store_id:view.store.id,snapshot:view.snapshot,contentApi:localService});
await drafts.start({id:jobId,product_id:g.product_id,channel:g.input.brief.channel});
await runKakaoDraft(db,jobId,async()=>g);
await markPilotDelivery(db,'content_'+jobId,'returned');
const redirectRequest=new Request('https://test.invalid/r/'+link.link_id,{headers:{'User-Agent':'Mozilla/5.0 Safari/605.1.15','CF-Connecting-IP':'192.0.2.33'}});
await publicRedirect(new Store(db),modelEnv,redirectRequest,link.link_id);
await say('게시했어요',{cm_cmd:'content_posted',id:jobId});await say('오늘 게시',{cm_cmd:'content_post_date',id:jobId,date:today});
await publicRedirect(new Store(db),modelEnv,redirectRequest,link.link_id);await publicRedirect(new Store(db),modelEnv,redirectRequest,link.link_id);
await say('홍보글 기록',{cm_cmd:'content_records'});
const admin=attachPilotOutcomes(await pilotAdminSnapshot(db,{KAKAO_PILOT_TEST_USER_HASH:actor},{from:today,to:today,audience:'tester'}),view);
const tracking=await trackingSummary(new Store(db));assert.equal(tracking.items.length,1);assert.equal(tracking.items[0].clicks,1);assert.equal(tracking.items[0].repeats,1);
assert.equal(admin.counts.requests,1);assert.equal(admin.counts.tasks,3);assert.equal(admin.counts.applied,2);assert.equal(admin.counts.unanswered,0);assert.equal(admin.counts.posted,1);
assert.ok(admin.decisions[0].tasks.filter(t=>t.status==='applied').every(t=>t.outcomes[0].status==='waiting'));
fs.mkdirSync(dir,{recursive:true});
const report={checked_at:now.toISOString(),scope:'Isolated SQLite replay of real Imwood snapshot, saved Jev results and completed Sol draft. No operational records or store changes.',snapshot:view.snapshot,
 model_calls:0,real_store_changes:0,counts:admin.counts,qualified_clicks:tracking.items[0].clicks,repeats:tracking.items[0].repeats,foreign_key_violations:c.prepare('PRAGMA foreign_key_check').all().length};
assert.equal(report.foreign_key_violations,0);
fs.writeFileSync(path.join(dir,'integration-report.json'),JSON.stringify(report,null,2));fs.writeFileSync(path.join(dir,'integration-turns.json'),JSON.stringify(turns,null,2));fs.writeFileSync(path.join(dir,'integration-admin.json'),JSON.stringify(admin,null,2));
console.log(JSON.stringify(report));c.close();
