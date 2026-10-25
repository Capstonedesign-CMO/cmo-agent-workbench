// Product detail uses aggregated observations and brief seller confirmations.
window.CMOProductDetail=(()=>{
 const cache=new Map(),pending=new Map(),views=new Map();
 const html=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const number=v=>v==null?'미확보':Number(v).toLocaleString('ko-KR',{maximumFractionDigits:2});
 const monthLabel=m=>m.replace('-','년 ')+'월';
 const radio=(name,opts,value)=>`<div class="brief-options">${opts.map(([v,label])=>`<label><input type="radio" name="${html(name)}" value="${html(v)}" ${String(value??'')===v?'checked':''}><span>${html(label)}</span></label>`).join('')}</div>`;
 async function load(pid,force=false){
  if(pending.has(pid))return pending.get(pid);if(cache.has(pid)&&!force)return cache.get(pid);
  pending.set(pid,liveApi('/mvp/products/'+encodeURIComponent(pid)+'/brief').then(d=>{cache.set(pid,d);if(!views.has(pid)){const month=d.calendar.initial_month,peak=d.input.facts.find(f=>f.fact_id==='peak_day_1')?.values.date;views.set(pid,{month,selected:peak?.startsWith(month)?peak:d.calendar.entries.find(e=>e.date.startsWith(month))?.date||month+'-01'});}return d;}).finally(()=>pending.delete(pid)));
  return pending.get(pid);
 }
 function question(q,c){
  const value=c[q.key]??q.saved_value;
  if(q.key==='fulfillment_capacity')return `<fieldset class="brief-question"><legend>주문이 늘어도 더 받을 수 있나요?</legend>${radio(q.key,[['yes','예'],['no','아니오'],['','아직 몰라요']],value==='at_limit'?'no':['enough','some'].includes(value)?'yes':'')}</fieldset>`;
  if(q.key==='ad_budget_flexibility')return `<fieldset class="brief-question"><legend>추가 광고비를 쓸 수 있나요?</legend>${radio(q.key,[['yes','예'],['no','아니오'],['','아직 몰라요']],['none','maintain'].includes(value)?'no':value?'yes':'')}</fieldset>`;
  if(q.type==='multiselect')return `<fieldset class="brief-question"><legend>${html(q.key==='available_actions'?'바꿀 수 있는 것을 골라주세요.':q.label)}</legend><div class="brief-options">${q.options.map(o=>`<label><input type="checkbox" name="${html(q.key)}" value="${html(o.value)}" ${Array.isArray(value)&&value.includes(o.value)?'checked':''}><span>${html(o.label)}</span></label>`).join('')}<label><input type="checkbox" name="${html(q.key)}_none" ${Array.isArray(value)&&!value.length?'checked':''}><span>변경하기 어려워요</span></label></div></fieldset>`;
  if(q.type==='number')return `<div class="field"><label>${html(q.label)}<input type="number" name="${html(q.key)}" min="${q.minimum}" max="${q.maximum}" value="${html(value)}" placeholder="모르면 비워 두세요"></label></div>`;
  return `<fieldset class="brief-question"><legend>${html(q.key==='marketing_goal'?'이번에 가장 원하는 것은 무엇인가요?':q.label)}</legend>${radio(q.key,[...q.options.map(o=>[o.value,o.label]),['','아직 정하지 않았어요']],value)}</fieldset>`;
 }
 const shortQuestion=q=>!/(아니|없|평소|관계없이|비교)/.test(q.label)&&/주문이.*(?:성당|교회).*(?:단체|행사).*(?:기념품|답례품|선물).*주문이었는지/.test(q.label)?'주문이 몰린 주간에 단체 선물 주문이 있었나요?':q.label;
 function summary(d){const w=d.input.facts.find(f=>f.fact_id==='peak_week'),peak=d.input.facts.find(f=>f.fact_id==='peak_day_1');return `<div class="brief-summary"><h3>미리 확인한 판매 기록</h3>${w?`<p><b>${html(w.values.start)} ~ ${html(w.values.end)}</b>에 최초 주문 ${number(w.values.quantity)}개가 담겼어요.</p>`:'<p>주문이 몰린 시기를 판단할 기록이 아직 부족해요.</p>'}${peak?`<p>${html(peak.values.date)}에는 ${number(peak.values.quantity)}개 · 상품주문 ${number(peak.values.product_order_rows)}행이 있었어요.</p>`:''}<small>취소 전 수량 기준 · 상품주문 행 수는 고객 수가 아니에요.</small></div>`;}
 function relationships(d){
  const a=d.associations;if(!a?.pairs?.length)return '';
  return `<section class="product-relations"><div class="relation-heading"><span class="relation-customer" aria-hidden="true"><svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="20" cy="12" r="6"/><path d="M9 34v-5a11 11 0 0 1 22 0v5M7 34h26"/></svg></span><div><h2>함께 담긴 상품</h2><p>이 상품을 산 주문에서 같이 선택한 상품이에요.</p></div></div><small>${html(a.period.start)} ~ ${html(a.period.end)} · 연결된 유료 주문 기준</small>${a.pairs.slice(0,3).map((pair,i)=>`<article class="relation-card"><div class="relation-card-title"><h3>${html(pair.companion_product.name)}</h3><span>${pair.assessment==='experiment_candidate'?'함께 소개할 시험 후보':'아직 사례가 적어요'}</span></div><div class="relation-observation"><strong>${number(pair.metrics.observed_conditional_percent.recent)}<small>%</small></strong><p>이 상품 포함 ${number(pair.metrics.anchor_orders.recent)}건 중<br>함께 담긴 주문 <b>${number(pair.metrics.pair_orders.recent)}건</b> · 연결 구매자 ${number(pair.metrics.pair_customers.recent)}명</p></div><p class="relation-next">${({do_not_introduce:'지금은 함께 소개하는 제안에서 제외해요.',intro_test_ready:'함께 소개할 조건을 확인했어요. 상세 설명에 넣을 문구를 제안할게요.',intro_pilot_ready:'아직 사례는 적지만, 확인한 조건에서 작게 함께 소개해 볼 수 있어요.',explore_only:'소수 주문에서 나온 조합이에요. 함께 소개할 수 있는지와 증정·세트 여부만 알려주세요.',confirm_first:'함께 소개하기 전에 판매·제작 가능 여부와 증정 관계를 확인해 주세요.'})[pair.decision_support.status]}</p><details><summary>집계 기준 보기</summary><p>전체 연결 유효 주문 ${number(a.metrics.eligible_orders.recent)}건에서 계산했어요. 무료·취소·반품·연결 누락이 있는 주문은 제외해요. 옵션은 상품 하나로 세며, 할인이나 증정 관계는 별도 확인이 필요해요. 앞으로의 구매 확률을 예측한 값은 아니에요.${a.coverage_status==='partial'?' 구매자 연결 누락이 있어 전체 주문을 대표하지 못해요.':''}</p></details></article>`).join('')}</section>`;
 }
 function relationshipQuestions(d){
  return (d.associations?.pairs||[]).slice(0,3).map((p,i)=>{
   const answers=p.seller_confirmation,missing=['can_introduce','independent_purchase'].some(k=>answers[k]==='unknown');
   return `<details class="relation-confirm" ${missing&&p.decision_support.status!=='do_not_introduce'&&i===0?'open':''}><summary>${missing?'함께 소개하기 전 이것만 확인해 주세요':'확인한 답변 · 수정하기'} · ${html(p.companion_product.name)}</summary><p class="muted">함께 구매한 주문 수와 비율은 계산했어요. 소개 가능 여부와 증정·세트 여부만 알려주세요.</p><fieldset class="brief-question"><legend>이 상품과 함께 소개하고, 주문이 오면 둘 다 판매할 수 있나요?</legend>${radio('relation_introduce_'+i,[['yes','예'],['no','아니오'],['unknown','모르겠어요']],answers.can_introduce)}</fieldset><fieldset class="brief-question"><legend>두 상품은 증정·의무 세트가 아니라 각각 선택해서 산 상품인가요?</legend>${radio('relation_independent_'+i,[['yes','예'],['no','아니오'],['unknown','모르겠어요']],answers.independent_purchase)}</fieldset></details>`;
  }).join('');
 }
 function renderBrief(p,productAside){
  const d=cache.get(p.id);
  if(!d)return `<div class="container pagehead">${bread(shortName(p))}</div><section class="container workflow"><h2>상품 기록을 확인하고 있어요.</h2><p>입력할 내용을 줄이기 위해 미리 분석한 정보를 불러옵니다.</p><p class="error" id="brief-load-error"></p><button class="btn secondary" id="brief-reload">다시 불러오기</button></section>`;
  const c=d.seller_state.seller_conditions;
  return `<div class="container pagehead">${bread(shortName(p))}</div><section class="container workflow"><div class="workflow-layout">${productAside}<div class="result-panel">${CMOReview.render(d.cmo_review,p.id)}<form id="analysis-form" class="brief-form cmo-generate"><span class="eyebrow">NEXT · 실행 제안</span><h2>바꿀 위치와 문구까지 확인해요</h2><p>상품 원문과 판매 기록을 바탕으로 실행안 한 가지를 골라요. 수정 문구와 다음 확인 지표를 검토한 뒤 적용 여부를 기록할 수 있어요.</p><details class="cmo-optional cmo-settings-form"><summary>운영 조건·행사 일정 직접 수정 (선택)</summary><p class="muted">모르면 비워 두세요. 여기서 모두 답할 필요는 없어요.</p>${d.questions.map(q=>question(q,c)).join('')}<label class="checkrow"><input type="checkbox" id="brief-event-toggle"><span>다가오는 행사·홍보 일정을 알고 있어요.</span></label><div id="brief-event-fields" hidden><div class="field"><label>어떤 일정인가요?<input name="event_title" maxlength="100" placeholder="예: 성당 행사 선물 준비"></label></div><div class="field-grid"><div class="field"><label>행사·홍보 날짜<input type="date" name="event_date"></label></div><div class="field"><label>며칠 전에 준비해야 하나요?<input type="number" name="event_lead" min="0" max="365" placeholder="모르면 비워 두세요"></label></div></div><p class="muted">직접 확인한 일정만 캘린더에 표시해요.</p></div><details class="brief-extra"><summary>정확한 예산·제작 기간을 알려주고 싶어요 (선택)</summary><div class="field-grid"><div class="field"><label>추가 광고 예산 (원)<input name="exact_budget" type="number" min="0" step="1" value="${html(c.advertising_budget_won)}"></label></div><div class="field"><label>주당 추가 공급 (개)<input name="exact_capacity" type="number" min="0" step="1" value="${html(c.additional_weekly_capacity)}"></label></div><div class="field"><label>제작·공급 기간 (일)<input name="exact_lead" type="number" min="0" step="1" value="${html(c.lead_time_days)}"></label></div></div></details><button class="btn secondary" type="button" id="brief-save">수정한 조건·일정 저장</button></details><p class="error" id="generation-error" role="alert"></p><div class="form-actions"><button class="btn" type="submit">실행 제안 검토 ${icon('arrow')}</button></div></form><div class="cmo-supporting"><details class="cmo-optional"><summary>판매 시점·함께 담긴 상품 자세히 보기</summary>${summary(d)}${relationships(d)}</details><details class="cmo-optional"><summary>판매·준비 캘린더 보기</summary>${calendar(p.id)}</details></div></div></div></section>`;
 }
 function calendar(pid){
  const d=cache.get(pid);if(!d)return '';
  const v=views.get(pid),entries=d.calendar.entries,[y,m]=v.month.split('-').map(Number),start=new Date(Date.UTC(y,m-1,1)),offset=(start.getUTCDay()+6)%7,last=new Date(Date.UTC(y,m,0)).getUTCDate();
  const cells=Array.from({length:offset},()=>'<span class="calendar-blank" aria-hidden="true"></span>');
  for(let day=1;day<=last;day++){
   const date=v.month+'-'+String(day).padStart(2,'0'),items=entries.filter(e=>e.date===date),obs=items.find(e=>e.kind==='observation'),focus=items.find(e=>e.tone==='red')||items.find(e=>e.tone==='green')||items.find(e=>e.tone==='yellow');
   const tone=focus?.tone||(!obs||obs.quantity==null?'gray':'neutral'),label=focus?.title||(!obs||obs.quantity==null?'관측 자료 없음':'주문 기록');
   cells.push(`<button type="button" class="calendar-day ${tone} ${date===v.selected?'selected':''}" data-calendar-date="${date}" aria-label="${date} · ${html(label)}${obs?.quantity!=null?' · 최초 주문 '+number(obs.quantity)+'개':''}" ${date===v.selected?'aria-pressed="true"':''}><span>${day}</span>${obs?.quantity!=null?`<small>${number(obs.quantity)}개</small>`:'<small>—</small>'}${focus?'<i aria-hidden="true"></i>':''}</button>`);
  }
  const selected=entries.filter(e=>e.date===v.selected),obs=selected.find(e=>e.kind==='observation');
  return `<section class="product-calendar" data-calendar-product="${html(pid)}"><div class="calendar-heading"><h2>이 상품의 판매·준비 캘린더</h2><div><button type="button" data-calendar-month="-1" aria-label="이전 달"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg></button><b>${html(monthLabel(v.month))}</b><button type="button" data-calendar-month="1" aria-label="다음 달"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button></div></div>${d.input.facts.find(f=>f.fact_id==='coverage')?`<p class="bottom-note">${html(d.input.facts.find(f=>f.fact_id==='coverage').values.expected_days)}일 판매 기록 · ${html(d.input.facts.find(f=>f.fact_id==='coverage').values.start)} ~ ${html(d.input.facts.find(f=>f.fact_id==='coverage').values.end)}</p>`:''}<div class="calendar-legend"><span><i class="green"></i>확인한 일정</span><span><i class="yellow"></i>주문 몰림 · 이유 확인</span><span><i class="red"></i>준비·여력 확인 필요</span><span><i class="gray"></i>관측 자료 없음</span></div><div class="calendar-grid" aria-label="상품별 월간 캘린더">${['월','화','수','목','금','토','일'].map(s=>`<span class="calendar-weekday">${s}</span>`).join('')}${cells.join('')}</div><div class="calendar-detail"><b>${html(v.selected)}</b>${obs?.quantity!=null?`<p>최초 주문 ${number(obs.quantity)}개 · 상품주문 ${number(obs.product_order_rows)}행${obs.remaining_quantity!=null?' · 잔여 '+number(obs.remaining_quantity)+'개':''}</p>`:'<p>이날의 주문 기록은 아직 없어요.</p>'}${selected.filter(e=>e.kind!=='observation').map(e=>`<p>${html(e.title)}${e.kind==='preparation'?' · 행사 '+html(e.event_date):''}${e.description?' · '+html(e.description):''}</p>${e.kind==='event'?`<button type="button" class="textbtn" data-calendar-cancel="${html(e.id)}">이 일정 취소</button>`:''}${e.execution_id?`<button type="button" class="textbtn" data-live-execution="${html(e.execution_id)}">실행 기록 보기</button>`:''}`).join('')}${selected.some(e=>e.kind==='observation'&&e.tone==='yellow')?'<p>주문이 가장 많았던 날 중 하나예요. 당시 판매 상황을 아래에서 확인해 주세요.</p>':''}</div><p class="bottom-note">노란색은 과거 관측, 초록색은 사장님이 확인한 일정이에요. 미래 판매량을 예측한 표시가 아니에요.${d.run?.status==='completed'?'':' 상품의 이유 분석은 '+(({provider_failed:'호출 실패',validation_failed:'검토 필요',running:'진행 중'})[d.run?.status]||'대기')+' 상태이거나 새벽 분석 대기 중이에요.'}</p></section>`;
 }
 function read(pid,form){
  const d=cache.get(pid),c={...d.seller_state.seller_conditions},fd=new FormData(form),get=k=>fd.get(k)||'',edited=form.dataset.changedNames?new Set(JSON.parse(form.dataset.changedNames)):null;
  for(const q of d.questions){
   if(edited&&!edited.has(q.key)&&!edited.has(q.key+'_none'))continue;
   if(!form.querySelector('[name="'+q.key+'"]')&&!form.querySelector('[name="'+q.key+'_none"]'))continue;
   const x=get(q.key);
   if(q.key==='fulfillment_capacity'){c[q.key]=x==='no'?'at_limit':x==='yes'?(['some','enough'].includes(c[q.key])?c[q.key]:'enough'):null;if(x==='no')c.additional_weekly_capacity=0;}
   else if(q.key==='ad_budget_flexibility'){c[q.key]=x==='no'?'none':x==='yes'?'small':null;if(x==='no')c.advertising_budget_won='0';}
   else if(q.type==='multiselect')c[q.key]=fd.has(q.key+'_none')?[]:fd.getAll(q.key).length?fd.getAll(q.key):null;
   else c[q.key]=x===''?null:q.type==='number'?Number(x):x;
  }
  if(form.querySelector('[name="followup_goal"]')&&get('followup_goal').trim())c.goal=get('followup_goal').trim();
  const goal=d.questions.find(q=>q.key==='marketing_goal');if(goal&&(!edited||edited.has('marketing_goal'))&&form.querySelector('[name="marketing_goal"]'))c.goal=goal.options.find(o=>o.value===c.marketing_goal)?.label||null;
  for(const [field,key] of [['exact_budget','advertising_budget_won'],['exact_capacity','additional_weekly_capacity'],['exact_lead','lead_time_days']]){if((edited&&!edited.has(field))||!form.querySelector('[name="'+field+'"]'))continue;const x=get(field);if(x!==''&&!(key==='additional_weekly_capacity'&&get('fulfillment_capacity')==='no')&&!(key==='advertising_budget_won'&&get('ad_budget_flexibility')==='no'))c[key]=key==='advertising_budget_won'?x:Number(x);else if(x===''&&!(key==='additional_weekly_capacity'&&get('fulfillment_capacity')==='no')&&!(key==='advertising_budget_won'&&get('ad_budget_flexibility')==='no'))c[key]=null;}
  const body={revision:d.seller_state.revision,seller_conditions:c,pattern_answers:d.pattern_questions.filter(q=>form.querySelector('[name="'+q.key+'"]')).map(q=>({run_id:q.run_id,hypothesis_index:q.hypothesis_index,value:get(q.key)||'unknown'}))};
  body.association_answers=(d.associations?.pairs||[]).slice(0,3).flatMap((p,i)=>{
   const a='relation_introduce_'+i,b='relation_independent_'+i;
   if(!form.querySelector('[name="'+a+'"]')&&!form.querySelector('[name="'+b+'"]'))return [];
   return [{snapshot_id:d.associations.snapshot_id,pair_key:p.pair_key,can_introduce:form.querySelector('[name="'+a+'"]')?(get(a)||'unknown'):p.seller_confirmation.can_introduce,independent_purchase:form.querySelector('[name="'+b+'"]')?(get(b)||'unknown'):p.seller_confirmation.independent_purchase}];
  });
  const note=get('followup_note').trim();if(note){const notes=[c.notes,'판매자 추가 답변: '+note].filter(Boolean).join('\n');if(notes.length>2000)throw Error('저장된 메모와 추가 답변이 너무 길어요. 답변을 더 짧게 적어주세요.');c.notes=notes;}
  if(form.querySelector('#brief-event-toggle')?.checked){if(!get('event_date')||!get('event_title').trim())throw Error('행사 이름과 확인한 날짜만 입력해 주세요.');body.event={id:form.dataset.eventId||(form.dataset.eventId='evt_'+crypto.randomUUID()),date:get('event_date'),title:get('event_title').trim(),lead_days:get('event_lead')===''?null:Number(get('event_lead'))};}
  return body;
 }
 async function save(pid,generate){
  const form=document.querySelector('#analysis-form');if(form.dataset.busy)return;form.dataset.busy='true';form.querySelectorAll('button').forEach(b=>b.disabled=true);
  try{let next=cache.get(pid);if(!generate||form.dataset.dirty==='true'){const body=read(pid,form);next=await liveApi('/mvp/products/'+encodeURIComponent(pid)+'/brief',body);cache.set(pid,next);if(body.event){const v=views.get(pid);v.month=body.event.date.slice(0,7);v.selected=body.event.date;}}if(generate)await processGeneration('decision',{seller_conditions:next.seller_state.seller_conditions,pastCases:'on'});else{render();toast('조건과 일정을 저장했어요.');}}
  catch(e){const error=document.querySelector('#generation-error');if(error)error.textContent=e.message;}
  finally{delete form.dataset.busy;form.querySelectorAll('button').forEach(b=>b.disabled=false);}
 }
 function bindCalendar(pid){
  const root=document.querySelector('[data-calendar-product="'+CSS.escape(pid)+'"]');if(!root)return;
  const redraw=()=>{root.outerHTML=calendar(pid);bindCalendar(pid);};
  root.querySelectorAll('[data-calendar-date]').forEach(b=>b.onclick=()=>{views.get(pid).selected=b.dataset.calendarDate;redraw();});
  root.querySelectorAll('[data-calendar-month]').forEach(b=>b.onclick=()=>{const v=views.get(pid),[y,m]=v.month.split('-').map(Number);v.month=new Date(Date.UTC(y,m-1+Number(b.dataset.calendarMonth),1)).toISOString().slice(0,7);redraw();});
  root.querySelectorAll('[data-calendar-cancel]').forEach(b=>b.onclick=async()=>{try{cache.set(pid,await liveApi('/mvp/products/'+encodeURIComponent(pid)+'/brief',{revision:cache.get(pid).seller_state.revision,cancel_event_id:b.dataset.calendarCancel}));redraw();}catch(e){toast(e.message);}});
  root.querySelectorAll('[data-live-execution]').forEach(b=>b.onclick=()=>executionDetails(b.dataset.liveExecution));
 }
 function bind(p){
  if(!p)return;const pid=p.id;
  if(!cache.has(pid)){load(pid).then(()=>{if(state.selected?.id===pid&&state.screen==='questions')render();}).catch(e=>{const el=document.querySelector('#brief-load-error');if(el)el.textContent=e.message;});}
  document.querySelector('#brief-reload')?.addEventListener('click',()=>load(pid,true).then(()=>render()).catch(e=>toast(e.message)));
  bindCalendar(pid);
  if(typeof CMOProductStory!=='undefined'){const review=cache.get(pid)?.cmo_review;CMOProductStory.bind(review?.product_story,pid);}
  const form=document.querySelector('#analysis-form');if(!form)return;
  form.dataset.changedNames='[]';const mark=e=>{if(!e.target.matches('input,textarea,select'))return;form.dataset.dirty='true';form.dataset.changedNames=JSON.stringify([...new Set([...JSON.parse(form.dataset.changedNames),e.target.name])]);};form.addEventListener('input',mark);form.addEventListener('change',mark);form.onsubmit=e=>{e.preventDefault();return save(pid,true);};document.querySelector('#brief-save').onclick=()=>save(pid,false);
  document.querySelector('#brief-event-toggle').onchange=e=>{document.querySelector('#brief-event-fields').hidden=!e.target.checked;};
  const none=form.querySelector('[name="available_actions_none"]');none?.addEventListener('change',()=>{if(none.checked)form.querySelectorAll('[name="available_actions"]').forEach(e=>e.checked=false);});form.querySelectorAll('[name="available_actions"]').forEach(e=>e.onchange=()=>{if(e.checked&&none)none.checked=false;});
 }
 async function submitAnswers(pid,form){const next=await liveApi('/mvp/products/'+encodeURIComponent(pid)+'/brief',read(pid,form));cache.set(pid,next);return next;}
 return {load,render:renderBrief,calendar,bind,bindCalendar,read,question,radio,get:pid=>cache.get(pid),submitAnswers};
})();
