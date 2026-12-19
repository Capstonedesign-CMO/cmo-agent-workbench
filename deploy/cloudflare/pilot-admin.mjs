import {humanBaselineSummary,resetHumanBaseline} from './human-baseline.mjs';
import {comparisonRoute} from './ad-comparison.mjs';
import {overviewFromDb} from './mvp-v2-worker.mjs';
import {attachPilotOutcomes} from './kakao-activity.mjs';
import {trackingSummary} from './tracking.mjs';
import {Store} from './storage.mjs';
import {PILOT_ADMIN_HTML} from './pilot-admin-page.mjs';
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'}});
export async function pilotAdminRoute(request,env){
 const url=new URL(request.url);
 if(url.pathname==='/mvp/admin/comparisons'||url.pathname.startsWith('/mvp/admin/comparisons/')){
  try{
   if(!['GET','POST'].includes(request.method))return json({detail:'GET·POST 요청만 지원합니다.'},405);
   let body;
   if(request.method==='POST'){
    if(!env.CMO_PUBLIC_ORIGIN||request.headers.get('Origin')!==new URL(env.CMO_PUBLIC_ORIGIN).origin)return json({detail:'관리자 화면에서 요청해 주세요.'},403);
    if(!request.headers.get('Content-Type')?.startsWith('application/json'))return json({detail:'JSON 요청만 지원합니다.'},415);
    const raw=await request.text();if(raw.length>4096)return json({detail:'요청이 너무 큽니다.'},413);
    try{body=JSON.parse(raw);}catch{return json({detail:'요청 형식을 확인해 주세요.'},400);}
   }
   return json(await comparisonRoute(new Store(env.DB),env,url.pathname.slice('/mvp/admin/comparisons'.length).split('/').filter(Boolean),request.method,body,url.searchParams));
  }catch(e){return json({detail:e.status?e.message:'비교 자료를 처리하지 못했습니다. 새로 조회해 주세요.'},e.status||500);}
 }
 const reset=/^\/mvp\/admin\/human-baselines\/([a-f0-9]{32})\/reset$/.exec(url.pathname);
 if(reset){
  if(request.method!=='POST')return json({detail:'POST 요청만 지원합니다.'},405);
  if(!env.CMO_PUBLIC_ORIGIN||request.headers.get('Origin')!==new URL(env.CMO_PUBLIC_ORIGIN).origin)return json({detail:'관리자 화면에서 요청해 주세요.'},403);
  if(!request.headers.get('Content-Type')?.startsWith('application/json'))return json({detail:'JSON 요청만 지원합니다.'},415);
  try{const raw=await request.text();if(raw.length>1024)return json({detail:'요청이 너무 큽니다.'},413);let body;try{body=JSON.parse(raw);}catch{return json({detail:'요청 형식을 확인해 주세요.'},400);}return json(await resetHumanBaseline(new Store(env.DB),reset[1],body));}
  catch(e){return json({detail:e.status?e.message:'초기화를 완료하지 못했습니다. 새로 조회해 주세요.'},e.status||500);}
 }
 if(request.method!=='GET')return json({detail:'조회만 지원합니다.'},405);
 if(url.pathname==='/mvp/admin')return new Response(PILOT_ADMIN_HTML,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'}});
 if(url.pathname!=='/mvp/admin/data')return json({detail:'경로를 확인해 주세요'},404);
 if(!env.KAKAO_ADMIN)return json({detail:'카톡 기록 연결을 준비 중입니다.'},503);
 const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),query={audience:url.searchParams.get('audience')||'seller',from:url.searchParams.get('from')||today,to:url.searchParams.get('to')||today};
 try{
  const [snapshot,overview,tracking]=await Promise.all([env.KAKAO_ADMIN.snapshot(query),overviewFromDb(env.DB,{includePilotObservations:true}),trackingSummary(new Store(env.DB))]);
  const out=attachPilotOutcomes(snapshot,overview);
  for(const content of out.contents){
   const posted=content.feedback.find(f=>f.kind==='posted');
   const observed=posted?tracking.items.find(t=>t.publication_id===posted.publication_id):null;
   content.performance=observed?{clicks:observed.clicks,excluded:observed.excluded,repeats:observed.repeats,daily:observed.daily,status:observed.status,published_at:observed.published_at}:null;
  }
  out.human_baselines=['seller','all'].includes(query.audience)?await humanBaselineSummary(new Store(env.DB),env,{from:query.from,to:query.to}):[];
  out.counts.clicks=out.contents.reduce((n,c)=>n+(c.performance?.clicks||0),0);
  return json(out);
 }catch(e){console.error('KAKAO_ADMIN_READ_FAILED',e.name);return json({detail:'날짜 범위(최대 31일)와 기록 연결을 확인해 주세요.'},400);}
}
