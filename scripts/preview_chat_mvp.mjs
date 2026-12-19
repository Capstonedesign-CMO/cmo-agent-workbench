// Local pilot: saved real collection snapshot, local-only seller event file.
// No model calls, store writes, paid requests or automatic messaging.
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {buildMvpV2} from '../deploy/cloudflare/mvp-v2.mjs';
import {Store} from '../deploy/cloudflare/storage.mjs';
import {contentRoute} from '../deploy/cloudflare/content.mjs';
import {trackingRoute} from '../deploy/cloudflare/tracking.mjs';
import {labDashboard} from '../deploy/cloudflare/lab.mjs';
import {prepareChatEvent,chatFollowups,chatMetrics,ChatError,ownerPilotResults} from '../deploy/cloudflare/chat-pilot.mjs';
import {kakaoCommand,kakaoTurn,validateKakaoResponse} from '../deploy/cloudflare/kakao-pilot.mjs';
import {isGuideImage} from '../deploy/cloudflare/kakao-guides.mjs';
import {answerKakaoDirect} from '../deploy/cloudflare/kakao-qa.mjs';
import {contentBody} from '../deploy/cloudflare/kakao-content.mjs';
const ownerPilot=process.env.CMO_KAKAO_OWNER_MVP==='1';
const R=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),W=path.join(R,'src/cmo_context/web'),port=Number(process.env.CMO_CHAT_PORT||8801),folder=path.resolve(process.env.CMO_CHAT_DATA_DIR||path.join(R,ownerPilot?'var/chat-owner-preview':'var/chat-pilot'));
await fs.mkdir(folder,{recursive:true});const eventFile=path.join(folder,'events.json'),kakaoFile=path.join(folder,'kakao-session.json'),feedbackFile=path.join(folder,'seller-feedback.json');
const previewOrigin='https://cmo-preview.invalid';
const cloud=path.join(R,'deploy/cloudflare');
const read=async f=>JSON.parse(await fs.readFile(path.join(R,'var/mvp-v2',f+'.json'),'utf8'));
const previewStore={store_id:'imwood',name:'아임우드',store_url:'https://smartstore.naver.com/imwood',brand_profile_json:{}};
let previewContent;
async function contentDb(){
 const files=(await fs.readdir(path.join(cloud,'migrations'))).filter(f=>f.endsWith('.sql')).sort();
 const migrations=await Promise.all(files.map(f=>fs.readFile(path.join(cloud,'migrations',f),'utf8')));
 const db=new DatabaseSync(':memory:');
 db.exec('PRAGMA foreign_keys=ON');
 for(const sql of migrations)db.exec(sql);
 function statement(sql,args=[]){
  const run=()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}});
  return {bind:(...v)=>statement(sql,v),all:async()=>({results:db.prepare(sql).all(...args)}),run};
 }
 return new Store({prepare:statement,batch:async items=>{
  db.exec('BEGIN');
  try{const results=items.map(s=>s.run());db.exec('COMMIT');return results;}
  catch(e){db.exec('ROLLBACK');throw e;}
 }});
}
async function draftPreview(route,method,input){
 const [db,data,policy,catalog]=await (previewContent??=Promise.all([
  contentDb(),fs.readFile(path.join(cloud,'.cloud-data/content-schema.json'),'utf8').then(json=>({content_schema:JSON.parse(json)})),
  fs.readFile(path.join(cloud,'.cloud-data/content-policy.json'),'utf8').then(JSON.parse),
  read('records'),
 ]));
 const env={CMO_LLM_PROVIDER:'mock',CMO_PUBLIC_ORIGIN:previewOrigin,CMO_TRACKING_SECRET:'local-preview-only-tracking-secret'};
 const parts=(route==='/content/pilot/generations'?'/content/generations':route).split('/').filter(Boolean);
 if(parts[0]==='tracking')return trackingRoute(db,parts,method,input);
 if(route==='/mvp/lab')return labDashboard(db,null);
 const resolve=async pid=>{
  const record=catalog.find(item=>item.product_id===pid);
  return record?{snapshot_id:(await read('catalog')).snapshot_id,product:record.product}:null;
 };
 return contentRoute(db,data,env,parts,method,input,resolve,previewStore,policy);
}
async function overview(options={}){
 if(process.env.CMO_CHAT_OVERVIEW_FILE){
  const v=JSON.parse(await fs.readFile(path.resolve(process.env.CMO_CHAT_OVERVIEW_FILE),'utf8'));
  if(!v.snapshot?.id||!v.store?.id||!Array.isArray(v.top3))throw Error('INVALID_PREVIEW_OVERVIEW');
  return {...v,recommendation_request_id:'local_preview_'+v.snapshot.id,qa_products:v.qa_products||v.top3};
 }
 const catalog=await read('catalog'),records=await read('records');try{const bundle=JSON.parse(await fs.readFile(path.join(R,'var/mvp-v2/forecast/bundle.json'),'utf8'));if(bundle.snapshot_id===catalog.snapshot_id)for(const r of records)r.prophet_forecast=bundle.records.find(x=>x.product_id===r.product.product_id);}catch(e){if(e.code!=='ENOENT')throw e;}return buildMvpV2(catalog,records,options);
}
async function events(){try{return JSON.parse(await fs.readFile(eventFile,'utf8'));}catch(e){if(e.code==='ENOENT')return [];throw e;}}
const draftJobs=new Map();
const drafts={
 async start(selection){
  if(draftJobs.has(selection.id))return draftJobs.get(selection.id);
  const job={...selection,status:'queued'};
  draftJobs.set(job.id,job);
  try{
   const result=await draftPreview('/content/pilot/generations','POST',contentBody(job));
   job.status=result.status==='completed'?'done':'failed';
   if(job.status==='done')job.output=JSON.stringify({result:result.result,sample:true});
  }catch{job.status='failed';}
  return job;
 },
 async get(id){return id===undefined?[...draftJobs.values()].at(-1):draftJobs.get(id);},
};
let queue=Promise.resolve();
const server=http.createServer(async(req,res)=>{
 const host='http://127.0.0.1:'+port,u=new URL(req.url,host),send=(s,b,type='application/json; charset=utf-8')=>{res.writeHead(s,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(typeof b==='string'||Buffer.isBuffer(b)?b:JSON.stringify(b));};
 try{
  if(req.method==='POST'){
   if(req.headers.origin!==host)return send(403,{detail:'같은 로컬 화면에서만 기록할 수 있어요.'});
   if(!req.headers['content-type']?.startsWith('application/json'))return send(415,{detail:'JSON 요청만 지원합니다.'});
   const contentRequest=ownerPilot&&(/^\/content\/(preview|generations)(\/|$)/.test(u.pathname)||u.pathname==='/content/pilot/generations');
   if(!contentRequest&&!['/mvp-v2/chat/events','/kakao/skill'].includes(u.pathname))return send(405,{});
   let body='',length=0;for await(const chunk of req){length+=chunk.length;if(length>12000)return send(413,{detail:'기록 크기 제한 초과'});body+=chunk;}
   let input;try{input=JSON.parse(body);}catch{return send(400,{detail:'JSON 형식을 확인해 주세요.'});}
   if(contentRequest)return send(200,await draftPreview(u.pathname,req.method,input));
   if(u.pathname==='/kakao/skill'){
    if(input.bot?.id!=='local-kakao-pilot'||input.userRequest?.user?.id!=='local-pilot-owner')return send(403,{detail:'미리보기용 봇·사용자만 허용합니다.'});
    const work=queue.then(async()=>{
     const o=await overview({includeQaProducts:true,includePilotObservations:ownerPilot}),all=await events();let session={};try{session=JSON.parse(await fs.readFile(kakaoFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
     if(!session.draft&&!session.owner_draft&&!session.seller_feedback&&!(session.content_search_until>Date.now())&&!kakaoCommand(input,ownerPilot)&&typeof input.userRequest?.utterance==='string'){
      const direct=answerKakaoDirect(input.userRequest.utterance,o,session);
      if(direct.response){
       if(direct.remember){
        session.qa_context={snapshot_id:o.snapshot.id,product_id:direct.productId??null,at:Date.now()};
        await fs.writeFile(kakaoFile+'.tmp',JSON.stringify(session,null,2),{mode:0o600});
        await fs.rename(kakaoFile+'.tmp',kakaoFile);
       }
       return validateKakaoResponse(direct.response);
      }
     }
     const turn=await kakaoTurn({payload:input,session,overview:o,events:all.filter(e=>e.store_id===o.store.id),guideOrigin:host,ownerPilot,publicOrigin:ownerPilot?previewOrigin:undefined,drafts:ownerPilot?drafts:undefined});
     if(turn.feedback){let entries=[];try{entries=JSON.parse(await fs.readFile(feedbackFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}if(!entries.some(e=>e.id===turn.feedback.id)){entries.push({...turn.feedback,store_id:o.store.id,audience:'development'});await fs.writeFile(feedbackFile+'.tmp',JSON.stringify(entries,null,2),{mode:0o600});await fs.rename(feedbackFile+'.tmp',feedbackFile);}}
     if(turn.event&&!all.some(e=>e.id===turn.event.id)){all.push({...turn.event,transport:'kakao_skill_preview'});await fs.writeFile(eventFile+'.tmp',JSON.stringify(all,null,2),{mode:0o600});await fs.rename(eventFile+'.tmp',eventFile);}
     await fs.writeFile(kakaoFile+'.tmp',JSON.stringify(turn.session,null,2),{mode:0o600});await fs.rename(kakaoFile+'.tmp',kakaoFile);return turn.response;
    });queue=work.catch(()=>{});return send(200,await work);
   }
   const work=queue.then(async()=>{const o=await overview(),list=(await events()).filter(e=>e.store_id===o.store.id),event=await prepareChatEvent(input,o,list);if(!list.some(e=>e.id===event.id)){const all=await events();all.push(event);const temp=eventFile+'.tmp';await fs.writeFile(temp,JSON.stringify(all,null,2),{mode:0o600});await fs.rename(temp,eventFile);}return event;});queue=work.catch(()=>{});return send(200,{event:await work,storage:'local_server'});
  }
  if(req.method!=='GET')return send(405,{});
  if(ownerPilot&&u.pathname==='/mvp/catalog')return send(200,await read('catalog'));
  if(ownerPilot&&u.pathname==='/service/profile')return send(200,previewStore);
  if(ownerPilot&&u.pathname==='/health')return send(200,{llm_provider:'mock'});
  if(ownerPilot&&u.pathname==='/mvp/records')return send(200,{generations:[],decisions:[],executions:[]});
  if(ownerPilot&&(['/mvp/lab','/tracking','/content/settings'].includes(u.pathname)||/^\/content\/generations(\/|$)/.test(u.pathname)))
   return send(200,await draftPreview(u.pathname,req.method));
  if(isGuideImage(u.href)&&u.origin===host){
   const file=path.join(R,'deploy/cloudflare/kakao-assets',u.pathname.slice(1));
   return send(200,await fs.readFile(file),'image/png');
  }
  if(u.pathname==='/mvp-v2/overview')return send(200,await overview());
  if(u.pathname==='/kakao/preview/meta'){const o=await overview();return send(200,{store:o.store,snapshot:o.snapshot,source_mode:'local_snapshot',owner_pilot:ownerPilot,kakao_channel_connected:false,transport:'Skill v2.0 local preview'});}
  if(u.pathname==='/kakao/preview/pilot-results'&&ownerPilot){const o=await overview({includePilotObservations:true}),list=(await events()).filter(e=>e.store_id===o.store.id);return send(200,{...ownerPilotResults(list,o),source_mode:'local_snapshot'});}
  if(u.pathname==='/mvp-v2/chat/events'){const o=await overview(),list=(await events()).filter(e=>e.store_id===o.store.id&&!e.pilot);return send(200,{events:list,followups:chatFollowups(list,o),metrics:chatMetrics(list),snapshot_id:o.snapshot.id,storage:'local_server',source_mode:'local_snapshot'});}
  if(u.pathname==='/mvp-v2/compare'){const o=await overview();return send(200,{status:'not_started',provider:u.searchParams.get('provider'),product_id:u.searchParams.get('product_id'),snapshot_id:o.snapshot.id});}
  const routes={'/':'chat-mvp/index.html','/chat-mvp':'chat-mvp/index.html','/kakao-mvp':'kakao-mvp/index.html','/mvp-v2':'mvp-v2/index.html',...(ownerPilot?{'/mvp':'mvp/index.html'}:{})};
  const relative=routes[u.pathname]||(u.pathname.startsWith('/workbench-assets/')?decodeURIComponent(u.pathname.slice('/workbench-assets/'.length)):null);
  if(!relative)return send(404,{detail:'로컬 미리보기에서는 채팅 MVP와 MVP ver2만 제공합니다.'});
  const target=path.resolve(W,relative);if(!target.startsWith(W+path.sep))return send(404,{});
  const ext=path.extname(target),mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.js':'text/javascript; charset=utf-8'}[ext];if(!mime)return send(404,{});
  return send(200,await fs.readFile(target),mime);
 }catch(e){if(e instanceof ChatError||e.status)return send(e.status,{detail:e.message});if(e.code==='ENOENT')return send(404,{detail:'수집본이나 파일을 찾을 수 없어요. var/mvp-v2 자료를 확인해 주세요.'});console.error('CHAT_PREVIEW_FAILED',e.name);return send(503,{detail:'자료를 읽거나 기록하지 못했어요. 저장 상태를 확인해 주세요.'});}
});
server.listen(port,'127.0.0.1',()=>console.log(JSON.stringify({url:'http://127.0.0.1:'+port+(ownerPilot?'/kakao-mvp':'/chat-mvp'),records:eventFile,mode:'local_snapshot',models_called:false,store_write:false})));
