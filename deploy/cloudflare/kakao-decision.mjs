import {fingerprint,startComparison,savedComparison} from './mvp-v2-compare.mjs';
// Uses the existing comparison cache and its atomic paid-call reservation.
export async function selectKakaoActions(overview,args,env,ctx){
 if(!overview||args?.snapshot_id!==overview.snapshot.id)return {status:'stale'};
 const product=overview.top3.find(p=>p.product_id===args.product_id);
 if(!product)return {status:'unavailable'};
 const key=await fingerprint(product,'jev'),tasks=[];
 let result=await startComparison(product,'jev',env,{waitUntil(task){tasks.push(task);ctx.waitUntil(task);}});
 await Promise.all(tasks);
 if(tasks.length)result=await savedComparison(env,key);
 // Another request may own the reservation. Wait for that result, never start another call.
 const deadline=Date.now()+23000;
 while(result.status==='pending'&&Date.now()<deadline){
  await new Promise(resolve=>setTimeout(resolve,350));result=await savedComparison(env,key);
 }
 return {...result,cache_key:key,product_id:product.product_id,snapshot_id:overview.snapshot.id};
}
export function withJevActions(overview,result){
 if(result?.status!=='completed'||result.snapshot_id!==overview.snapshot.id)throw Error('SELECTION_NOT_READY');
 const product=overview.top3.find(p=>p.product_id===result.product_id);
 if(!product)throw Error('SELECTION_PRODUCT_MISMATCH');
 const pool=product.comparison_candidates||[],eligible=pool.filter(a=>a.readiness?.status!=='blocked');
 const ids=result.action_ids;
 if(!Array.isArray(ids)||ids.length>4||new Set(ids).size!==ids.length||ids.some(id=>!eligible.some(a=>a.id===id)))throw Error('INVALID_SELECTION_IDS');
 if(result.model_called&&(!['jev-1.13','jev-1.13.0'].includes(result.model)||eligible.some(a=>!Number.isFinite(result.scores?.[a.id])||result.scores[a.id]<0||result.scores[a.id]>3)))throw Error('INVALID_SELECTION_SCORES');
 if(!result.model_called&&(eligible.length>1||ids.length!==eligible.length))throw Error('INVALID_SINGLE_CANDIDATE');
 // Score 2 is the existing rubric's "grounded, worth reviewing" anchor.
 const actions=ids.filter(id=>!result.model_called||result.scores[id]>=2).map(id=>eligible.find(a=>a.id===id));
 const selector={method:result.model_called?'jev_score':'single_candidate',model:result.model||null,model_called:!!result.model_called,
  cache_key:result.cache_key,snapshot_id:result.snapshot_id,candidate_ids:eligible.map(a=>a.id),action_ids:actions.map(a=>a.id),
  scores:result.scores,...(result.ranking_scores?{ranking_scores:result.ranking_scores,feedback_adjustments:result.feedback_adjustments,ranking_method:result.ranking_method}:{}),seconds:result.seconds,created_at:result.created_at,min_score:2};
 return {...overview,top3:overview.top3.map(p=>p===product?{...p,actions,selector}:p)};
}
export async function requestJevOverview(overview,productId,binding){
 if(!binding)throw Error('JEV_NOT_CONNECTED');
 const result=await binding.selectActions({snapshot_id:overview.snapshot.id,product_id:productId});
 const product=overview.top3.find(p=>p.product_id===productId);
 if(result?.status==='completed'&&(!product||result.cache_key!==await fingerprint(product,'jev')))throw Error('SELECTION_INPUT_MISMATCH');
 return withJevActions(overview,result);
}
// A slow first inference can finish via Kakao Callback without a second seller tap.
// reserve/render use session compare-and-swap so an old answer cannot overwrite a new turn.
export async function decisionReply({selection,ctx,callback,reserve,render,failed,deliver,fastMs=900}){
 let timer;
 const pending=selection.then(value=>({value}),()=>({failed:true}));
 const fast=await Promise.race([pending,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),fastMs);})]);clearTimeout(timer);
 if(fast)return fast.failed?failed():(await render(fast.value,false)).response;
 if(!callback){ctx.waitUntil(pending);return {version:'2.0',template:{outputs:[{simpleText:{text:'작업 후보를 비교하고 있어요. 잠시 뒤 오늘의 제안에서 상품을 다시 선택해 주세요.'}}]}};}
 if(!await reserve())return failed();
 ctx.waitUntil((async()=>{
  const selected=await pending;
  const turn=selected.failed?await render(null,true):await render(selected.value,true);
  if(!turn.saved)return;
  await deliver(callback,turn.response);
 })().catch(()=>console.error('KAKAO_DECISION_DELIVERY_FAILED')));
 return {version:'2.0',useCallback:true,data:{text:'이 상품의 자료로 작업 후보를 비교하고 있어요. 추천을 고르면 이 채팅으로 보내드릴게요.'}};
}
export async function requestStoreJevOverview(overview,binding){
 const results=await Promise.allSettled(overview.top3.map(p=>requestJevOverview(overview,p.product_id,binding)));
 return {...overview,seller_flow:'store-brief.v1',top3:overview.top3.map((p,i)=>results[i].status==='fulfilled'?
  results[i].value.top3.find(x=>x.product_id===p.product_id):{...p,actions:[],selector:{method:'unavailable',model_called:false}}),
  selection_unavailable:results.filter(r=>r.status==='rejected').length};
}
