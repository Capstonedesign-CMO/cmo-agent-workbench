import {now,fault} from './core.mjs';
const day=t=>new Date(t).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
// Reuse the exact AI-link filter, redirect and HMAC dedup logic. Only storage differs.
export async function humanBaselineRedirect(db,env,request,id,time,helpers){
 const {requestClass,dedupToken,redirectReply,redirectLocation}=helpers;
 const link=(await db.rows('SELECT * FROM human_baseline_links WHERE link_id=?',id))[0];
 if(!link||link.status!=='active')return redirectReply(null,404);
 // Measurement starts when the link is activated, independently of publication confirmation.
 const comparable={...link,publication_id:'human:'+link.link_id+':'+link.tracking_epoch,published_at:link.measurement_started_at,generation_id:'human_baseline_'+link.link_id};
 const location=redirectLocation(comparable);if(!location)return redirectReply(null,404);
 try{
  let kind=requestClass(request,comparable,time);
  if(kind==='candidate'&&(!env.CMO_TRACKING_SECRET||env.CMO_TRACKING_SECRET.length<32))kind='unmeasurable';
  const token=kind==='candidate'?await dedupToken(request,comparable,env.CMO_TRACKING_SECRET,time):null;
  const stmts=[db.stmt('INSERT INTO human_baseline_period_daily(link_id,epoch,date,requests,excluded,unmeasurable,updated_at) VALUES (?,?,?,1,?,?,?) ON CONFLICT(link_id,epoch,date) DO UPDATE SET requests=requests+1,excluded=excluded+excluded.excluded,unmeasurable=unmeasurable+excluded.unmeasurable,updated_at=excluded.updated_at',id,link.tracking_epoch,day(time),kind==='candidate'?0:1,kind==='unmeasurable'?1:0,time)];
  if(token){stmts.push(db.stmt('INSERT OR IGNORE INTO tracking_dedup(token,expires_at) VALUES (?,?)',token,new Date(Date.parse(time)+3600000).toISOString()));stmts.push(db.stmt('UPDATE human_baseline_period_daily SET qualified_clicks=qualified_clicks+CASE WHEN changes()=1 THEN 1 ELSE 0 END,repeats=repeats+CASE WHEN changes()=0 THEN 1 ELSE 0 END WHERE link_id=? AND epoch=? AND date=?',id,link.tracking_epoch,day(time)));}
  await db.db.batch(stmts);
 }catch{/* A collection failure must not prevent reaching the registered product. */}
 return redirectReply(location);
}
export async function humanBaselineSummary(db,env,{store='imwood',from,to}={}){
 const links=await db.rows('SELECT * FROM human_baseline_links WHERE store_id=? ORDER BY created_at DESC LIMIT 100',store),items=[];
 for(const l of links){
  if(to&&day(l.created_at)>to)continue;
  const rawHistory=await db.rows('SELECT *,0 AS epoch FROM human_baseline_daily WHERE link_id=? UNION ALL SELECT link_id,date,requests,qualified_clicks,excluded,unmeasurable,repeats,updated_at,epoch FROM human_baseline_period_daily WHERE link_id=? ORDER BY date',l.link_id,l.link_id);
  const groups=new Map();for(const r of rawHistory){const key=r.epoch+':'+r.date,old=groups.get(key);if(!old)groups.set(key,{...r});else for(const k of ['requests','qualified_clicks','excluded','unmeasurable','repeats'])old[k]+=r[k];}const history=[...groups.values()];
  const all=history.filter(r=>r.epoch===l.tracking_epoch);
  const resets=await db.rows('SELECT * FROM human_baseline_resets WHERE link_id=? ORDER BY to_epoch DESC',l.link_id);
  const daily=all.filter(r=>(!from||r.date>=from)&&(!to||r.date<=to));
  const sum=rows=>rows.reduce((o,r)=>({clicks:o.clicks+r.qualified_clicks,requests:o.requests+r.requests,excluded:o.excluded+r.excluded,unmeasurable:o.unmeasurable+r.unmeasurable,repeats:o.repeats+r.repeats}),{clicks:0,requests:0,excluded:0,unmeasurable:0,repeats:0});
  const origin=new URL(env.CMO_PUBLIC_ORIGIN).origin;
  items.push({...l,author_type:'human',url:origin+'/r/'+l.link_id,...sum(daily),total_clicks:sum(all).clicks,daily:daily.map(r=>({date:r.date,clicks:r.qualified_clicks})),from:from||day(l.measurement_started_at),to:to||day(now()),lifetime_clicks:sum(history).clicks,resets:resets.map(r=>({...r,...sum(history.filter(d=>d.epoch===r.from_epoch))}))});
 }
 return items;
}

export async function resetHumanBaseline(db,id,body,current=now()){
 if(!/^[a-f0-9]{32}$/.test(id)||!body||Object.keys(body).some(k=>!['expected_epoch','request_id'].includes(k))||!Number.isSafeInteger(body.expected_epoch)||body.expected_epoch<0||!/^[-a-f0-9]{36}$/.test(body.request_id||''))fault(422,'초기화 요청을 확인해 주세요.');
 const link=(await db.rows("SELECT * FROM human_baseline_links WHERE link_id=? AND store_id='imwood'",id))[0];
 if(!link)fault(404,'초기화할 사람 작성글 링크가 없습니다.');
 if(link.reset_enabled!==1||link.status!=='active')fault(403,'이 링크는 초기화 대상으로 허용되지 않았습니다.');
 const previous=(await db.rows('SELECT * FROM human_baseline_resets WHERE reset_id=?',body.request_id))[0];
 if(previous){if(previous.link_id!==id||previous.from_epoch!==body.expected_epoch)fault(409,'같은 요청 키에 다른 초기화가 연결돼 있습니다.');return {status:'reset',epoch:previous.to_epoch,reset_at:previous.reset_at,replayed:true};}
 if(link.tracking_epoch!==body.expected_epoch)fault(409,'집계가 이미 변경됐습니다. 새로 조회한 뒤 다시 확인해 주세요.');
 await db.db.batch([
  db.stmt("INSERT INTO human_baseline_resets(reset_id,link_id,from_epoch,to_epoch,previous_started_at,reset_at,reason) SELECT ?,link_id,tracking_epoch,tracking_epoch+1,measurement_started_at,?,'관리자 테스트 클릭 제외' FROM human_baseline_links WHERE link_id=? AND tracking_epoch=? AND reset_enabled=1 AND status='active' ON CONFLICT(reset_id) DO NOTHING",body.request_id,current,id,body.expected_epoch),
  db.stmt("UPDATE human_baseline_links SET tracking_epoch=tracking_epoch+1,measurement_started_at=? WHERE link_id=? AND tracking_epoch=? AND reset_enabled=1 AND EXISTS(SELECT 1 FROM human_baseline_resets WHERE reset_id=? AND link_id=? AND from_epoch=?)",current,id,body.expected_epoch,body.request_id,id,body.expected_epoch),
 ]);
 const saved=(await db.rows('SELECT * FROM human_baseline_resets WHERE reset_id=?',body.request_id))[0];
 if(!saved||saved.link_id!==id||saved.from_epoch!==body.expected_epoch)fault(409,'다른 초기화가 먼저 처리됐습니다. 새로 조회해 주세요.');
 return {status:'reset',epoch:saved.to_epoch,reset_at:saved.reset_at,replayed:false};
}
