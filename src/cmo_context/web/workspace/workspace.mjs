const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const qty = value => value == null ? '미확인' : Number(value).toLocaleString('ko-KR',{maximumFractionDigits:1});
const comparisonModels = {jev:'Jev 1.13',gpt:'GPT-5 mini'};
let overview, activeProduct, revision = 0;
const comparisons = new Map();

async function request(path, body) {
  const response = await fetch(path, {
    ...(body === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),
    signal:AbortSignal.timeout(25000),
  });
  const result = await response.json();
  if (!response.ok) throw Error(typeof result.detail === 'string' ? result.detail : '자료를 불러올 수 없어요.');
  return result;
}

function renderProducts() {
  $('products').innerHTML = overview.top3.map(p =>
    `<button class="product" data-id="${esc(p.product_id)}" aria-pressed="${p.product_id === activeProduct?.product_id}">
    <span>${esc(p.rank)}순위 · ${esc(p.primary?.name)}</span><strong>${esc(p.name)}</strong>
    <span>${esc(p.primary?.reason)}</span></button>`
  ).join('') || '<p class="muted">현재 자료에서 우선 확인할 상품이 없어요.</p>';
}

function modelMarkup(p, provider, result) {
  const pool = new Map((p.comparison_candidates || p.actions).map(a => [a.id,a]));
  const items = result?.action_ids?.map(id => pool.get(id)).filter(Boolean) || [];
  const pending = result?.status === 'pending' || !result;
  let text = result?.status === 'completed' ? (result.model || '단일 후보 · 코드 정렬')
    : pending ? '저장 상태 확인 중'
    : result.status === 'not_started' ? '이 상품·수집본의 저장 결과 없음'
    : result.error || '비교 결과를 확인할 수 없어요.';
  const canRun = ['not_started','failed','timeout','limited'].includes(result?.status);
  return `<h3>${esc(comparisonModels[provider])}</h3><p class="small">${esc(text)}</p>
  ${items.length ? `<ol>${items.map(a => `<li>${esc(a.name)}${result.scores?.[a.id] == null ? '' : ' · ' + Number(result.scores[a.id]).toFixed(2) + '/3'}</li>`).join('')}</ol>` : ''}
  ${canRun ? `<button type="button" data-compare="${provider}">비교 실행</button>` : ''}`;
}

function renderModels(p) {
  for (const provider of Object.keys(comparisonModels)) {
    const element = $('model-' + provider);
    if (element) element.innerHTML = modelMarkup(p,provider,comparisons.get(p.product_id + ':' + provider));
  }
}

function renderDetail(p) {
  $('details').hidden = !p;
  if (!p) return;
  const f = p.forecast;
  const forecastText = f?.status === 'ready'
    ? `Prophet 주간성 단순화 · 최근 14일 기대 ${qty(f.retrospective?.expected_total)} / 실제 ${qty(f.retrospective?.actual_total)}개 · 다음 14일 예상 ${qty(f.future?.expected_total)}개`
    : `최근 평균 비교${p.baseline ? ' · 14일 기대 ' + qty(p.baseline.expected) + ' / 실제 ' + qty(p.baseline.actual) + '개' : ' · 기준 계산에 필요한 자료 미확인'}`;
  const facts = [
    ['최근 28일 주문', qty(p.metrics?.paid_quantity?.recent), '이전 ' + qty(p.metrics?.paid_quantity?.previous) + '개'],
    ['최근 28일 결제금액', qty(p.metrics?.payment_amount?.recent), '원'],
    ['최근 14일 연결 광고비', qty(p.ad_period?.recent?.cost), '원'],
    ['최근 14일 광고 구매', qty(p.ad_period?.recent?.purchase_conversions), '건'],
  ];
  $('details').innerHTML = `<div class="panel"><h2 id="selected-title">${esc(p.name)}</h2>
  <p>${esc(p.primary?.reason)}</p><div class="metrics">${facts.map(([label,value,note]) =>
    `<div><span class="small">${esc(label)}</span><b>${esc(value)}</b><span class="small">${esc(note)}</span></div>`).join('')}</div>
  <p class="small">${esc(forecastText)}</p>
  <details><summary>탐지한 Case와 관측 근거</summary><ul class="candidate">${p.cases.map(c =>
    `<li><b>${esc(c.id)} · ${esc(c.name)}</b><span>${esc(c.reason)}</span></li>`).join('')}</ul></details></div>
  <div class="panel"><h2>Action 후보 비교</h2>
  <p class="small">Case v${esc(p.catalog_version)} · Action v${esc(p.action_catalog_version ?? overview.action_catalog_version)} · 코드·Jev·GPT가 같은 후보를 비교합니다. 점수는 검토 적합도 0~3점입니다.</p>
  <div class="models"><section class="model"><h3>코드 기본 순서</h3><ol>${p.actions.map(a => `<li>${esc(a.name)}</li>`).join('')}</ol></section>
  <section id="model-jev" class="model"></section><section id="model-gpt" class="model"></section></div>
  <details><summary>후보별 확인 자료와 적용 조건</summary><ul class="candidate">${(p.comparison_candidates || p.actions).map(a =>
    `<li><b>${esc(a.id)} · ${esc(a.name)}</b><span>${esc(a.reason || a.what)}</span>
    <span>${esc(a.task_kind === 'data_check' ? '자료 확인부터' : '적용 조건 확인 후 검토')}${a.conditions?.length ? ' · ' + esc(a.conditions.join(' · ')) : ''}</span></li>`).join('')}</ul></details></div>`;
  renderModels(p);
}

