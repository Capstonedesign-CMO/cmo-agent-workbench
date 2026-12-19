import {ownerPilotResults} from './chat-pilot.mjs';
import {dailyRecommendationKey,recommendationObservation,recommendationDisplay} from './kakao-recommendation-tracking.mjs';
export function uniqueDeliveredRecommendations(decisions){
 const groups=new Map();
 for(const r of [...decisions].filter(r=>['sent','returned'].includes(r.delivery)).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at))){
  for(const t of r.tasks){
   const dailyKey=dailyRecommendationKey({...t,store_id:r.store_id,created_at:r.created_at}),key=(r.account_group||r.audience)+':'+dailyKey;
   const g=groups.get(key),records=[...new Map([...(g?.records||[]),...(t.records||[])].map(e=>[e.id,e])).values()];
   const status=[...records].reverse().find(e=>e.type==='applied')?.type||records.at(-1)?.type||t.status;
   groups.set(key,{...t,key,recommendation_date:JSON.parse(dailyKey)[3],store_id:r.store_id,audience:r.audience,account_group:r.account_group,account_label:r.account_label,created_at:g?.created_at||r.created_at,last_provided_at:r.created_at,
    first_source:g?.first_source||t.source,records,status,request_count:(g?.request_count||0)+1,request_ids:[...(g?.request_ids||[]),r.id]});
  }
 }
 return [...groups.values()].sort((a,b)=>Date.parse(b.last_provided_at)-Date.parse(a.last_provided_at));
}
export async function recordPilotRequest(db,record){
 await db.prepare('INSERT INTO kakao_pilot_requests(id,actor_hash,store_id,created_at,kind,audience,body) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
  .bind(record.id,record.actor_hash,record.store_id,record.created_at,record.kind,record.audience,JSON.stringify(record.body)).run();
}
export async function markPilotDelivery(db,id,delivery){
 const state=typeof delivery==='string'?delivery:delivery.status;
 if(!['returned','sent','failed','superseded'].includes(state))throw Error('INVALID_DELIVERY');
 await db.prepare("UPDATE kakao_pilot_requests SET delivery=? WHERE id=? AND delivery NOT IN ('sent','returned')").bind(state,id).run();
}
export async function pilotAdminSnapshot(db,env,{audience='seller',from,to}={}){
 if(!['seller','tester','tester1','tester2','development','all'].includes(audience))throw Error('INVALID_AUDIENCE');
 const valid=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
 if(!valid(from)||!valid(to)||to<from||Date.parse(to)-Date.parse(from)>30*86400000)throw Error('INVALID_DATE_RANGE');
 const start=from+'T00:00:00+09:00',end=new Date(Date.parse(to+'T00:00:00+09:00')+86400000).toISOString();
 const role=actor=>env.KAKAO_DEV_PILOT==='1'?'development':actor===env.KAKAO_PILOT_USER_HASH?'seller':actor===env.KAKAO_PILOT_TEST_USER_HASH||actor===env.KAKAO_PILOT_TEST_USER_HASH_2?'tester':'unassigned';
 const accountGroup=actor=>role(actor)!=='tester'?role(actor):actor===env.KAKAO_PILOT_TEST_USER_HASH_2?'tester2':'tester1';
 const accountScope=(actor,recordAudience)=>{const group=accountGroup(actor),account_group=group==='unassigned'?(recordAudience||group):group;
  return {account_group,account_label:({seller:'사장님',tester1:'테스트1',tester2:'테스트2',tester:'테스트 계정',development:'개발',unassigned:'미분류'})[account_group]||'미분류'};};
 const allowed=(actor,recordAudience)=>audience==='all'||(['tester1','tester2'].includes(audience)?accountGroup(actor)===audience:(recordAudience||role(actor))===audience);
 const requests=(await db.prepare('SELECT * FROM kakao_pilot_requests WHERE created_at>=? AND created_at<? ORDER BY created_at DESC LIMIT 200').bind(new Date(start).toISOString(),end).all()).results.filter(r=>allowed(r.actor_hash,r.audience));
 const events=(await db.prepare('SELECT body FROM cmo_chat_events ORDER BY created_at DESC LIMIT 1500').all()).results.map(r=>JSON.parse(r.body));
 const jobs=(await db.prepare('SELECT * FROM kakao_content_jobs WHERE created_at>=? AND created_at<? ORDER BY created_at DESC LIMIT 200').bind(new Date(start).toISOString(),end).all()).results.filter(j=>allowed(j.actor_hash));
 const feedback=(await db.prepare('SELECT * FROM kakao_content_feedback ORDER BY created_at DESC LIMIT 500').all()).results.filter(r=>allowed(r.actor_hash));
 const sellerFeedback=(await db.prepare('SELECT * FROM kakao_seller_feedback WHERE created_at>=? AND created_at<? ORDER BY created_at DESC LIMIT 200').bind(new Date(start).toISOString(),end).all()).results
  .filter(r=>allowed(r.actor_hash,r.audience)).map(r=>({...JSON.parse(r.body),store_id:r.store_id,audience:r.audience,...accountScope(r.actor_hash,r.audience)}));
 const decisions=requests.filter(r=>r.kind==='decision').map(r=>{
  const body=JSON.parse(r.body),linked=events.filter(e=>e.recommendation_request_id===r.id);
  const offers=linked.filter(e=>e.type==='offered');
  const initial=body.tasks||[],alternatives=(body.candidate_tasks||[]).filter(task=>!initial.some(t=>t.product_id===task.product_id&&t.action_id===task.action_id)&&offers.some(e=>e.product_id===task.product_id&&e.action_id===task.action_id));
  return {id:r.id,store_id:r.store_id,created_at:r.created_at,audience:r.audience,delivery:r.delivery,...body,...accountScope(r.actor_hash,r.audience),
   tasks:[...initial,...alternatives.map(task=>({...task,alternative:true}))].map(task=>{const offer=offers.find(e=>e.product_id===task.product_id&&e.action_id===task.action_id),notes=offer?events.filter(e=>e.offer_id===offer.id):[];
    const last=[...notes].reverse().find(e=>['applied','rejected'].includes(e.type))||notes.at(-1);
    return {...task,action:offer?.action||task.action,status:last?.type||(body.record_mode==='proposal_only'?'proposed':'unanswered'),opened:!!offer&&offer.presentation!=='inline_daily',provided_inline:offer?.presentation==='inline_daily',offer_id:offer?.id||null,records:notes.map(({actor_hash,...e})=>e)};})};
 });
 const contents=jobs.map(j=>{
  const output=j.output?JSON.parse(j.output):{},log=requests.find(r=>r.kind==='content'&&JSON.parse(r.body).job_id===j.id);
  const responses=feedback.filter(f=>f.job_id===j.id).map(f=>({kind:f.kind,created_at:f.created_at,...JSON.parse(f.body)}));
  const delivery=output.delivery?.status||log?.delivery||'unknown';
  return {id:j.id,created_at:j.created_at,product_id:j.product_id,channel:j.channel,status:j.status,audience:role(j.actor_hash),...accountScope(j.actor_hash),
   delivery,generation_id:output.generation_id||null,tracking:output.tracking||null,
   result:output.result||null,feedback:responses,usage_status:responses.some(f=>f.kind==='posted'&&f.state==='completed')?'posted':responses.some(f=>f.kind==='unused'&&f.state==='completed')?'unused':!output.result?.body?'no_draft':delivery==='failed'?'delivery_failed':!['sent','returned'].includes(delivery)?'delivery_unknown':'unanswered',legacy:!log};
 });
 const daily_recommendations=uniqueDeliveredRecommendations(decisions);
 return {from,to,audience,decisions,daily_recommendations,contents,feedback:sellerFeedback,limit:200,legacy_decision_events:events.filter(e=>!e.recommendation_request_id&&e.type==='offered').length,
  counts:{requests:decisions.filter(d=>['sent','returned'].includes(d.delivery)).length,tasks:daily_recommendations.length,applied:daily_recommendations.filter(t=>t.status==='applied').length,
   unanswered:daily_recommendations.filter(t=>['unanswered','proposed'].includes(t.status)).length,content:contents.length,posted:contents.filter(c=>c.usage_status==='posted').length,feedback:sellerFeedback.length},
  records_scope:'카톡 요청·판매자 확인 기록. 전송 성공은 읽음이 아니며, 게시 확인은 판매자 진술입니다.'};
}
export function attachPilotOutcomes(snapshot,overview){
 for(const request of snapshot.decisions)for(const task of request.tasks){
  const outcomes=ownerPilotResults(task.records,overview).outcomes;
  task.outcomes=outcomes;
 }
 for(const task of snapshot.daily_recommendations||[]){
  const group={date:task.recommendation_date,first:{source:task.first_source},latest:task};
  Object.assign(task,recommendationDisplay(group));
  task.observation=recommendationObservation(group,overview);
  task.outcomes=ownerPilotResults(task.records,overview).outcomes;
 }
 snapshot.data_snapshot=overview?.snapshot||null;return snapshot;
}
