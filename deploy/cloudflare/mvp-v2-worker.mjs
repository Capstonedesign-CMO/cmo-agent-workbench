import {startComparison,savedComparison,fingerprint} from './mvp-v2-compare.mjs';
import {validV2Ticket} from './mvp-v2-auth.mjs';
import {handleChatEvents} from './chat-pilot.mjs';
import {contentLab} from './content-lab.mjs';
// Isolated service: store data is read-only; model comparison results have a separate cache.
import {buildMvpV2,readV2Records} from './mvp-v2.mjs';
import {FORECAST_METHOD,FORECAST_SCHEMA} from './mvp-v2-forecast.mjs';
let cached=null;
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
export async function overviewFromDb(binding,{includePilotObservations=false,includeQaProducts=false,includeDailyCandidates=false}={}){
 const db={rows:async(sql,...args)=>(await binding.prepare(sql).bind(...args).all()).results};
 const rows=await db.rows("SELECT s.body FROM collector_active a JOIN collector_snapshots s ON s.id=a.snapshot_id WHERE a.store_id=?",'imwood');
 if(!rows.length)return null;
 const meta=JSON.parse(rows[0].body),today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),key=meta.snapshot_id+':'+today+':'+includePilotObservations+':'+includeQaProducts+':'+includeDailyCandidates;
 if(cached?.key===key&&Date.now()-cached.at<15000)return cached.value;
 const records=await readV2Records(db,meta),first=records[0];
 const forecastRows=await db.rows('SELECT body FROM mvp_v2_forecasts WHERE snapshot_id=? AND method=?',meta.snapshot_id,FORECAST_METHOD);
 const forecastBundle=forecastRows.length?JSON.parse(forecastRows[0].body):null;
 if(forecastBundle?.status==='ready'&&forecastBundle.schema===FORECAST_SCHEMA&&forecastBundle.snapshot_id===meta.snapshot_id&&forecastBundle.source_end===meta.end){
  const forecasts=new Map(forecastBundle.records.map(f=>[String(f.product_id),f]));
  for(const r of records)r.prophet_forecast=forecasts.get(String(r.product.product_id));
 }
 const catalog={store_id:'imwood',name:'아임우드',snapshot_id:meta.snapshot_id,product_snapshot_at:meta.collected_at,collection_start:meta.start,sales_period_end:meta.end,previous:first?.periods?.previous,recent:first?.periods?.recent,items:records.map(r=>({product_id:r.product.product_id,product_ref:'N'+r.product.product_id,name:r.product.name,price:r.product.price,sale_status:r.product.sale_status,image_url:r.product.representative_image_url,metrics:{paid_quantity:r.orders.initial_quantity,payment_amount:r.orders.initial_payment_amount}}))};
 let pastCases=[],memoryStorage='ready';
 try{pastCases=(await db.rows("SELECT body FROM cmo_chat_events WHERE store_id=? AND json_extract(body,'$.type')='reviewed' ORDER BY created_at DESC, rowid DESC LIMIT 500",catalog.store_id)).map(r=>JSON.parse(r.body).feedback_case).filter(Boolean);}
 catch{memoryStorage='storage_unavailable';}
 const value=buildMvpV2(catalog,records,{today,includePilotObservations,includeQaProducts,includeDailyCandidates,pastCases});
 value.calculation.feedback_memory={version:'action-feedback.v1',storage:memoryStorage,reviewed_cases:pastCases.length,scope:'동일 스토어·동일 Action의 검토된 관측만 제한적으로 순위 보정'};
 cached={key,at:Date.now(),value};return value;
}
export default {async fetch(request,env,ctx){
 if(!await validV2Ticket(request.headers.get('X-CMO-V2-Ticket'),env.MVP_V2_SERVICE_KEY))return json({detail:'인증된 워크벤치에서 접속해 주세요.'},401);
 const url=new URL(request.url),isCompare=url.pathname==='/mvp-v2/compare',isChat=url.pathname==='/mvp-v2/chat/events';
 if(url.pathname.startsWith('/content/lab/'))return contentLab(request,env,ctx);
 if(!isCompare&&!isChat&&url.pathname!=='/mvp-v2/overview')return json({detail:'경로를 찾을 수 없습니다'},404);
 if(!((isCompare||isChat)?['GET','POST']:['GET','HEAD']).includes(request.method))return json({detail:'지원하지 않는 요청입니다'},405);
 try{
 if(isChat){const result=await handleChatEvents(request,env.DB,await overviewFromDb(env.DB,{includePilotObservations:true}));if(request.method==='POST'&&result.status===200)cached=null;return json(result.body,result.status);}
 if(isCompare){
  let args;
  if(request.method==='POST'){const raw=await request.text();if(raw.length>512)return json({detail:'요청 크기 제한 초과'},413);try{args=JSON.parse(raw);}catch{return json({detail:'요청 형식을 확인해 주세요'},400);}}
  else args=Object.fromEntries(url.searchParams);
  if(!['jev','gpt'].includes(args?.provider)||typeof args.product_id!=='string'||args.product_id.length>60)return json({detail:'상품과 비교 모델을 확인해 주세요'},400);
  const overview=await overviewFromDb(env.DB),p=overview?.top3.find(x=>x.product_id===args.product_id);
  if(!p)return json({detail:'현재 Top3 상품에서 비교해 주세요'},404);
  const value=request.method==='GET'?{...await savedComparison(env,await fingerprint(p,args.provider)),cached:true}:await startComparison(p,args.provider,env,ctx);
  return json({...value,product_id:p.product_id,provider:args.provider,snapshot_id:overview.snapshot.id},value.status==='pending'?202:200);
 }
 const value=await overviewFromDb(env.DB);return value?json(value):json({detail:'수집 자료를 먼저 연결해 주세요'},409);}
 catch(e){console.error('MVP_V2_READ_FAILED',e.name);return json({detail:'상품 자료를 읽지 못했어요. 잠시 후 다시 확인해 주세요.'},503);}
}};
