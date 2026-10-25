window.CMOWeekly=(()=>{
 let data=null,error='',pending=null;
 const h=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 function load({renderView=true}={}){
  if(pending)return pending;error='';
  pending=(async()=>{
   try{data=await liveApi('/mvp/weekly-tasks');}catch(e){data=null;error=e.message;}
   finally{pending=null;if(renderView&&state.screen==='overview')render();}
  })();
  return pending;
 }
 function card(t){return `<article class="weekly-card"><div class="weekly-card-top"><span class="weekly-rank">${t.rank}</span><span class="badge gray">작업 후보 · 실행안 검토 전</span></div><div class="weekly-product">${t.image_url?`<img src="${h(t.image_url)}" alt="" loading="lazy">`:''}<p>${h(t.product_name)}</p></div><h3>${h(t.title)}</h3><p>${h(t.reason)}</p><div class="weekly-follow"><b>적용 후 확인</b><span>${t.follow_up_metrics.map(m=>h(m.label)).join(' · ')}</span><small>적용 당일을 빼고 전후 7일 비교 · 적용 후 8일째 확인</small></div><button class="btn small" data-weekly-task="${h(t.task_id)}">실행안 검토 ${icon('arrow',16)}</button></article>`;}
 function renderPlan(){
  if(error)return `<section class="weekly-section"><h2>이번 주 할 일</h2><p role="alert">${h(error)}</p><button class="btn secondary small" id="weekly-reload">작업 다시 불러오기</button><p class="muted">아래 상품 목록은 계속 확인할 수 있어요.</p></section>`;
  if(!data)return '<section class="weekly-section" aria-busy="true"><h2>이번 주 할 일</h2><p class="muted" role="status">전체 상품과 진행 중인 일을 비교하고 있어요.</p></section>';
  return `<section class="weekly-section"><div class="section-title"><div><span class="eyebrow">THIS WEEK</span><h2>우선순위가 높은 작업</h2><p>${h(data.week.start)} ~ ${h(data.week.end)} · 전체 ${data.compared_products}개 비교 · 새 작업 ${data.tasks.length}개</p></div><button class="textbtn" id="weekly-reload">다시 확인 ${icon('arrow',16)}</button></div>${data.pending.length?`<div class="weekly-pending"><h3>먼저 이어갈 일</h3>${data.pending.map(p=>`<div><span><b>${h(p.title)}</b><small>${h(p.product_name)} · ${p.status==='planned'?'선택한 작업이에요. 적용 후 완료를 알려주세요.':p.status==='review_due'?'다음 확인 날짜가 됐어요. 전후 자료를 확인해 주세요.':h(p.next_check)+'에 전후 변화를 확인해요.'}</small></span><button class="btn secondary small" data-live-execution="${h(p.execution_id)}">${p.status==='planned'?'적용 기록':'결과 확인'}</button></div>`).join('')}</div>`:''}<div class="weekly-grid">${data.tasks.map(card).join('')}</div>${!data.tasks.length?'<div class="weekly-empty"><b>새로 추천할 작업이 아직 없어요.</b><p>진행 중인 일을 이어가거나 아래에서 상품을 직접 살펴보세요.</p></div>':''}<details class="weekly-basis"><summary>왜 이 일을 먼저 골랐나요?</summary><p>${h(data.selection_note)}</p><p>판매 중지 ${data.skipped.not_on_sale}개 · 진행·선택 기록 ${data.skipped.in_progress}개 · 선정 근거 부족 ${data.skipped.insufficient}개 · 다음 후보 ${data.skipped.deferred||0}개</p><p>${data.limitations.map(h).join(' ')}</p><small>자료 ${h(data.source_period.start)} ~ ${h(data.source_period.end)} · 도메인 기준 ${h(data.policy_version)} · 가게 설정 ${data.planning_revision}</small></details></section>`;
 }
 const opening=new Set();
 async function open(id){
  if(opening.has(id))return;opening.add(id);
  const task=data?.tasks.find(t=>t.task_id===id);if(!task){opening.delete(id);return;}
  const prior=state.current,priorContext=liveContext;
  state.selected=legacyProduct(task.product_id);
  $('#app').innerHTML=loading('선택한 작업의 실행안을 준비하고 있어요.',['기존 답변·상품 원문','구체적인 수정안','출력 검사·품질 검토']);
  try{
   liveContext=await liveApi('/mvp/weekly-tasks/'+encodeURIComponent(id)+'/context',{seller_conditions:{},include_past_cases:true});
   const gen=await CMOGeneration.run(liveContext);
   await Promise.allSettled([refreshLiveRecords(),CMOProductDetail.load(task.product_id,true),CMOProposalFlow.refresh()]);if(state.screen==='decision-result'&&state.current?.generation_id===gen.generation_id)render();
  }catch(e){if(!state.current||state.current===prior){state.current=prior;liveContext=priorContext;if(state.screen==='overview')render();}toast(e.message);}finally{opening.delete(id);}
 }
 function detail(ctx){
  const t=ctx?.analysis?.store_planning?.weekly_task_request;if(!t)return '';
  return `<details class="weekly-chosen"><summary>왜 이 상품을 먼저 골랐나요?</summary><h3>${h(t.title)}</h3><p>${h(t.reason)}</p><p class="muted">다음 확인: ${t.follow_up_metrics.map(m=>h(m.label)).join(' · ')}. 적용 날짜를 기록하면 다음 확인 날짜가 잡혀요.</p></details>`;
 }
 function bind(){document.querySelectorAll('[data-weekly-task]').forEach(b=>b.onclick=()=>open(b.dataset.weeklyTask));$('#weekly-reload')?.addEventListener('click',load);}
 return {load,ready:()=>data!==null||!!error,render:renderPlan,bind,detail};
})();
