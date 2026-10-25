import {analyzeVisual,savedVisual} from './product-visual.mjs';
import {captureProduct} from './collector-sync.mjs';
import {now,fault} from './core.mjs';
import {currentCapture} from './collector-sync.mjs';
import {PATTERN_VERSION,analyzeProduct} from './product-patterns.mjs';
import {modelConfig,workloadEnv} from './model.mjs';
const tag=(env,data)=>PATTERN_VERSION+':'+modelConfig(workloadEnv(env,'pattern'),data).provider+':'+modelConfig(workloadEnv(env,'pattern'),data).model;
export async function enqueuePatterns(db,env,data,meta){
 if(!meta||env.CMO_PATTERN_BATCH_ENABLED!=='true')return;
 const t=now(),key=tag(env,data);
 // A single SQL insert is idempotent even when commit and cron race.
 await db.run("INSERT OR IGNORE INTO product_pattern_jobs(id,snapshot_id,product_id,status,next_at,updated_at) SELECT ?||':'||snapshot_id||':'||product_id,snapshot_id,product_id,'pending',?,? FROM collector_products WHERE snapshot_id=?",key,t,t,meta.id);
}
export async function batchStatus(db,env,data,meta){
 if(!meta)return {enabled:false,total:0,counts:{}};
 const prefix=tag(env,data)+':';
 const rows=await db.rows('SELECT status,COUNT(*) AS n FROM product_pattern_jobs WHERE snapshot_id=? AND substr(id,1,?)=? GROUP BY status',meta.id,prefix.length,prefix);
 const counts=Object.fromEntries(rows.map(r=>[r.status,r.n]));
 return {enabled:env.CMO_PATTERN_BATCH_ENABLED==='true',total:Object.values(counts).reduce((s,n)=>s+n,0),counts,snapshot_id:meta.snapshot_id,schedule:'새벽 API 수집본 게시 후 · 분당 한 상품씩',version:PATTERN_VERSION};
}
export async function batchTick(db,env,data,at=new Date()){
 if(env.CMO_PATTERN_BATCH_ENABLED!=='true')return {status:'disabled'};
 const meta=await currentCapture(db);if(!meta)return {status:'no_snapshot'};
 await enqueuePatterns(db,env,data,meta);
 const timestamp=at.toISOString(),stale=new Date(at.getTime()-180000).toISOString();
 // Older capture jobs must not be presented as the current analysis.
 await db.run("UPDATE product_pattern_jobs SET status='superseded',updated_at=? WHERE snapshot_id<>? AND status IN ('pending','retry','running')",timestamp,meta.id);
 await db.run("UPDATE product_pattern_jobs SET status=CASE WHEN attempts<3 THEN 'retry' ELSE 'failed' END,next_at=?,updated_at=?,error_code='INTERRUPTED' WHERE snapshot_id=? AND status='running' AND updated_at<?",timestamp,timestamp,meta.id,stale);
 const prefix=tag(env,data)+':';
 const rows=await db.rows("SELECT * FROM product_pattern_jobs WHERE snapshot_id=? AND substr(id,1,?)=? AND status IN ('pending','retry') AND next_at<=? ORDER BY attempts,product_id LIMIT 1",meta.id,prefix.length,prefix,timestamp);
 if(!rows.length){
  if(env.CMO_VISUAL_BATCH_ENABLED==='true')for(const pid of meta.product_ids){const c=(await captureProduct(db,meta,pid)).context,prior=await savedVisual(db,c,env,data);if(!prior||Date.now()-Date.parse(prior.created_at)>(prior.status==='failed'?3600000:prior.status==='running'?360000:7*86400000)){const visual=await analyzeVisual(db,env,data,c);return {status:'visual_'+visual.status,product_id:pid};}}
  return {status:'idle'};
 }
 const job=rows[0],claim=await db.run("UPDATE product_pattern_jobs SET status='running',attempts=attempts+1,updated_at=? WHERE id=? AND status=? AND attempts=?",timestamp,job.id,job.status,job.attempts);
 if(claim.meta.changes!==1)return {status:'claimed_elsewhere'};
 let run,error=null;
 try{run=await analyzeProduct(db,env,data,meta,job.product_id,true);error=run.error_code||(run.status==='validation_failed'?'PATTERN_VALIDATION_FAILED':null);}catch(e){error=e.status===409?'PATTERN_BUSY':'PATTERN_BATCH_ERROR';}
 const attempts=job.attempts+1,transient=/MODEL_HTTP_(429|502|503|504)|MODEL_(TIMEOUT|NETWORK_ERROR)|PATTERN_BUSY|INTERRUPTED/.test(error||'');
 const status=run?.status==='completed'?'completed':transient&&attempts<3?'retry':'failed';
 // Rate limits wait longer; no tight retry loop and no invented replacement response.
 const delay=error==='MODEL_HTTP_429'?3600000:attempts*600000;
 await db.run('UPDATE product_pattern_jobs SET status=?,next_at=?,updated_at=?,error_code=?,run_id=? WHERE id=? AND status=? AND attempts=?',status,new Date(at.getTime()+delay).toISOString(),now(),error,run?.id||null,job.id,'running',attempts);
 return {status,product_id:job.product_id,error_code:error};
}
export async function batchRoute(db,env,data,meta,path,method){
 if(!meta)fault(409,'실제 수집 자료가 필요합니다');
 if(path.length===3&&method==='POST'){await enqueuePatterns(db,env,data,meta);return batchStatus(db,env,data,meta);}
 if(path.length===3&&method==='GET')return batchStatus(db,env,data,meta);
 fault(404,'배치 경로를 확인하세요');
}
