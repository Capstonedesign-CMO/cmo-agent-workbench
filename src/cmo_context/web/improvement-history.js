(() => {
  const host = document.getElementById('improvement-content');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const n = value => Number(value).toLocaleString('ko-KR');
  const labels = {all:'전체',input:'입력·호출',decision:'의사결정',feedback:'성과 연결',content:'콘텐츠'};
  let data, pending, selected='identity', stage=0;
  const refs = rows => `<details class="ih-evidence"><summary>이 결과의 근거 기록</summary>${rows.map(r=>`<p><strong>${esc(r.note)}</strong><br><code>${esc(r.file)}</code><small>SHA-256 ${esc(r.sha256.slice(0,16))}…</small></p>`).join('')}</details>`;
  function comparison() {
    const c=data.comparisons.find(x=>x.id===selected);
    const panel=host.querySelector('#ih-comparison');
    panel.innerHTML=`<div class="ih-case-heading"><div><span class="ih-kicker">${esc(c.label)}</span><h3>${esc(c.product)}</h3></div><span class="ih-result">${esc(c.result)}</span></div><div class="ih-compare-grid"><article><span class="ih-side">${esc(c.before_label||'개선 전')}</span>${c.before_title?`<h4>${esc(c.before_title)}</h4>`:''}<p>${esc(c.before)}</p></article><article><span class="ih-side">${esc(c.after_label||'개선 후')}</span>${c.after_title?`<h4>${esc(c.after_title)}</h4>`:''}<p>${esc(c.after)}</p></article></div><p class="ih-why">${esc(c.why)}</p><p class="ih-scope">${esc(c.scope)}</p>${refs(c.refs)}`;
    host.querySelectorAll('[data-ih-case]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.ihCase===selected)));
  }
  const arrow = direction => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="${direction==='left'?'M14 6l-6 6 6 6':'M10 6l6 6-6 6'}"/></svg>`;
  function moveStage(next, focus=false) {
    const previous=stage;
    stage=Math.max(0,Math.min(data.stages.length,next));
    timeline();
    const button=host.querySelector(`[data-ih-step="${stage}"]`);
    button.scrollIntoView({behavior:'smooth',block:'nearest',inline:'center'});
    if(focus)button.focus({preventScroll:true});
    host.querySelector('#ih-stage-detail').dataset.direction=stage<previous?'back':'forward';
  }
  function timeline() {
    const steps=[{short_label:'검사 없음',date:'비교 기준'},...data.stages];
    const s=stage?data.stages[stage-1]:null;
    const panel=host.querySelector('#ih-timeline');
    panel.innerHTML=`<nav class="ih-step-rail" aria-label="개선 단계 순서">${steps.map((x,i)=>`<button type="button" data-ih-step="${i}" aria-pressed="${stage===i}" ${stage===i?'aria-current="step"':''} aria-controls="ih-stage-detail"><span>${String(i+1).padStart(2,'0')}</span><strong>${esc(x.short_label)}</strong><small>${esc(x.date)}</small></button>${i<steps.length-1?'<span class="ih-step-link" aria-hidden="true">→</span>':''}`).join('')}</nav><div class="ih-step-controls"><button type="button" id="ih-prev" ${stage===0?'disabled':''}>${arrow('left')}이전 단계</button><span>${String(stage+1).padStart(2,'0')} / ${String(steps.length).padStart(2,'0')}</span><button type="button" id="ih-next" ${stage===steps.length-1?'disabled':''}>다음 단계${arrow('right')}</button></div><article class="ih-stage-detail" id="ih-stage-detail" aria-live="polite"><div class="ih-stage-meta">${s?`2026.${esc(s.date)} · ${esc(labels[s.category])}`:'하네스 미적용 · 비교용 가정'}</div><h3>${s?esc(s.title):'검사 없이 결과를 사용할 때의 문제를 정리함'}</h3>${s?`<div class="ih-linear-grid"><section><span>발견한 문제</span><p>${esc(s.problem)}</p></section><section><span>이를 위해 보완한 부분</span><p>${esc(s.change)}</p></section><section><span>확인한 결과</span><p>${esc(s.proof)}</p></section></div><p class="ih-scope">${esc(s.scope)}</p>${s.comparison?`<button type="button" class="ih-text-button" data-ih-jump="${esc(s.comparison)}">이 단계의 전후 결과 보기 ↗</button>`:''}${refs(s.refs)}`:`<div class="ih-linear-grid"><section><span>가정한 방식</span><p>원자료를 LLM에 보내고 나온 결과를 판매자가 직접 검토함.</p></section><section><span>발생할 수 있는 문제</span><p>수치·소재·혜택 조건 오류를 직접 찾아야 함. 문제가 있으면 재질문과 원문 대조를 반복함.</p></section><section><span>비용과 결과</span><p>초기 호출 외에 재질문·검토 시간이 필요할 수 있음. 별도 통제 실험이 없어 실제 비용이나 오류율은 미측정.</p></section></div><p class="ih-scope">이 단계는 과거의 무하네스 실행 결과가 아닌 비교용 가정입니다. 다음 단계부터 저장된 실험 기록을 표시합니다.</p>`}</article>`;
    panel.querySelectorAll('[data-ih-step]').forEach(b=>{
      b.addEventListener('click',()=>moveStage(Number(b.dataset.ihStep)));
      b.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();moveStage(e.key==='Home'?0:e.key==='End'?steps.length-1:stage+(e.key==='ArrowLeft'?-1:1),true);});
    });
    panel.querySelector('#ih-prev').addEventListener('click',()=>moveStage(stage-1));
    panel.querySelector('#ih-next').addEventListener('click',()=>moveStage(stage+1));
    panel.querySelectorAll('[data-ih-jump]').forEach(b=>b.addEventListener('click',()=>{selected=b.dataset.ihJump;comparison();host.querySelector('#ih-examples').scrollIntoView({behavior:'smooth',block:'start'});host.querySelector(`[data-ih-case="${selected}"]`).focus({preventScroll:true});}));
  }
  function cost() {
    const c=data.costs.find(x=>x.id===host.querySelector('#ih-cost-case').value);
    const first=c.calls.find(r=>r.role==='초안 생성');
    const cells=rows=>rows.map(r=>`<tr><td>${esc(r.role)}</td><td>${esc(r.model)}</td><td>${r.usage?n(r.usage.input_tokens):'미확보'}</td><td>${r.usage?n(r.usage.output_tokens):'미확보'}</td><td>${esc(r.status==='passed'?'통과':r.status==='failed'?'실패':'미확인')}</td></tr>`).join('');
    host.querySelector('#ih-cost-detail').innerHTML=`<p>${esc(c.scope)}</p><div class="ih-cost-facts"><div><span>기록된 호출</span><strong>${c.calls.length}회</strong></div><div><span>입력 토큰 합계</span><strong>${n(c.totals.input_tokens)}</strong></div><div><span>출력 토큰 합계</span><strong>${n(c.totals.output_tokens)}</strong></div></div><div class="ih-table-wrap"><table><thead><tr><th>역할</th><th>모델</th><th>입력 토큰</th><th>출력 토큰</th><th>당시 결과</th></tr></thead><tbody>${cells(c.calls)}</tbody></table></div><p class="ih-scope">생성·검토 호출만 포함합니다. 앞선 다른 실험과 사용량을 받지 못한 시간 초과 호출은 합계에 포함하지 않았습니다. 개발 전체 비용이나 최종 사용자 요청 1회의 평균 비용이 아닙니다.</p>`;
    const inRaw=host.querySelector('#ih-in-rate').value,outRaw=host.querySelector('#ih-out-rate').value;
    const input=Number(inRaw),output=Number(outRaw);
    const target=host.querySelector('#ih-cost-estimate');
    if(inRaw===''||outRaw===''||!Number.isFinite(input)||!Number.isFinite(output)||input<0||output<0){target.textContent='실제 청구액은 미확보입니다. 적용할 요율 두 개를 입력하면 토큰 기준 추정액을 계산합니다.';return;}
    const amount=(u)=>(u.input_tokens*input+u.output_tokens*output)/1000000;
    target.textContent=`입력한 요율 기준: 전체 기록 $${amount(c.totals).toFixed(5)} / 최초 생성 1회만 $${amount(first.usage).toFixed(5)}. 최초 생성은 이미 하네스 지침을 포함하므로 무하네스 비용 실측이 아닙니다. 캐시 할인·무료 할당량·세금은 반영하지 않은 추정입니다.`;
  }
  function render() {
    host.innerHTML=`<div class="ih-page"><section class="ih-intro"><p class="ih-kicker">2026.10.05 → 10.14 · 저장된 실험 기준</p><h2>검증·재작성·성과 연결을 위해 하네스를 개선함</h2><p>왼쪽에서 오른쪽으로 각 단계의 문제, 보완한 부분, 확인한 결과를 봅니다.</p><div class="ih-shortcuts"><button data-ih-scroll="ih-history">개선 단계</button><button data-ih-scroll="ih-examples">전후 결과</button><button data-ih-scroll="ih-costs">비용·호출 기록</button><button data-ih-scroll="ih-remaining">남은 검증</button></div></section>
    <section class="ih-section ih-history" id="ih-history"><div id="ih-timeline"></div></section>
    <section class="ih-section" id="ih-examples"><div class="ih-section-heading"><span class="ih-kicker">실제 문안과 검사 결과</span><h2>실제 결과 전후 비교</h2><p>실제 상품 결과와 의도적 오류 테스트를 구분해 표시합니다.</p></div><div class="ih-case-tabs" role="group" aria-label="전후 비교 사례">${data.comparisons.map(c=>`<button type="button" data-ih-case="${esc(c.id)}" aria-pressed="${c.id===selected}">${esc(c.label)}</button>`).join('')}</div><div id="ih-comparison" aria-live="polite"></div></section>
    <section class="ih-section" id="ih-costs"><div class="ih-section-heading"><span class="ih-kicker">호출·토큰 사용량</span><h2>검토·재작성에 사용한 비용 기록</h2><p>무료 모델이어도 토큰 할당량·대기·사람의 검토 시간이 듭니다. 현재 확보한 수치는 호출·토큰 기록입니다.</p></div><div class="ih-cost-types"><article><h3>모델 비용</h3><p>초안 + 재작성 + 독립 검토. 실패 호출의 사용량을 받지 못하면 비용도 정확히 합산할 수 없습니다.</p></article><article><h3>판매자의 시간</h3><p>원문 대조와 반복 질문을 줄이는 것이 목표입니다. 전후 작업 시간을 재는 실험은 아직 없습니다.</p></article><article><h3>잘못 적용한 비용</h3><p>소재·혜택을 잘못 알리거나 근거 없이 광고비를 바꾸는 위험입니다. 실제 손실 금액은 측정하지 않았습니다.</p></article></div><label class="ih-cost-select">실제 호출 기록<select id="ih-cost-case">${data.costs.map(c=>`<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('')}</select></label><div id="ih-cost-detail"></div><details class="ih-estimator"><summary>요율을 넣어 예상 API 비용 계산</summary><p>사용할 모델·요금제의 요율을 직접 입력하세요. 기본값이나 현재 공식 가격을 임의로 가정하지 않습니다.</p><div class="ih-rate-fields"><label>입력 $ / 100만 토큰<input id="ih-in-rate" type="number" min="0" step="any" placeholder="입력 요율"></label><label>출력 $ / 100만 토큰<input id="ih-out-rate" type="number" min="0" step="any" placeholder="출력 요율"></label></div><p id="ih-cost-estimate" role="status"></p></details><p class="ih-scope">블로그 전후는 모델이 다릅니다. 당근 개선 후는 잘못된 검토 범위를 고친 재검토까지 포함합니다. 사례별 비용 차이를 일반 비용 절감률로 표시하지 않습니다.</p></section>
    <section class="ih-section ih-remaining" id="ih-remaining"><span class="ih-kicker">후속 검증 항목</span><h2>실제 적용 효과를 확인하기 위해 남은 검증</h2><ul>${data.remaining.map(x=>`<li>${esc(x)}</li>`).join('')}</ul><div class="ih-shortcuts"><a href="/workbench#harness">하네스 맵·실험 열기 ↗</a><a href="/workbench#content">콘텐츠 지침 열기 ↗</a><a href="/workbench-assets/model-comparison-20261014.html">실제 상품 4개 모델 비교 ↗</a><a href="/workbench-assets/improvement-history.json" download>선별 기록 JSON 내려받기</a></div><p class="ih-scope">${esc(data.version)} · ${esc(data.updated_at)} 업데이트. 근거는 로컬 실험 파일의 경로·해시로 표시합니다. 원본 주문·고객 정보·비밀키는 이 페이지에 포함하지 않습니다.</p></section></div>`;
    comparison();timeline();cost();
    host.querySelectorAll('[data-ih-case]').forEach(b=>b.addEventListener('click',()=>{selected=b.dataset.ihCase;comparison();}));
    host.querySelectorAll('[data-ih-scroll]').forEach(b=>b.addEventListener('click',()=>host.querySelector('#'+b.dataset.ihScroll).scrollIntoView({behavior:'smooth',block:'start'})));
    host.querySelector('#ih-cost-case').addEventListener('change',cost);
    ['ih-in-rate','ih-out-rate'].forEach(id=>host.querySelector('#'+id).addEventListener('input',cost));
  }
  async function load() {
    if(data)return;
    if(pending)return pending;
    pending=(async()=>{try{const r=await fetch('/workbench-assets/improvement-history.json',{cache:'no-store'});if(!r.ok)throw Error('기록을 불러오지 못했습니다.');data=await r.json();render();}catch(e){host.innerHTML=`<p role="alert">${esc(e.message)}</p><button id="ih-retry">다시 불러오기</button>`;host.querySelector('#ih-retry').addEventListener('click',load);}finally{pending=null;}})();
    return pending;
  }
  window.CMOImprovement={load};
})();
