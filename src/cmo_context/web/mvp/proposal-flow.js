// Proposal → only missing answers → explicit application → collected observation.
window.CMOProposalFlow=(()=>{
 const html=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 let lab=null,labError='',pending=null;
 const missing=v=>v==null||v===''||v==='unknown';
 function requests(g){
  if(g.status==='completed'&&g.result?.type==='hold')return g.result.required_information||[];
  return (g.validation?.issues||[]).filter(i=>i.code==='MISSING_CONDITION'&&!/execution_plan\/(target|current_text|replacement_text)|numeric_claims/.test(i.path||'')&&/seller_conditions|독립|조합|함께.*판매|예산|공급|운영 정보/.test((i.path||'')+' '+i.message)).map(i=>i.message);
 }
 function questions(g,d){
  if(!d)return {fields:[],notes:[]};
  const fields=new Map(),notes=[],c=d.seller_state.seller_conditions;
  if(g.result?.type==='hold'&&requests(g).length&&requests(g).every(t=>/목표/.test(t))&&d.decision_readiness?.copy_draft_available)return {fields:[],notes:[]};
  const goal=d.questions.find(q=>q.key==='marketing_goal');
  if(requests(g).some(t=>/목표/.test(t))&&missing(c.goal))return {fields:goal?[{kind:'domain',q:goal}]:[{kind:'short-goal',name:'followup_goal',label:'이번 상품에서 원하는 결과를 한 줄로 알려주세요.'}],notes:[]};
  for(const request of requests(g)){
   const text=String(request);let matched=false;
   const add=key=>{matched=true;const q=d.questions.find(q=>q.key===key);if(key==='marketing_goal'&&!missing(c.goal))return;if(q&&missing(c[key]??q.saved_value))fields.set(key,{kind:'domain',q});};
   if(/목표|원하는/.test(text))add('marketing_goal');
   if(/공급|제작.*여력|추가.*주문|주문.*더/.test(text)&&!/독립|함께|조합/.test(text))add('fulfillment_capacity');
   if(/예산|광고비/.test(text)){matched=true;if(missing(c.advertising_budget_won))fields.set('exact_budget',{kind:'number',name:'exact_budget',label:'추가로 쓸 수 있는 광고비는 얼마인가요? (원)'});}
   if(/납기|제작.*기간/.test(text)){matched=true;if(missing(c.lead_time_days))fields.set('exact_lead',{kind:'number',name:'exact_lead',label:'제작부터 공급까지 며칠 걸리나요?'});}
   if(/수정.*가능|수정할 수|어떤.*수정|바꿀 수|변경.*가능|권한/.test(text))add('available_actions');
   if(/함께.*소개|동시 구매|독립.*구매|증정|세트|조합/.test(text)){
    const pairs=(d.associations?.pairs||[]).slice(0,3),named=pairs.filter(p=>text.includes(p.companion_product.name));
    for(const pair of named.length?named:pairs.filter(p=>p.decision_support?.status!=='do_not_introduce').slice(0,1)){
     if(pair.decision_support?.status==='do_not_introduce')continue;
     matched=true;const i=pairs.indexOf(pair),a=pair.seller_confirmation||{};
     for(const [key,name,label] of [['can_introduce','relation_introduce_'+i,'함께 소개하고, 주문이 오면 둘 다 판매할 수 있나요?'],['independent_purchase','relation_independent_'+i,'증정·의무 세트가 아니라 각각 선택해서 산 상품인가요?']]){
      if(missing(a[key]))fields.set(name,{kind:'pair',name,label,product:pair.companion_product.name});
     }
    }
   }
   // Computed numbers and API facts are never turned into seller calculation tasks.
   if(!matched&&!/집계|주문 건수|구매 비율|변화율|API|조회수/.test(text))notes.push(text);
  }
  return {fields:[...fields.values()],notes:[...new Set(notes)]};
 }
 function followup(g){
  if(!(g.status==='completed'&&g.result?.type==='hold')&&!requests(g).length)return '';
  const d=CMOProductDetail.get(g.product_id);if(!d)return '<p class="note">질문을 불러오지 못했어요. 운영 조건 수정에서 다시 확인해 주세요.</p>';
  const plan=questions(g,d),c=d.seller_state.seller_conditions;
  if(!plan.fields.length&&!plan.notes.length)return `<section class="proposal-followup" role="status"><h3>실행안을 다시 준비할 수 있어요</h3><p>이전 응답이 불필요한 추가 확인으로 보류됐어요. 다시 입력할 내용은 없습니다.</p><button class="btn" id="resume-proposal">현재 자료로 실행안 다시 만들기</button></section>`;
  return `<section class="proposal-followup"><h3>${plan.fields.length||plan.notes.length?'이것만 알려주시면 제안을 이어갈게요':'추가로 입력할 질문은 없어요'}</h3><p class="muted">판매 기록과 이전 답변은 그대로 사용해요.</p><form id="proposal-followup-form">${plan.fields.map(f=>f.kind==='domain'?CMOProductDetail.question(f.q,c):f.kind==='short-goal'?`<div class="field"><label>${html(f.label)}<input name="followup_goal" maxlength="200" required placeholder="예: 선물 용도가 더 잘 드러나게 소개하기"></label></div>`:f.kind==='number'?`<div class="field"><label>${html(f.label)}<input name="${html(f.name)}" type="number" min="0" step="1" placeholder="모르면 비워 두세요"></label></div>`:`<fieldset class="brief-question"><legend><small>${html(f.product)}</small><br>${html(f.label)}</legend>${CMOProductDetail.radio(f.name,[['yes','예'],['no','아니오'],['unknown','아직 몰라요']],'unknown')}</fieldset>`).join('')}${plan.notes.length?`<div class="field"><label for="followup-note">${plan.notes.map(html).join('<br>')}</label><textarea id="followup-note" name="followup_note" maxlength="500" placeholder="아는 내용만 짧게 알려주세요."></textarea></div>`:''}<p class="error" id="proposal-followup-error" role="alert"></p><button class="btn" type="submit">${plan.fields.length||plan.notes.length?'답변 저장 · 제안 다시 보기':'저장된 답변으로 제안 다시 보기'}</button></form></section>`;
 }
 function copy(proposal){const p=proposal.execution_plan;return p?.mode==='change'&&p.replacement_text?`<button class="btn secondary small" type="button" data-copy-proposal="${html(proposal.proposal_id)}">수정 문구 복사</button><p class="bottom-note">복사한 문구를 위 작업 위치에 직접 적용해 주세요.</p>`:'';}
 function nextCheck(proposal,context){
  const refs=proposal.execution_plan?.follow_up_metric_refs||[];
  const metrics=refs.map(ref=>{let m=context;try{for(const k of ref.slice(1).split('/'))m=m[k.replaceAll('~1','/').replaceAll('~0','~')];}catch{return null;}return m&&typeof m==='object'?{...m,ref}:null;}).filter(Boolean);
  return `<section class="proposal-next-check"><h4>적용 후 무엇을 확인하나요?</h4>${metrics.length?`<ul>${metrics.map(m=>`<li><b>${html(m.label||m.ref.split('/').pop())}</b>${m.recent!=null?`<span>현재 비교 기간: ${html(Number(m.recent).toLocaleString('ko-KR',{maximumFractionDigits:2}))} ${html(m.unit)}</span>`:'<span>현재 값 미확보 · 비교 자료 수집 필요</span>'}</li>`).join('')}</ul>`:'<p>연결된 지표를 불러오지 못했어요. 입력·검증 기록에서 확인해 주세요.</p>'}<p>적용 완료 날짜를 기록하면 <b>8일 뒤</b> 확인 일정이 잡혀요. 적용 당일을 제외한 전후 7일을 같은 기준으로 비교합니다.</p><small>주문·결제금액은 결과를 관찰하는 지표예요. 검색 순위·전체 방문수·수정의 인과 효과를 뜻하지 않아요. 표본이 적으면 기간을 더 쌓아 판단해요.</small></section>`;
 }
 function facts(proposal,context){
  if(proposal.action_code!=='REVIEW_AD_SETTINGS'||!context)return '';
  const ads=context.analysis?.advertising,metrics=ads?.metrics;if(!metrics)return '';
  const rows=[['cost','쓴 광고비'],['clicks','광고 클릭'],['purchase_conversions','광고로 집계된 구매']].filter(([key])=>metrics[key]?.recent!=null);
  const known=ads.items?.length&&ads.items.every(a=>a.verification==='verified'&&String(a.product_id)===String(context.product.product_id));
  return `<section class="proposal-facts" aria-label="이 작업의 확인된 근거"><div class="proposal-facts-grid">${rows.map(([key,label])=>`<div><span>${html(label)}</span><strong>${html(Number(metrics[key].recent).toLocaleString('ko-KR',{maximumFractionDigits:2}))}<small>${html(metrics[key].unit)}</small></strong></div>`).join('')}</div><p>${known?'광고와 이 상품의 연결은 확인됐어요. ':''}${ads.status==='partial'?'수집된 기간의 집계예요. ':''}광고 구매 집계만으로 안 팔린 이유를 단정하지 않아요.</p></section>`;
 }
 function plan(proposal,allowCopy=true,context=null){
  const p=proposal.execution_plan;if(!p)return '<p class="note">수정 위치와 문구를 받으려면 새 제안을 생성해 주세요.</p>';
  const comparison=context?.analysis?.channel_response?.comparison;
  const next=proposal.action_code==='CREATE_CHANNEL_CONTENT'&&comparison?`<div class="proposal-progress"><h4>다음 확인까지</h4><p>시험 채널: ${comparison.test_channels.map(k=>html({blog:'네이버 블로그',threads:'Threads',x:'X',daangn:'당근'}[k])).join(' · ')}</p><p>각 글의 게시 후 ${comparison.next_test.check_after_publish_days}일째, 게시물당 첫 ${comparison.next_test.window_days}일 추적 링크 클릭을 비교해요.</p><p class="bottom-note">실제 게시일·URL·문안 버전을 게시 기록에 남겨 주세요. 주문 증가나 광고 성과와는 따로 살펴봐요.</p></div>`:'';
  return `<section class="execution-plan"><span class="execution-mode">${p.mode==='change'?'바로 적용할 변경안':'오늘 확인할 일'}</span><h4>${p.mode==='change'?'수정할 위치':'확인할 위치'}</h4><p>${html(p.target)}</p>${p.current_text?`<div class="execution-copy before"><h4>현재 문구</h4><p>${html(p.current_text)}</p></div>`:''}${p.mode==='change'&&p.replacement_text?`<div class="execution-copy after"><h4>이 문구로 변경해 주세요</h4><p>${html(p.replacement_text)}</p></div>${allowCopy?copy(proposal):''}`:''}${proposal.parameters?.price_won!=null?`<p>변경 가격: <b>${html(proposal.parameters.price_won)}원</b></p>`:''}${proposal.parameters?.budget_change_won!=null?`<p>광고비 변경액: <b>${html(proposal.parameters.budget_change_won)}원</b></p>`:''}${p.checks_before_execution?.length?`<h4>${p.mode==='change'?'적용 전 이것만 확인해 주세요':'이렇게 확인해 주세요'}</h4><ul>${p.checks_before_execution.map(x=>`<li>${html(x)}</li>`).join('')}</ul>`:''}<h4>확인 결과에 따라 다음 할 일</h4><p>${html(p.completion_check)}</p>${next}${nextCheck(proposal,context)}</section>`;
 }
 function progress(g,proposal,records){
  const e=records.executions.find(e=>e.generation_id===g.generation_id&&e.proposal?.proposal_id===proposal.proposal_id);
  if(!e)return '';
  const item=lab?.items.find(i=>i.execution.id===e.id),o=item?.observation,check=proposal.execution_plan?.mode==='check';
  if(e.state==='planned')return `<section class="proposal-progress"><span class="badge gray">${check?'점검 전':'적용 전'}</span><h4>선택을 저장했어요. ${check?'점검':'적용'} 후 여기서 완료를 알려주세요.</h4><button class="btn small" data-proposal-apply="${html(e.id)}">${check?'점검':'적용'} 완료 기록</button></section>`;
  const day=new Date(e.executed_at).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
  const message=o?.next_check?`${o.next_check}에 적용 전후 7일의 변화를 확인해요.`:o?.status==='ready'?'전후 자료가 모였어요. 실험실에서 결과를 확인해 주세요.':o?.status==='insufficient'?'비교할 날짜의 자료가 아직 부족해요. 수집 후 다시 확인해 주세요.':labError?'확인 일정을 불러오지 못했어요. 아래 버튼으로 다시 시도해 주세요.':'다음 확인 일정을 불러오는 중이에요.';
  return `<section class="proposal-progress"><span class="badge green">${check?'점검':'적용'} 기록 완료 · ${html(day)}</span><p>${html(e.change_description)}</p><p><b>${html(message)}</b></p><p class="bottom-note">${item?.verification?.result==='confirmed'?'반영 확인도 저장했어요.':'실제 반영 확인은 아직 기록되지 않았어요.'} 적용 당일은 비교에서 제외해요. 판매 증가를 보장하는 일정은 아니에요.</p><div class="live-actions"><button class="btn small" data-nav="lab">실험실에서 결과 보기</button><button class="btn secondary small" data-live-execution="${html(e.id)}">적용 기록 확인</button>${labError?'<button class="btn secondary small" id="proposal-progress-retry">일정 다시 불러오기</button>':''}</div></section>`;
 }
 async function refresh(){
  if(pending)return pending;
  pending=(async()=>{try{lab=await liveApi('/mvp/lab?days=7');labError='';}catch(e){lab=null;labError=e.message;}finally{pending=null;}})();return pending;
 }
 function bind(g){
  document.querySelector('#resume-proposal')?.addEventListener('click',async()=>{state.selected=legacyProduct(g.product_id);const d=CMOProductDetail.get(g.product_id);await processGeneration('decision',{seller_conditions:d?.seller_state.seller_conditions||{},pastCases:'on',returnScreen:'decision-result'});});
  const form=document.querySelector('#proposal-followup-form');
  if(form){const none=form.querySelector('[name="available_actions_none"]');none?.addEventListener('change',()=>{if(none.checked)form.querySelectorAll('[name="available_actions"]').forEach(e=>e.checked=false);});form.querySelectorAll('[name="available_actions"]').forEach(e=>e.onchange=()=>{if(e.checked&&none)none.checked=false;});}
  if(form)form.onsubmit=async e=>{e.preventDefault();if(form.dataset.busy)return;form.dataset.busy='true';const button=form.querySelector('[type=submit]');button.disabled=true;try{const next=await CMOProductDetail.submitAnswers(g.product_id,form);state.selected=legacyProduct(g.product_id);await processGeneration('decision',{seller_conditions:next.seller_state.seller_conditions,pastCases:'on',returnScreen:'decision-result'});}catch(err){document.querySelector('#proposal-followup-error').textContent=err.message;}finally{delete form.dataset.busy;button.disabled=false;}};
  document.querySelectorAll('[data-copy-proposal]').forEach(b=>b.onclick=async()=>{const p=g.result?.proposals?.find(p=>p.proposal_id===b.dataset.copyProposal);if(!p?.execution_plan?.replacement_text)return;try{await navigator.clipboard.writeText(p.execution_plan.replacement_text);toast('수정 문구를 복사했어요.');}catch{toast('복사가 안 됐어요. 위 문구를 선택해서 복사해 주세요.');}});
  document.querySelectorAll('[data-proposal-apply]').forEach(b=>b.onclick=async()=>{try{const d=await liveApi('/executions/'+encodeURIComponent(b.dataset.proposalApply));applyDialog(d.execution,true);}catch(e){toast(e.message);}});
  document.querySelector('#proposal-progress-retry')?.addEventListener('click',async()=>{await refresh();if(state.screen==='decision-result')render();});
 }
 return {questions,followup,copy,facts,plan,nextCheck,progress,refresh,bind};
})();
