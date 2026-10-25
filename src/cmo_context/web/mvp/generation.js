// Read progress without exposing unvalidated model text or replaying a paid POST.
window.CMOGeneration=(()=>{
 const running=new Map();let ticker;
 const stages={generating:'실행안을 작성하고 있어요',reviewing:'수정 문구와 근거를 확인하고 있어요',rewriting:'확인된 문제를 반영해 다시 작성하고 있어요'};
 function panel(record){
  const stage=record.progress?.stage||'generating',attempt=record.progress?.attempt||1;
  return `<section class="generation-progress" aria-live="polite" aria-busy="true"><div class="generation-progress-title"><span class="generation-spinner" aria-hidden="true"></span><h3>${stages[stage]||stages.generating}</h3></div><p>${attempt>1?'첫 검토에서 보완할 부분이 있어 수정 중이에요.':'상품 원문과 판매 기록을 바탕으로 검토하고 있어요.'}</p><p class="muted"><span id="generation-elapsed">${elapsed(record)}초</span> 경과 · 다른 상품을 보는 동안에도 검토는 이어져요.</p><button class="btn secondary small" data-nav="catalog">다른 상품 보기</button></section>`;
 }
 const elapsed=r=>Math.max(0,Math.floor((Date.now()-Date.parse(r.created_at))/1000));
 function remember(record){
  const index=liveRecordData.generations.findIndex(r=>r.generation_id===record.generation_id);
  if(index<0)liveRecordData.generations.unshift(record);else liveRecordData.generations[index]=record;
  records=liveRecordData.generations;
 }
 function startTicker(){if(ticker)return;ticker=setInterval(()=>{const el=document.querySelector('#generation-elapsed');if(el&&state.current?.status==='pending')el.textContent=elapsed(state.current)+'초';},1000);}
 async function run(context,{fresh=false}={}){
  const key=context.context_id;
  if(running.has(key))return running.get(key);
  let selectedId=null,terminal=null;
  const show=record=>{
   remember(record);
   if(!selectedId){selectedId=record.generation_id;state.current=record;liveContext=context;state.selected=legacyProduct(record.product_id);navigate('decision-result');startTicker();}
   else if(state.current?.generation_id===record.generation_id){state.current=record;if(state.screen==='decision-result')render();}
  };
  const job=(async()=>{
   const controller=new AbortController(),headerTimer=setTimeout(()=>controller.abort(),20000);let response;
   try{response=await fetch('/generations?stream=1'+(fresh?'&fresh=1':''),{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({context_id:key})});}finally{clearTimeout(headerTimer);}
   if(!response.ok||!response.headers.get('Content-Type')?.includes('application/x-ndjson')){let record;try{record=JSON.parse(await response.text());}catch{throw Error('실행안 응답을 확인하지 못했습니다. 결과 보관함을 확인해 주세요.');}if(!response.ok)throw Error(record.detail||'검토 요청을 완료하지 못했습니다.');show(record);return record;}
   const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
   const consume=line=>{if(!line.trim())return;const event=JSON.parse(line);if(event.type==='error')throw Error(event.message);if(event.record){show(event.record);if(event.type==='result')terminal=event.record;}};
   try{while(true){let readTimer;const {value,done}=await Promise.race([reader.read(),new Promise((_,reject)=>{readTimer=setTimeout(()=>reject(Error('검토 연결이 멈췄습니다.')),45000);})]).finally(()=>clearTimeout(readTimer));buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});if(buffer.length>1000000)throw Error('응답 크기를 확인하지 못했습니다.');let newline;while((newline=buffer.indexOf('\n'))>=0){consume(buffer.slice(0,newline));buffer=buffer.slice(newline+1);}if(done){if(buffer.trim())consume(buffer);break;}}}
   catch(error){await reader.cancel().catch(()=>{});if(!selectedId)throw error;toast('연결이 끊겨 저장된 검토 기록을 확인하고 있어요.');}
   finally{reader.releaseLock();}
   // A second tab shares the active run; reconnect through read-only status requests.
   if(!terminal||terminal.status==='pending'){
    const until=Date.now()+180000;
    while(Date.now()<until){const record=await liveApi('/generations/'+selectedId);show(record);if(record.status!=='pending'){terminal=record;break;}await new Promise(resolve=>setTimeout(resolve,2500));}
    if(!terminal||terminal.status==='pending')throw Error('검토가 오래 멈춰 있습니다. 결과 보관함에서 상태를 확인해 주세요. 같은 요청을 자동 재실행하지 않았습니다.');
   }
   if(state.screen!=='decision-result'||state.current?.generation_id!==terminal.generation_id)toast(terminal.status==='completed'?'실행안 검토가 끝났어요. 결과 보관함에서 확인할 수 있어요.':'실행안 검토 결과가 저장됐어요. 결과 보관함에서 확인해 주세요.');
   return terminal;
  })();
  running.set(key,job);
  try{return await job;}finally{running.delete(key);if(!running.size){clearInterval(ticker);ticker=null;}}
 }
 return {run,panel};
})();
