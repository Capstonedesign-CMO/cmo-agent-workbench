// Stream progress and independently reconcile saved results. Recovery never repeats a paid POST.
window.CMOGeneration=(()=>{
 const running=new Map(),problems=new Map();let ticker;
 const stages={generating:'실행안을 작성하고 있어요',reviewing:'수정 문구와 근거를 확인하고 있어요',rewriting:'확인된 문제를 반영해 다시 작성하고 있어요'};
 const elapsed=r=>Math.max(0,Math.floor((Date.now()-Date.parse(r.created_at))/1000));
 function panel(record){
  const problem=problems.get(record.generation_id),stage=record.progress?.stage||'generating',attempt=record.progress?.attempt||1;
  if(problem)return `<section class="generation-progress" aria-live="polite" aria-busy="false"><h3>검토 결과를 다시 확인해 주세요</h3><p>${esc(problem)}</p><p class="muted">입력한 내용은 저장돼 있어요. 아래 버튼은 저장된 결과만 확인해요.</p><button class="btn secondary small" id="generation-reconnect">저장된 결과 확인</button></section>`;
  return `<section class="generation-progress" aria-live="polite" aria-busy="true"><div class="generation-progress-title"><span class="generation-spinner" aria-hidden="true"></span><h3>${stages[stage]||stages.generating}</h3></div><p>${attempt>1?'첫 검사에서 보완할 부분이 있어 수정 중이에요.':'상품 원문과 판매 기록을 바탕으로 검토하고 있어요.'}</p><p class="muted"><span id="generation-elapsed">${elapsed(record)}초</span> 경과 · 완료된 결과를 자동으로 확인해요.</p><button class="btn secondary small" data-nav="catalog">다른 상품 보기</button></section>`;
 }
 function remember(record){
  const index=liveRecordData.generations.findIndex(r=>r.generation_id===record.generation_id);
  if(index<0)liveRecordData.generations.unshift(record);else liveRecordData.generations[index]=record;
  records=liveRecordData.generations;
 }
 function startTicker(){if(ticker)return;ticker=setInterval(()=>{const el=document.querySelector('#generation-elapsed');if(el&&state.current?.status==='pending')el.textContent=elapsed(state.current)+'초';},1000);}
 async function saved(id,signal){
  const response=await fetch('/generations/'+encodeURIComponent(id),{signal,cache:'no-store'});
  const record=await response.json();
  if(!response.ok)throw Error(record.detail||'저장된 결과에 연결하지 못했어요.');
  if(record.generation_id!==id||!record.status)throw Error('저장된 결과를 확인하지 못했어요.');
  return record;
 }
 async function track(context,{fresh=false,record:initial=null}={}){
  const key=context.context_id;
  if(running.has(key))return running.get(key);
  let selectedId=null,terminal=null,pollTimer,deadline,reader,stopped=false,failures=0;
  const controllers=new Set(),streamController=new AbortController();controllers.add(streamController);
  let resolveResult,rejectResult;
  const result=new Promise((resolve,reject)=>{resolveResult=resolve;rejectResult=reject;});
  const show=record=>{
   if(stopped||(terminal&&record.status==='pending'))return;
   problems.delete(record.generation_id);remember(record);
   if(!selectedId){selectedId=record.generation_id;if(!initial){state.current=record;liveContext=context;state.selected=legacyProduct(record.product_id);navigate('decision-result');}startTicker();pollTimer=setTimeout(poll,4000);}
   if(state.current?.generation_id===record.generation_id){state.current=record;if(state.screen==='decision-result')render();}
   if(record.status!=='pending'){terminal=record;resolveResult(record);}
  };
  const poll=async()=>{
   if(stopped||terminal||!selectedId)return;
   const controller=new AbortController();controllers.add(controller);
   const timer=setTimeout(()=>controller.abort(),12000);
   try{show(await saved(selectedId,controller.signal));failures=0;}
   catch{if(++failures>=3){rejectResult(Error('서버와의 연결이 끊겨 결과를 확인하지 못했어요.'));return;}}
   finally{clearTimeout(timer);controllers.delete(controller);}
   if(!stopped&&!terminal)pollTimer=setTimeout(poll,4000);
  };
  const readStream=async()=>{
   const headerTimer=setTimeout(()=>streamController.abort(),20000);let response;
   try{response=await fetch('/generations?stream=1'+(fresh?'&fresh=1':''),{method:'POST',signal:streamController.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({context_id:key})});}finally{clearTimeout(headerTimer);}
   if(!response.ok||!response.headers.get('Content-Type')?.includes('application/x-ndjson')){
    const record=await response.json();if(!response.ok)throw Error(record.detail||'검토 요청을 완료하지 못했어요.');show(record);return result;
   }
   reader=response.body.getReader();const decoder=new TextDecoder();let buffer='';
   const consume=line=>{if(!line.trim())return;const event=JSON.parse(line);if(event.type==='error')throw Error(event.message);if(event.record)show(event.record);};
   while(!stopped&&!terminal){
    let timer;const {value,done}=await Promise.race([reader.read(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('검토 연결이 멈췄어요.')),45000);})]).finally(()=>clearTimeout(timer));
    buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});if(buffer.length>1000000)throw Error('응답 크기를 확인하지 못했어요.');
    let newline;while((newline=buffer.indexOf('\n'))>=0){consume(buffer.slice(0,newline));buffer=buffer.slice(newline+1);}
    if(done){if(buffer.trim())consume(buffer);break;}
   }
   if(!selectedId)throw Error('검토 요청의 접수 여부를 확인하지 못했어요.');
   return result;
  };
  const job=(async()=>{
   try{
    deadline=setTimeout(()=>rejectResult(Error('검토가 오래 걸려 자동 확인을 멈췄어요. 잠시 후 저장된 결과를 확인해 주세요.')),300000);
    const stream=initial?(show(initial),result):readStream().catch(error=>{if(!selectedId)throw error;return result;});
    const completed=await Promise.race([stream,result]);
    if(state.screen!=='decision-result'||state.current?.generation_id!==completed.generation_id)toast(completed.status==='completed'?'실행안 검토가 끝났어요. 결과 보관함에서 확인할 수 있어요.':'실행안 검토 결과가 저장됐어요. 결과 보관함에서 확인해 주세요.');
    return completed;
   }catch(error){
    if(selectedId&&!terminal){
     problems.set(selectedId,error.message);if(state.screen==='decision-result'&&state.current?.generation_id===selectedId)render();
    }
    throw error;
   }finally{
    stopped=true;clearTimeout(pollTimer);clearTimeout(deadline);for(const c of controllers)c.abort();
    if(reader)void reader.cancel().catch(()=>{});
   }
  })();
  running.set(key,job);
  try{return await job;}finally{running.delete(key);if(!running.size){clearInterval(ticker);ticker=null;}}
 }
 function bind(){
  const record=state.current;if(record?.status!=='pending')return;
  const resume=()=>{problems.delete(record.generation_id);void track({context_id:record.context_id},{record}).catch(()=>{});};
  document.querySelector('#generation-reconnect')?.addEventListener('click',resume);
  if(!problems.has(record.generation_id)&&!running.has(record.context_id))queueMicrotask(resume);
 }
 return {run:track,panel,bind,connectionLost:record=>problems.has(record.generation_id)};
})();
