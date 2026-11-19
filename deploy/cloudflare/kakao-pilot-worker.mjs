import {kakaoCardNavigation,kakaoCommand,kakaoDraftReply,kakaoTurn,validateKakaoResponse} from './kakao-pilot.mjs';
import {overviewFromDb} from './mvp-v2-worker.mjs';
import {readChatEvents} from './chat-pilot.mjs';
import {devDecisionOverview} from './kakao-dev-data.mjs';
import {handleKakaoQa} from './kakao-qa.mjs';
import {generateKakaoContent,kakaoDraftCallback,kakaoDrafts,postDraftCallback,runKakaoDraft} from './kakao-content.mjs';
const json=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const fallback=text=>kakaoCardNavigation([{simpleText:{text}}],[{label:'오늘의 제안',action:'message',messageText:'오늘의 제안'}]);
export async function kakaoActorHash(botId,userId){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(botId+'\n'+userId)))].map(b=>b.toString(16).padStart(2,'0')).join('');}
async function equal(a,b){const values=await Promise.all([a,b].map(v=>crypto.subtle.digest('SHA-256',new TextEncoder().encode(v))));const x=new Uint8Array(values[0]),y=new Uint8Array(values[1]);let diff=0;for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0;}
export async function authorizeKakao(request,payload,env){
 const connectionCheck=env.KAKAO_CONNECTION_CHECK==='1';
 const development=env.KAKAO_DEV_PILOT==='1';
 const awaitingSeller=env.KAKAO_OWNER_MVP==='1'&&!env.KAKAO_PILOT_USER_HASH;
 if(typeof env.KAKAO_SKILL_TOKEN!=='string'||env.KAKAO_SKILL_TOKEN.length<32||!env.KAKAO_BOT_ID)return {ok:false,status:503};
 if(development&&(!env.DEV_DB||env.DB||connectionCheck))return {ok:false,status:503};
 if(!development&&!connectionCheck&&!awaitingSeller&&!/^[a-f0-9]{64}$/.test(env.KAKAO_PILOT_USER_HASH||''))return {ok:false,status:503};
 if(!await equal(request.headers.get('X-CMO-Kakao-Token')||'',env.KAKAO_SKILL_TOKEN))return {ok:false,status:401};
 const botId=payload?.bot?.id;
 if(botId!==env.KAKAO_BOT_ID&&!(development&&botId===env.KAKAO_BOT_ID+'!'))return {ok:false,status:403};
 if(connectionCheck)return {ok:true,connectionCheck:true};
 const user=payload?.userRequest?.user;
 const validType=user?.type==='botUserKey'||(development&&user?.type==='accountId');
 if(!validType||typeof user.id!=='string'||!user.id||user.id.length>70)return {ok:false,status:403};
 const actor=await kakaoActorHash(payload.bot.id,user.type==='accountId'?'accountId:'+user.id:user.id);
 if(development)return {ok:true,actor,development};
 if(!awaitingSeller&&await equal(actor,env.KAKAO_PILOT_USER_HASH))return {ok:true,actor,development};
 const testerHash=env.KAKAO_OWNER_MVP==='1'?env.KAKAO_PILOT_TEST_USER_HASH:null;
 if(/^[a-f0-9]{64}$/.test(testerHash||'')&&await equal(actor,testerHash))return {ok:true,actor,development,tester:true};
 const utterance=payload.userRequest?.utterance?.trim();
 const testing=env.KAKAO_OWNER_MVP==='1'&&!testerHash&&utterance==='테스트 연결 확인';
 if(awaitingSeller||testing)return {ok:true,awaitingSeller:true,
  registration:testing||utterance==='판매자 연결 확인'?actor:null};
 return {ok:false,status:403};
}
export async function saveKakaoTurn(db,actor,version,turn){
 const now=new Date().toISOString(),statements=[];
 if(turn.event){const e={...turn.event,transport:'kakao_skill'};statements.push(db.prepare('INSERT INTO cmo_chat_events(id,store_id,created_at,request_hash,body) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM kakao_pilot_sessions WHERE actor_hash=? AND version=?) ON CONFLICT(id) DO NOTHING').bind(e.id,e.store_id,e.created_at,e.request_hash,JSON.stringify(e),actor,version));}
 statements.push(db.prepare('UPDATE kakao_pilot_sessions SET body=?,version=version+1,updated_at=? WHERE actor_hash=? AND version=?').bind(JSON.stringify(turn.session),now,actor,version));
 const results=await db.batch(statements);return results.at(-1)?.meta?.changes===1;
}
export default {
 async queue(batch,env){
  const development=env.KAKAO_DEV_PILOT==='1';
  const db=development&&!env.DB?env.DEV_DB:!development&&env.KAKAO_OWNER_MVP==='1'?env.PILOT_DB:null;
  if(!db)throw Error('Missing isolated Kakao job storage');
  for(const message of batch.messages){
   const job=await runKakaoDraft(db,message.body?.id,job=>generateKakaoContent(job,env));
   const callback=message.body?.callback;
   if(job&&callback){
    try{
     if(!await postDraftCallback(callback,env.KAKAO_BOT_ID,kakaoDraftReply(job)))console.error('KAKAO_DRAFT_CALLBACK_REJECTED');
    }catch{
     console.error('KAKAO_DRAFT_CALLBACK_FAILED');
    }
   }
  }
 },
 async fetch(request,env,ctx){
 if(new URL(request.url).pathname!=='/kakao/skill')return json({detail:'Not found'},404);
 if(request.method!=='POST')return json({detail:'POST only'},405);
 let raw;try{raw=await request.text();if(raw.length>32000)return json({detail:'Request too large'},413);}catch{return json({detail:'Invalid body'},400);}
 let payload;try{payload=JSON.parse(raw);}catch{return json({detail:'Invalid JSON'},400);}
 const auth=await authorizeKakao(request,payload,env);if(!auth.ok)return json({detail:'연결된 봇과 판매자 인증을 확인해 주세요.'},auth.status);
 if(auth.connectionCheck)return json({version:'2.0',template:{outputs:[{simpleText:{text:'크모 스킬 연결이 확인됐어요.'}}]}});
 if(auth.awaitingSeller){
  const text=auth.registration
   ? `판매자 연결 확인 코드예요. 연결을 안내한 크모 담당자에게만 전달해 주세요.\n\n${auth.registration}`
   : '판매자 연결을 준비 중이에요. 크모 담당자에게 연결을 안내받았다면 “판매자 연결 확인”을 입력해 주세요.';
  return json({version:'2.0',template:{outputs:[{simpleText:{text}}]}});
 }
 try{
  const ownerPilot=auth.development?env.KAKAO_DEV_OWNER_MVP==='1':env.KAKAO_OWNER_MVP==='1';
  const sourceDb=auth.development?env.DEV_DB:env.DB;
  const db=ownerPilot&&!auth.development?env.PILOT_DB:sourceDb;
  if(!db||!sourceDb)return json(fallback('파일럿 기록 저장소를 아직 연결하지 못했어요.'));
  const currentOverview=auth.development?devDecisionOverview(new Date(),env.KAKAO_DEV_PRODUCT_IMAGES):
   await overviewFromDb(sourceDb,{includePilotObservations:ownerPilot,includeQaProducts:ownerPilot});
  if(!currentOverview)return json(fallback('스토어 수집 자료를 먼저 연결해 주세요.'));
  // Test turns use the same product snapshot without sharing offer or result records.
  const overview=auth.tester?{...currentOverview,store:{...currentOverview.store,id:currentOverview.store.id+'-kakao-test'}}:currentOverview;
  await db.prepare('INSERT INTO kakao_pilot_sessions(actor_hash,version,body,updated_at) VALUES(?,0,?,?) ON CONFLICT(actor_hash) DO NOTHING').bind(auth.actor,'{}',new Date().toISOString()).run();
  const row=await db.prepare('SELECT version,body FROM kakao_pilot_sessions WHERE actor_hash=?').bind(auth.actor).first();
  const session=JSON.parse(row.body),cmd=kakaoCommand(payload,ownerPilot);
  const draft=ownerPilot?session.owner_draft:session.draft;
  const draftExpiry=ownerPilot?draft?.expires_at:Date.parse(draft?.expires_at);
  if((auth.development||ownerPilot)&&(cmd==='qa_status'||(!cmd&&!(draftExpiry>Date.now())&&
    !(session.content_search_until>Date.now())&&payload.userRequest?.utterance?.trim()))){
   const remember=product_id=>saveKakaoTurn(db,auth.actor,row.version,{session:{
    ...session,qa_context:{snapshot_id:overview.snapshot.id,product_id,at:Date.now()},
   }});
   const answer=await handleKakaoQa({payload,actor:auth.actor,cmd,session,overview,env,ctx,remember,db});
   return json(validateKakaoResponse(ownerPilot?
    kakaoCardNavigation(answer.template.outputs,answer.template.quickReplies):answer));
  }
  const events=await readChatEvents(db,overview.store.id);
  const actorEvents=auth.development?events.filter(e=>e.actor_hash===auth.actor):events;
  const guideOrigin=env.KAKAO_GUIDE_ASSETS?new URL(request.url).origin:undefined;
  const publicOrigin=auth.development?env.KAKAO_DEV_CONTENT_ORIGIN||null:env.CMO_PUBLIC_ORIGIN||'https://cmo-agent-workbench.jip-search.workers.dev';
  const callback=ownerPilot&&cmd==='content_start'?kakaoDraftCallback(payload):null;
  const drafts=ownerPilot?kakaoDrafts(db,env.KAKAO_CONTENT_QUEUE,auth.actor,callback):undefined;
  const turn=await kakaoTurn({payload,session,overview,events:actorEvents,decisionOnly:auth.development,guideOrigin,ownerPilot,publicOrigin,drafts});
  if(turn.event&&auth.development)turn.event.actor_hash=auth.actor;
  const saved=await saveKakaoTurn(db,auth.actor,row.version,turn);
  // The job is persisted and deduplicated independently from the navigation session.
  return json(saved||turn.response.useCallback?validateKakaoResponse(turn.response):fallback('다른 요청이 먼저 처리됐어요. 방금 나온 안내를 확인한 뒤 다시 선택해 주세요.'));
 }catch(e){console.error('KAKAO_PILOT_FAILED',e.name);return json(fallback('연결 상태를 확인하고 다시 시도해 주세요. 기록 완료 응답을 받지 못했다면 내용을 다시 확인해 주세요.'));}
}};