async function modelStatus(p, provider, start = false) {
  const version = revision, snapshot = overview.snapshot.id;
  const key = p.product_id + ':' + provider;
  const args = {product_id:p.product_id,provider};
  const read = () => request('/mvp-v2/compare?' + new URLSearchParams(args));
  comparisons.set(key,{status:'pending'});
  renderModels(p);
  try {
    let result = start ? await request('/mvp-v2/compare',args) : await read();
    for(let n=0; result.status === 'pending' && n<18 && version===revision; n++) {
      await new Promise(resolve => setTimeout(resolve,1500));
      result = await read();
    }
    if (version !== revision) return;
    if (result.snapshot_id !== snapshot) throw Error('수집 자료가 갱신됐어요. 자료를 다시 읽어 주세요.');
    comparisons.set(key,result.status === 'pending' ? {status:'timeout',error:'아직 평가 중이에요. 자료를 다시 읽으면 저장 상태를 확인합니다.'} : result);
  } catch(error) {
    if(version !== revision) return;
    comparisons.set(key,{status:'failed',error:error.message});
  }
  if(activeProduct?.product_id===p.product_id) renderModels(p);
}

function choose(p) {
  activeProduct = p;
  renderProducts();
  renderDetail(p);
  if(p) for(const provider of Object.keys(comparisonModels)){
    if(!comparisons.has(p.product_id + ':' + provider)) void modelStatus(p,provider);
  }
}

async function load() {
  $('refresh').disabled = true;
  $('source').textContent = '수집 자료를 확인하고 있어요.';
  $('source').className = 'source';
  try {
    const data = await request('/mvp-v2/overview');
    if (!Array.isArray(data.top3) || !data.snapshot) throw Error('의사결정 자료의 형식을 확인해 주세요.');
    overview = data;
    revision++;
    comparisons.clear();
    const snapshot = data.snapshot;
    const today = new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
    const stale = (Date.parse(today)-Date.parse(snapshot.end)) > 3*86400000;
    $('source').classList.toggle('warning',stale);
    const period = data.periods?.recent;
    $('source').textContent = `${data.store.name} · ${data.compared_products}개 상품 · 자료 종료 ${snapshot.end} · ${stale ? '이전 수집본 · 갱신 상태 확인 필요' : '최근 정상 수집본'}${period?.start ? ' · 최근 28일 ' + period.start + '~' + period.end : ''}`;
    choose(data.top3.find(p=>p.product_id===activeProduct?.product_id)||data.top3[0]);
  } catch(error) {
    $('source').className = 'source error';
    $('source').textContent = error.message;
  } finally { $('refresh').disabled = false; }
}
$('products').addEventListener('click',event=>{
  const id = event.target.closest('[data-id]')?.dataset.id;
  if (id) choose(overview.top3.find(p=>p.product_id===id));
});
$('details').addEventListener('click',event=>{
  const provider = event.target.closest('[data-compare]')?.dataset.compare;
  if(provider && activeProduct) void modelStatus(activeProduct,provider,true);
});
$('refresh').addEventListener('click',load);
load();
