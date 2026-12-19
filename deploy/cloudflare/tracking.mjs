import {humanBaselineRedirect} from './human-baseline.mjs';
import {recordComparisonRequest} from './ad-comparison.mjs';
import {compareChannels} from './channel-planning.mjs';
import {fault,now,hash} from './core.mjs';
import {encoded} from './storage.mjs';
export const TRACKING_VERSION='redirect-1';
const day=t=>new Date(t).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const channels=['blog','threads','x','daangn'];
export function trackingDestination(value){
 try{const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||!['smartstore.naver.com','m.smartstore.naver.com'].includes(u.hostname)||!/^\/[a-zA-Z0-9_-]+(?:\/|$)/.test(u.pathname))return null;u.hash='';return u.href;}catch{return null;}
}
export function contentDestination(context,store,provided){
 if(provided)return provided;
 const base=trackingDestination(store.store_url);if(!base)return null;
 const u=new URL(base),cid=context?.product?.channel_product_ids?.[0];
 if(context){if(!cid||!/^\d+$/.test(cid))return null;u.pathname='/'+u.pathname.split('/').filter(Boolean)[0]+'/products/'+cid;}
 u.search='';return u.href;
}
export async function resolvedContentDestination(db,context,store,provided){
 const primary=contentDestination(context,store,provided);if(primary||provided||store.store_url)return primary;
 const rows=await db.rows('SELECT s.body FROM collector_active a JOIN collector_snapshots s ON s.id=a.snapshot_id WHERE a.store_id=?',store.store_id);
 if(!rows.length)return null;
 const roots=new Set((JSON.parse(rows[0].body).ad_inventory||[]).flatMap(a=>a.landing_urls||[]).map(trackingDestination).filter(Boolean).filter(url=>/^\/[a-zA-Z0-9_-]+\/?$/.test(new URL(url).pathname)&&new URL(url).pathname.replaceAll('/','')!=='main').map(url=>{const u=new URL(url);u.search='';return u.origin+u.pathname.replace(/\/$/,'');}));
 if(roots.size!==1)return null;
 return contentDestination(context,{...store,store_url:[...roots][0]},null);
}
export function trackingOrigin(env){
 const value=env.CMO_PUBLIC_ORIGIN;
 if(!value)return null;
 let url;try{url=new URL(value);}catch{fault(503,'추적 링크 주소 설정을 확인하세요');}
 if(url.protocol!=='https:'||url.pathname!=='/'||url.search||url.hash||url.username||url.password)fault(503,'추적 링크 주소 설정을 확인하세요');
 return url.origin;
}
export async function prepareTracking(db,env,generation){
 const destination=trackingDestination(generation.input.facts.landing_url);
 if(!destination)return null;
 const origin=trackingOrigin(env);
 if(!origin)return null;
 const link={link_id:crypto.randomUUID().replaceAll('-',''),generation_id:generation.id,store_id:generation.store_id,product_id:generation.product_id,channel:generation.input.brief.channel,destination_url:destination,created_at:now(),publication_id:null,status:'draft',measurement_version:TRACKING_VERSION};
 await db.run('INSERT INTO tracking_links(link_id,generation_id,store_id,product_id,channel,destination_url,created_at) VALUES (?,?,?,?,?,?,?)',link.link_id,link.generation_id,link.store_id,link.product_id,link.channel,link.destination_url,link.created_at);
 link.url=origin+'/r/'+link.link_id;generation.input.tracking=link;generation.input.facts.landing_url=link.url;generation.input.brief.landing_url=link.url;
 return link;
}
export function redirectLocation(link){
 const dest=trackingDestination(link.destination_url);if(!dest)return null;
 const u=new URL(dest);u.searchParams.set('utm_source',link.channel);u.searchParams.set('utm_medium','social');u.searchParams.set('utm_campaign',link.generation_id);u.searchParams.set('utm_content',link.link_id);return u.href;
}
export function requestClass(request,link,time=now()){
 if(request.method==='HEAD')return 'head';
 if(link.status!=='active'||!link.publication_id||Date.parse(time)<Date.parse(link.published_at))return 'before_publication';
 const ua=request.headers.get('User-Agent')||'';
 if(request.cf?.botManagement?.verifiedBot||/bot|crawler|spider|preview|facebookexternalhit|slack|discord|telegram|whatsapp|curl|wget|python|headless/i.test(ua))return 'bot';
 if(/prefetch|prerender/i.test([request.headers.get('Purpose'),request.headers.get('Sec-Purpose')].join(' ')))return 'prefetch';
 if(!ua||!request.headers.get('CF-Connecting-IP'))return 'unmeasurable';
 return 'candidate';
}
async function dedupToken(request,link,secret,time){
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const input=[link.link_id,link.publication_id,Math.floor(Date.parse(time)/1800000),request.headers.get('CF-Connecting-IP'),request.headers.get('User-Agent')].join('|');
 return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(input))),b=>b.toString(16).padStart(2,'0')).join('');
}
const redirectReply=(location,status=302)=>new Response(location?'':'링크를 찾을 수 없습니다.',{status,headers:{...(location?{Location:location}:{}),'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff'}});
export async function publicRedirect(db,env,request,id,time=now()){
 if(!/^[a-f0-9]{32}$/.test(id)||!['GET','HEAD'].includes(request.method))return redirectReply(null,404);
 await recordComparisonRequest(db,env,request,id,time,{requestClass,dedupToken});
 const link=(await db.rows('SELECT l.*,p.published_at FROM tracking_links l LEFT JOIN publications p ON p.publication_id=l.publication_id WHERE l.link_id=?',id))[0];
 if(!link)return humanBaselineRedirect(db,env,request,id,time,{requestClass,dedupToken,redirectReply,redirectLocation});
 if(link.status==='disabled')return redirectReply(null,404);
 const location=redirectLocation(link);if(!location)return redirectReply(null,404);
 // Recording failures never prevent a visitor reaching the registered shop.
 try{
  let kind=requestClass(request,link,time);if(kind==='candidate'&&(!env.CMO_TRACKING_SECRET||env.CMO_TRACKING_SECRET.length<32))kind='unmeasurable';
  const token=kind==='candidate'?await dedupToken(request,link,env.CMO_TRACKING_SECRET,time):null;
  const stmts=[db.stmt('INSERT INTO tracking_daily(link_id,date,requests,excluded,unmeasurable,updated_at) VALUES (?,?,1,?,?,?) ON CONFLICT(link_id,date) DO UPDATE SET requests=requests+1,excluded=excluded+excluded.excluded,unmeasurable=unmeasurable+excluded.unmeasurable,updated_at=excluded.updated_at',id,day(time),kind==='candidate'?0:1,kind==='unmeasurable'?1:0,time)];
  if(token){stmts.push(db.stmt('INSERT OR IGNORE INTO tracking_dedup(token,expires_at) VALUES (?,?)',token,new Date(Date.parse(time)+3600000).toISOString()));stmts.push(db.stmt('UPDATE tracking_daily SET qualified_clicks=qualified_clicks+CASE WHEN changes()=1 THEN 1 ELSE 0 END,repeats=repeats+CASE WHEN changes()=0 THEN 1 ELSE 0 END WHERE link_id=? AND date=?',id,day(time)));}
  await db.db.batch(stmts);
 }catch{/* Fail open to the registered destination; a redirect is not a guaranteed recorded click. */}
 return redirectReply(location);
}
export async function trackingSummary(db,store='imwood',pid=null,current=now()){
 const links=await db.rows('SELECT l.*,p.content_version_id,p.published_at,p.post_url,json_extract(g.body,\'$.input.brief\') AS comparison_brief FROM tracking_links l JOIN publications p ON p.publication_id=l.publication_id LEFT JOIN content_generations g ON g.id=l.generation_id WHERE l.store_id=?'+(pid?' AND l.product_id=?':'')+' ORDER BY l.created_at DESC LIMIT 100',...([store,...(pid?[pid]:[])]));
 const items=[];
 for(const l of links){
  const rows=await db.rows('SELECT * FROM tracking_daily WHERE link_id=? ORDER BY date',l.link_id);
  const start=shift(day(Date.parse(l.created_at)>Date.parse(l.published_at)?l.created_at:l.published_at),1),mid=shift(start,7),end=shift(start,13);
  const sum=(from,to)=>rows.filter(r=>r.date>=from&&r.date<=to).reduce((n,r)=>n+r.qualified_clicks,0);
  const complete=day(current)>end&&!rows.some(r=>r.date>=start&&r.date<=end&&r.unmeasurable>0);
  const metric={label:'추적 링크 클릭',unit:'회',previous:day(current)>=mid&&!rows.some(r=>r.date>=start&&r.date<mid&&r.unmeasurable>0)?String(sum(start,shift(mid,-1))):null,recent:complete?String(sum(mid,end)):null,status:complete?'complete':'partial',evidence_refs:['E_TRACKING_'+l.link_id]};
  if(complete){metric.difference=String(Number(metric.recent)-Number(metric.previous));metric.change_percent=Number(metric.previous)?((Number(metric.recent)-Number(metric.previous))*100/Number(metric.previous)).toFixed(6):null;}
  const total=rows.filter(r=>r.date>=day(l.published_at)).reduce((o,r)=>({clicks:o.clicks+r.qualified_clicks,requests:o.requests+r.requests,excluded:o.excluded+r.excluded,repeats:o.repeats+r.repeats}),{clicks:0,requests:0,excluded:0,repeats:0});
  items.push({link_id:l.link_id,generation_id:l.generation_id,publication_id:l.publication_id,content_version_id:l.content_version_id,product_id:l.product_id,channel:l.channel,brief:l.comparison_brief?((b)=>({goal:b.goal,audience:b.audience,focus:b.focus,offer_confirmed:b.offer_confirmed,verified_offer:b.verified_offer}))(JSON.parse(l.comparison_brief)):null,post_url:l.post_url,published_at:l.published_at,measurement_started_at:l.created_at,...total,daily:rows.map(r=>({date:r.date,clicks:r.qualified_clicks})),metric,period:{before_start:start,before_end:shift(mid,-1),after_start:mid,after_end:end},first_check:shift(mid,0),next_check:shift(end,1),status:complete?'ready':day(current)>end?'insufficient':'collecting'});
 }
 const comparisons=Object.fromEntries([...new Set(items.map(i=>i.product_id))].map(id=>[id??'store',compareChannels(items,id,current)]));
 const totals=channels.map(channel=>({channel,posts:items.filter(i=>i.channel===channel).length,clicks:items.filter(i=>i.channel===channel).reduce((n,i)=>n+i.clicks,0)}));
 return {version:TRACKING_VERSION,limit:100,items,comparisons,channels:totals,as_of:current,limitations:['클릭은 알려진 봇·미리보기·게시 전 요청을 제외하고 같은 링크의 30분 구간 반복 요청을 한 번으로 센 값입니다. 실제 방문자 수가 아닙니다.','등록한 게시 채널 기준입니다. 링크 재공유 시 실제 유입 채널은 다를 수 있습니다.','주문·매출 기여도를 연결하거나 구매 전환율을 계산하지 않습니다. 알려지지 않은 봇과 수집 실패는 남을 수 있습니다.'],interpretation:'등록한 콘텐츠별 링크 반응 관측. 성공·실패나 최적 채널을 자동 확정하지 않음'};
}
export async function addTrackingContext(db,data,pid){
 const summary=await trackingSummary(db,'imwood',pid);
 const out=structuredClone(data),c=out.contexts[pid];
 if(!summary.items.length)summary.as_of=c.created_at;
 const selected=[];
 for(const {daily,...i} of summary.items.slice(0,8)){const row=(await db.rows('SELECT content_json FROM content_versions WHERE content_version_id=?',i.content_version_id))[0];const output=row?JSON.parse(row.content_json).output:null;selected.push({...i,content_excerpt:output?{title:output.title,body:output.body.slice(0,500),scope:'확인한 게시 문안 앞 500자. 생략된 내용은 원본 콘텐츠 버전에 있음'}:null});}
 const comparison=summary.comparisons[pid]||compareChannels([],pid,summary.as_of);
 const {comparisons,...detail}=summary;
 c.analysis.channel_response={...detail,items:selected,comparison};
 const refs=summary.items.slice(0,8).map(i=>({evidence_id:'E_TRACKING_'+i.link_id,source:'cmo_tracking_link',fields:['filtered_link_clicks'],period:null,collected_at:summary.as_of,note:'게시 기록 '+i.publication_id+' · 필터링한 링크 반응'}));
 c.evidence.push(...refs,{evidence_id:comparison.evidence_ref,source:'cmo_channel_comparison',fields:['matched_first_week_clicks','clicks_per_post'],period:null,collected_at:summary.as_of,note:'같은 상품·목적·대상·판매 포인트·혜택의 게시물끼리 일대일 매칭. 첫 일주일만 비교. 다음 시험 후보이며 구매 효과 검증 아님'});return out;
}
export async function saveTrackingReview(db,id,body,current=now()){
 if(!body||Object.keys(body).some(k=>!['note','idempotency_key'].includes(k))||typeof body.note!=='string'||body.note.length>2000||typeof body.idempotency_key!=='string'||!/^[\w-]{8,100}$/.test(body.idempotency_key))fault(422,'확인 메모와 요청 키를 확인하세요');
 const item=(await trackingSummary(db,'imwood',null,current)).items.find(i=>i.publication_id===id);if(!item)fault(404,'추적 링크가 연결된 게시 기록이 없습니다');if(item.status!=='ready')fault(409,'동일 길이의 두 기간과 수집 상태를 확인한 뒤 비교를 저장할 수 있습니다');
 const {recordTrackingComparison}=await import('./service-data.mjs');return recordTrackingComparison(db,item,body);
}
export async function trackingRoute(db,path,method,body){
 if(path.length===1&&method==='GET')return trackingSummary(db);
 if(path[1]==='publications'&&path[3]==='review'&&path.length===4&&method==='POST')return saveTrackingReview(db,path[2],body);
 fault(404,'추적 자료 경로를 확인하세요');
}
