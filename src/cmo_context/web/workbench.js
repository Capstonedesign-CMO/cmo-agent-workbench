'use strict';

const $ = (id) => document.getElementById(id);
const state = { health: null, context: null, preview: null, record: null, attempts: [], attempt: 0,
  manual: null, source: 'demo', tab: 'context', busy: false, generating: false, dirty: false, verified: false,
  history: [], nextOffset: null, contextRequest: null, view: 'flow', database: null,
  schemaLoading: false, schemaError: null, selectedTable: 'output.generations',
  schemaMode: 'service', serviceSchema: null, schemaFocus: 'all', serviceTable: 'decisions', erdZoom: 0.8 };
const buffers = new Map();
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pretty = (v) => typeof v === 'string' ? v : JSON.stringify(v, null, 2);
const labels = { completed: '완료', pending: '처리 중', validation_failed: '검증 실패', provider_failed: '호출 실패', passed: '통과', failed: '실패', complete: '확보', partial: '일부 누락', unavailable: '미확보' };
const conditions = {goal:'목표', advertising_budget_won:'추가 광고 예산', additional_weekly_capacity:'주당 추가 공급', lead_time_days:'납기', promotion_active:'현재 행사', notes:'운영 메모'};
const tag = (label, color = '') => `<span class="tag ${color}">${esc(label)}</span>`;
const statusTag = (value) => tag(labels[value] || value, ['completed','passed','complete'].includes(value) ? 'green' : ['failed','validation_failed','provider_failed'].includes(value) ? 'red' : value === 'pending' ? 'blue' : 'amber');
const valueText = (v, unit = '') => v === null || v === undefined ? '<i class="blank-value">미확인</i>' : esc(typeof v === 'boolean' ? (v ? '있음' : '없음') : v) + (unit ? ` <small>${esc(unit)}</small>` : '');
const dateText = (v) => v ? new Date(v).toLocaleString('ko-KR', {timeZone:'Asia/Seoul', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false}) : '—';
const blank = (title, description) => `<div class="empty"><span class="empty-symbol">↗</span><strong>${esc(title)}</strong><p>${esc(description)}</p></div>`;
const heading = (title, description, extra = '') => `<div class="panel-heading"><div><h2>${esc(title)}</h2><p>${esc(description)}</p></div>${extra}</div>`;

function code(title, data, key, wrap = false) {
  const text = pretty(data) ?? 'null';
  buffers.set(key, text);
  return `<div class="code-block ${wrap ? 'wrap' : ''}"><div class="code-head"><span>${esc(title)}</span><button type="button" class="text-button" data-copy="${esc(key)}">복사</button></div><pre>${esc(text)}</pre></div>`;
}
function details(title, data, key, open = false) {
  return `<details class="details" ${open ? 'open' : ''}><summary>${esc(title)}</summary>${code(title, data, key)}</details>`;
}
function message(text, error = false) {
  $('message-bar').textContent = text;
  $('message-bar').classList.toggle('error', error);
  $('message-bar').hidden = !text;
}
function toast(text) {
  $('toast').textContent = text; $('toast').hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => $('toast').hidden = true, 2600);
}
async function api(path, body, timeout = 20000) {
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, {method: body === undefined ? 'GET' : 'POST', headers: {'Content-Type':'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal});
    const data = await response.json();
    if (!response.ok) {
      const detail = data.detail || data.error?.message || `HTTP ${response.status}`;
      throw new Error(Array.isArray(detail) ? detail.map(d => `${d.loc.join('.')} · ${d.msg}`).join('\n') : String(detail));
    }
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('응답 대기 시간이 지났습니다. 실행 기록에서 완료 여부를 확인하세요.');
    throw e;
  } finally { clearTimeout(timer); }
}
function requestContext() { return {context: state.context}; }
function setBusy(busy) {
  state.busy = busy;
  $('run-button').classList.toggle('busy', busy);
  $('run-button').innerHTML = busy ? '<span class="play-icon">●</span> 처리 중' : '<span class="play-icon">▶</span> 생성 실행';
  document.querySelectorAll('#context-form input, #context-form select, #context-form textarea, #context-form button, .source-switch button').forEach(el => el.disabled = busy);
  $('refresh-history').disabled = busy;
  controls();
  renderMeta();
}
function controls() {
  const paid = state.health && state.health.llm_provider !== 'mock';
  $('run-button').disabled = state.busy || !state.context || state.dirty || (paid && (!$('paid-confirm').checked || state.health.llm_ready === false));
  $('export-trace').disabled = !state.context || state.busy;
  $('validate-button').disabled = !state.context || state.dirty || state.busy || !$('raw-output').value.trim();
  $('restore-response').disabled = !state.attempts[state.attempt]?.raw_output || state.busy;
  $('raw-output').disabled = state.busy;
  $('attempt-select').disabled = state.busy || !state.attempts.length;
  $('paid-mode').hidden = !paid || state.view === 'database';
}
function selectTab(tab, focus = false) {
  state.tab = tab;
  document.querySelectorAll('[data-tab]').forEach(el => {
    const active = el.dataset.tab === tab;
    el.setAttribute('aria-selected', String(active)); el.tabIndex = active ? 0 : -1;
    $('panel-' + el.dataset.tab).hidden = !active;
    if (active && focus) el.focus();
  });
}
function step(name, text, cls = '') {
  $('state-' + name).textContent = text;
  $('tab-' + name).classList.remove('done','error','working');
  if (cls) $('tab-' + name).classList.add(cls);
}
function renderMeta() {
  const r = state.record;
  if (!state.context) { $('run-meta').innerHTML = '<span>Context 준비 후 실행할 수 있습니다.</span>'; return; }
  $('run-meta').innerHTML = `<span>Context <code>${esc(state.context.context_id)}</code></span>` +
    (r ? `<span>생성 <code>${esc(r.generation_id.slice(0, 16))}…</code></span><span>시도 <b>${r.attempt_count}</b></span><span>처리 <b>${r.latency_ms ?? '—'} ms</b></span>` : '<span>모델 미호출</span>');
  step('context', state.dirty ? '입력 변경됨' : '준비됨', state.dirty ? '' : 'done');
  step('prompt', state.preview ? '확인 가능' : '대기', state.preview ? 'done' : '');
  step('response', state.generating ? '호출 중' : state.attempts.length ? '응답 확인' : '대기', state.generating ? 'working' : state.attempts.length ? 'done' : '');
  const validation = state.manual?.validation || state.attempts[state.attempt]?.validation || r?.validation;
  step('validation', validation ? (state.manual ? '수동 ' : '') + (labels[validation.status] || validation.status) : '대기', validation ? validation.status === 'passed' ? 'done' : 'error' : '');
  step('rewrite', r ? r.attempt_count > 1 ? `${r.attempt_count - 1}회` : r.status === 'pending' ? '대기' : '없음' : '대기', r && r.status !== 'pending' ? 'done' : '');
  step('storage', state.verified ? '재조회 확인' : r ? '기록 조회됨' : '대기', r ? 'done' : '');
}
function metricRows(metrics) {
  return Object.values(metrics).filter(m => m && Object.hasOwn(m,'previous')).map(m => `<tr><td>${esc(m.label)}</td><td class="numeric">${valueText(m.previous)}</td><td class="numeric">${valueText(m.recent)}</td><td class="numeric">${valueText(m.difference)}</td><td class="numeric">${valueText(m.change_percent)}</td><td>${esc(m.unit)}</td><td>${statusTag(m.status)}</td></tr>`).join('');
}
function metricsTable(metrics) {
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th>지표</th><th class="numeric">이전</th><th class="numeric">최근</th><th class="numeric">차이</th><th class="numeric">변화율 %</th><th>단위</th><th>자료</th></tr></thead><tbody>${metricRows(metrics)}</tbody></table></div>`;
}
function renderContext() {
  const c = state.context;
  if (!c) { $('context-content').innerHTML = blank('Context를 준비하세요', '목 상품 조건을 입력하거나 입력 담당자의 JSON을 불러오세요.'); return; }
  const m = c.analysis.orders.initial_quantity;
  const missing = c.missing_information;
  const units = {advertising_budget_won:'원',additional_weekly_capacity:'개',lead_time_days:'일'};
  $('context-content').innerHTML = heading('입력 Context', `${c.product.name} · 원상품 ${c.product.product_id}`, tag(c.source_mode === 'mock' ? '합성 목자료' : '수집 자료','blue')) +
    `<div class="facts"><div class="fact"><span>최초 주문 수량</span><strong>${valueText(m.previous)} → ${valueText(m.recent)}</strong><small>개</small></div><div class="fact"><span>주문 변화율</span><strong>${valueText(m.change_percent)}</strong><small>%</small></div><div class="fact"><span>추가 공급 여력</span><strong>${valueText(c.seller_conditions.additional_weekly_capacity)}</strong><small>개 / 주</small></div></div>` +
    (missing.length ? `<div class="context-warning">미확인 조건 ${missing.length}개 · ${missing.map(x => esc(conditions[x.key] || x.key)).join(', ')}. 확인되지 않은 값은 추측하지 않습니다.</div>` : '') +
    `<div class="section-label">판매자 조건</div><div class="conditions-list">${Object.entries(c.seller_conditions).map(([k,v]) => `<div class="condition"><span>${esc(conditions[k] || k)}</span><strong>${valueText(v,units[k])}</strong></div>`).join('')}</div>` +
    `<div class="section-label"><span>주문 분석</span><span class="muted">${esc(c.periods.previous.start)} ~ ${esc(c.periods.previous.end)} / ${esc(c.periods.recent.start)} ~ ${esc(c.periods.recent.end)}</span></div>${metricsTable(c.analysis.orders)}` +
    `<div class="section-label">광고 분석 ${statusTag(c.analysis.advertising.status)}</div>` +
    (Object.keys(c.analysis.advertising.metrics).length ? metricsTable(c.analysis.advertising.metrics) : `<p class="muted">${esc(c.analysis.advertising.reason || '광고 지표 미확보')}</p>`) +
    details('상품 사실 · 상세페이지 추출 결과',c.product,'product') +
    details('관측 신호 · 자료 누락 · 근거', {signals:c.analysis.signals,data_quality:c.data_quality,evidence:c.evidence},'evidence') +
    details('입력 하네스 · 미확인 정보', {input_harness:c.input_harness,missing_information:c.missing_information},'input-harness') +
    details('운영 변경 기록 · 과거 실행 사례',{operation_events:c.operation_events,past_cases:c.past_cases},'past-cases') +
    details('Context 전체 JSON',c,'context');
}
function renderPrompt() {
  if (!state.preview) { $('prompt-content').innerHTML = blank('프롬프트가 아직 없습니다','Context를 준비하면 실제 조립된 system·user 메시지가 표시됩니다.'); return; }
  const stored = state.attempts[state.attempt];
  const messages = stored?.messages || state.preview.messages;
  const policy = stored?.output_policy || state.preview.output_policy;
  const schema = stored?.output_schema || state.preview.output_schema;
  const currentOnly = stored && !stored.output_policy;
  $('prompt-content').innerHTML = heading(stored ? `시도 ${state.attempt + 1}에 사용한 프롬프트` : '모델 호출 전 프롬프트', stored ? 'DB에 저장된 호출 메시지. 재작성 시 메시지가 추가됩니다.' : '이 화면을 여는 것만으로 모델을 호출하지 않습니다.',tag(state.record?.prompt_version || state.preview.prompt_version,'blue')) +
    messages.map((m,i) => code(`${i + 1} · ${m.role}`,m.content,`message-${i}`,true)).join('') +
    details(currentOnly ? '현재 출력 정책 · 과거 시도에는 정책 본문 미저장' : '이 호출의 출력 정책',policy,'output-policy') +
    details(currentOnly ? '현재 출력 JSON Schema' : '이 호출의 출력 JSON Schema',schema,'output-schema') +
    `<p class="schema-note">프롬프트 수정: <code>src/cmo_context/prompts.py</code> · 출력 규칙 수정: <code>config/output.v1.json</code></p>`;
}
function updateAttempts() {
  const select = $('attempt-select');
  select.disabled = !state.attempts.length;
  select.innerHTML = state.attempts.length ? state.attempts.map((a,i) => `<option value="${i}">시도 ${i+1} · ${esc(labels[a.status] || a.status)}</option>`).join('') : '<option>시도 없음</option>';
  select.value = String(state.attempt);
  const a = state.attempts[state.attempt];
  $('raw-output').value = a?.raw_output ? formatRaw(a.raw_output) : '';
  const result = state.record?.result;
  $('response-summary').innerHTML = result ? '<div class="section-label">최종 검증 통과 결과 · DB 저장본</div>' + (result.type === 'proposals' ? result.proposals.map(p => `<div class="response-preview"><strong>${esc(p.title)}</strong><p>${esc(p.reason)}</p></div>`).join('') : `<div class="response-preview"><strong>판단 보류</strong><p>${esc(result.message)}</p></div>`) : '';
  $('manual-label').textContent = '수동 검사는 모델을 호출하거나 DB 기록을 덮어쓰지 않습니다.';
}
function formatRaw(text) { try {return JSON.stringify(JSON.parse(text),null,2);} catch {return text;} }
function validationView(v, source) {
  if (!v) return blank('검증 결과가 아직 없습니다','모델 생성 후 확인하거나, 모델 응답 탭에 JSON을 넣어 하네스만 검사하세요.');
  return `<div class="validation-banner ${v.status === 'failed' ? 'failed' : ''}"><div><strong>${v.status === 'passed' ? '현재 검사 항목 통과' : `검증 오류 ${v.issues.length}개`}</strong><p>${esc(source)}</p></div>${statusTag(v.status)}</div>` +
    v.issues.map(i => `<div class="issue"><code>${esc(i.code)}</code><p>${esc(i.message)}</p><div class="issue-path">${esc(i.path)}</div></div>`).join('') +
    `<div class="section-label">검사 범위</div>${[
      ['JSON 형식','필수 필드 · 허용된 행동 코드'],['근거 연결','Context 경로 · 근거 ID 존재 여부'],['구조화 수치','분석값 · 단위와 대조'],['운영 조건','필수 조건 · 광고 자료 · 추가 예산 · 공급 여력'],['변경 수치','행동 코드와 가격·예산 parameters 일치'],['자유 문장 숫자','numeric_claims와 parameters로 분리']
    ].map(([a,b]) => `<div class="check-row">${esc(a)}<span>${esc(b)}</span></div>`).join('')}` +
    `<p class="schema-note">통과는 위 검사의 결과입니다. 자유 문장의 모든 상품 주장이나 마케팅 적절성을 판별하지는 않습니다.</p>` + details('검증 결과 JSON',v,'validation');
}
function numericComparison(raw) {
  let parsed;
  try {parsed=JSON.parse(raw);} catch {return '';}
  const observations=Array.isArray(parsed?.result?.observations) ? parsed.result.observations : [];
  const claims=observations.flatMap(o=>Array.isArray(o?.numeric_claims) ? o.numeric_claims : []).filter(c=>c && typeof c==='object');
  if (!claims.length) return '';
  const rows=claims.map(c=>{
    const path=typeof c.metric_ref === 'string' ? c.metric_ref.split('/').slice(1).map(k=>k.replace(/~1/g,'/').replace(/~0/g,'~')) : [];
    const metric=path.reduce((value,key)=>value?.[key],state.context);
    const unit=c.field==='change_percent' ? '%' : metric?.unit;
    return `<tr><td><code>${esc(c.metric_ref)}</code><br><span class="muted">${esc(c.field)}</span></td><td class="numeric">${valueText(c.value,c.unit)}</td><td class="numeric">${valueText(metric?.[c.field],unit)}</td></tr>`;
  }).join('');
  return `<div class="section-label">모델 수치 ↔ 입력 근거</div><div class="table-wrap"><table class="data-table"><thead><tr><th>근거 경로 · 필드</th><th class="numeric">응답 값</th><th class="numeric">Context 값</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function renderValidation() {
  const a=state.attempts[state.attempt];
  const v = state.manual?.validation || a?.validation || state.record?.validation;
  const source = state.manual ? '수정한 응답의 수동 검사 · DB 미저장 · 현재 출력 정책 사용' : a ? `시도 ${state.attempt+1}에 저장된 검증 결과` : '저장된 생성 기록의 최종 검증 결과';
  $('validation-content').innerHTML = heading(state.manual ? '수동 하네스 검사' : '출력 하네스',source) + validationView(v, source) + numericComparison(state.manual ? $('raw-output').value : a?.raw_output);
  if ((state.manual || (a && state.attempt < state.attempts.length-1)) && state.record?.validation) $('validation-content').innerHTML += details('DB에 저장된 최종 검증',state.record.validation,'stored-validation');
}
function renderRewrite() {
  if (!state.attempts.length) { $('rewrite-content').innerHTML = blank('호출 시도 기록이 없습니다','생성 후 최초 응답과 재작성 응답을 순서대로 확인할 수 있습니다.'); return; }
  $('rewrite-content').innerHTML = heading('검증 · 재작성 이력', `${state.attempts.length}개 호출 시도 · 모든 시도의 원응답과 검증을 보관`) +
    (state.attempts.length === 1 ? '<p class="muted">추가 재작성 없이 종료된 실행입니다.</p>' : '') +
    state.attempts.map((a,i) => {
      const feedback = i > 0 ? a.messages.slice(state.attempts[i-1].messages.length) : [];
      return `<div class="attempt-line"><div class="attempt-heading"><strong>${i ? '재작성' : '최초 호출'} · 시도 ${i+1}</strong>${statusTag(a.status)}</div><div class="attempt-meta">호출 ${a.latency_ms ?? '—'} ms · 입력 ${a.usage?.input_tokens ?? '미확인'} 토큰 / 출력 ${a.usage?.output_tokens ?? '미확인'} 토큰</div>` +
        (a.validation?.issues?.length ? a.validation.issues.map(e => `<div class="issue"><code>${esc(e.code)}</code><p>${esc(e.message)}</p><div class="issue-path">${esc(e.path)}</div></div>`).join('') : '') +
        (a.error_code ? `<p class="danger-note">${esc(a.error_code)}</p>` : '') +
        (feedback.length ? details('재작성에 추가된 메시지',feedback,`feedback-${i}`) : '') +
        details('이 시도의 원응답',a.raw_output ?? '응답 없음',`raw-${i}`) + '</div>';
    }).join('');
}
function renderStorage() {
  const r = state.record;
  if (!r) { $('storage-content').innerHTML = blank('아직 저장된 실행이 없습니다','생성을 실행하면 입력 연결값, 응답, 검증과 호출 메타데이터가 저장됩니다.'); return; }
  const rows = [['생성 ID',r.generation_id],['입력 Context ID',r.context_id],['스토어 / 상품',`${r.store_id} / ${r.product_id}`],['생성 상태',labels[r.status] || r.status],['모델',`${r.provider} / ${r.model}`],['프롬프트 버전',r.prompt_version],['출력 정책 버전',r.output_policy_version],['생성 시각',dateText(r.created_at)],['완료·갱신 시각',dateText(r.updated_at)],['호출 시도',r.attempt_count],['전체 처리 시간',`${r.latency_ms ?? '—'} ms`],['입력 / 출력 토큰',`${r.usage.input_tokens ?? '미확인'} / ${r.usage.output_tokens ?? '미확인'}`]];
  $('storage-content').innerHTML = heading('DB 저장 · 재조회',state.verified ? '생성 응답과 GET 재조회 응답의 일치를 확인했습니다.' : `${state.health?.storage_engine||'SQLite'}에 저장된 생성 기록을 조회했습니다.`, tag(state.verified ? '재조회 확인' : '저장 기록','green')) +
    rows.map(([a,b]) => `<div class="storage-line"><span>${esc(a)}</span><code>${esc(b)}</code></div>`).join('') +
    `<div class="section-label">현재 저장 위치</div><div class="storage-line"><span>입력 Context</span><code>${state.health?.storage_engine==='D1'?'Cloudflare D1':'var/contexts.sqlite3'} → contexts</code></div><div class="storage-line"><span>생성 · 시도</span><code>${state.health?.storage_engine==='D1'?'Cloudflare D1':'var/generations.sqlite3'} → generations / generation_attempts</code></div>` +
    `<p class="schema-note">경로는 기본 설정 기준. 생성·검증 기록까지 저장하며, 선택·실행·성과 기록은 아직 연결 전입니다.</p>` +
    `<div class="section-label">API로 확인</div><a class="inline-link" href="/generations/${encodeURIComponent(r.generation_id)}" target="_blank" rel="noopener">저장된 생성 JSON ↗</a> · <a class="inline-link" href="/contexts/${encodeURIComponent(r.context_id)}" target="_blank" rel="noopener">사용한 Context ↗</a>` +
    details('생성 기록 전체',r,'generation',true) + details('시도별 기록 전체',state.attempts,'attempts');
}
function renderWorkspaceHeader() {
  if (state.view === 'materials') {
    $('workspace-title').textContent='상품 정보 전처리';
    $('workspace-description').textContent='본문·상세 이미지 OCR → 정보 대조 → 확인한 상품 사실';
  } else if (state.view === 'database') {
    $('workspace-title').textContent='데이터베이스 구조';
    $('workspace-description').textContent='상품·분석 → 제안 → 판매자 선택·반영 확인 → 성과 → 다음 입력';
  } else if (state.context) {
    $('workspace-title').textContent=state.context.product.name;
    $('workspace-description').textContent=state.record ? `${dateText(state.record.created_at)} · ${state.record.provider === 'mock' ? '목 응답' : state.record.provider} 실행 기록` : '답변이 반영된 입력 → 대응 제안 → 검증 → 저장';
  } else {
    $('workspace-title').textContent='상품별 대응 제안';
    $('workspace-description').textContent='입력과 각 처리 단계의 실제 값을 확인합니다.';
  }
}
function selectView(view) {
  state.view=view;
  document.body.classList.toggle("database-wide",view!=="flow");
  $('flow-view').hidden=view !== 'flow';
  $('database-view').hidden=view !== 'database';
  $('materials-view').hidden=view !== 'materials';
  document.querySelector('.run-actions').hidden=view !== 'flow';
  ['flow','database','materials'].forEach(k=>$('view-'+k).setAttribute('aria-pressed',String(view===k)));
  history.replaceState(null,'',location.pathname+location.search+(view==='database' ? '#db' : view==='materials' ? '#materials' : ''));
  renderWorkspaceHeader(); controls();
  if (view==='database') loadDatabaseSchema();
  if (view==='materials') loadMaterials();
}
async function loadDatabaseSchema() {
  if (state.schemaLoading) return;
  state.schemaLoading=true; state.schemaError=null; $('refresh-schema').disabled=true; renderDatabaseSchema();
  try {
    const [actual, service]=await Promise.all([api('/output/database-schema'),api('/output/service-schema')]);
    state.database=actual; state.serviceSchema=service;
  }
  catch(e) {state.schemaError=e.message;}
  finally {state.schemaLoading=false; $('refresh-schema').disabled=false; renderDatabaseSchema();}
}
function renderDatabaseSchema() {
  document.querySelectorAll('[data-schema-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.schemaMode===state.schemaMode)));
  $('schema-heading').textContent=state.schemaMode==='service' ? '서비스 전체 ERD' : '현재 DB 구현';
  $('schema-description').textContent=state.schemaMode==='service' ? '선택·반영 확인·성과 관찰·다음 입력까지 연결' : '실행 중인 DB 테이블·키·인덱스·저장 건수';
  if (state.schemaError) {$('database-content').innerHTML=`<p class="erd-error">${esc(state.schemaError)}</p>`;return;}
  if (state.schemaMode==='service') {renderServiceErd();return;}
  if (!state.database) {$('database-content').innerHTML=blank('DB 구조 조회 중','테이블·키·저장 건수를 읽고 있습니다.');return;}
  const schema=state.database;
  const order=['contexts','generations','generation_attempts'];
  const tables=schema.databases.flatMap(d=>d.tables.map(t=>({...t,file:d.file}))).sort((a,b)=>{
    const rank=n=>order.includes(n) ? order.indexOf(n) : order.length;
    return rank(a.name)-rank(b.name);
  });
  if (!tables.some(t=>t.table_id===state.selectedTable)) state.selectedTable=tables[0]?.table_id;
  const diagram=tables.map((t,i)=>{
    const foreignColumns=t.foreign_keys.map(f=>f.column);
    const card=`<button type="button" class="erd-table" data-db-table="${esc(t.table_id)}" aria-pressed="${t.table_id===state.selectedTable}" aria-label="${esc(t.name)} 테이블 상세"><span class="erd-table-file">${esc(t.file)}</span><strong class="erd-table-title">${esc(t.name)}</strong><span class="erd-table-label">${esc(t.label || '테이블')} ${tag(`${t.row_count}건`)}</span>${t.columns.map(c=>`<span class="erd-column"><strong>${esc([c.primary_key_order ? 'PK' : '',foreignColumns.includes(c.name) ? 'FK' : ''].filter(Boolean).join('·'))}</strong><span>${esc(c.name)}</span><small>${esc(c.type)}</small></span>`).join('')}</button>`;
    if (i===tables.length-1) return card;
    const relation=schema.relationships.find(r=>r.parent_table===t.table_id && r.child_table===tables[i+1].table_id);
    return card+(relation ? `<div class="erd-connector ${relation.kind==='application_reference' ? 'logical' : ''}"><span>${esc(relation.cardinality)}</span><i class="erd-link-line"></i><span>${relation.kind==='application_reference' ? 'ID 연결' : 'FK'}</span></div>` : '<div class="erd-connector">·</div>');
  }).join('');
  const t=tables.find(t=>t.table_id===state.selectedTable);
  let info='';
  if (t) {
    const pk=t.columns.filter(c=>c.primary_key_order).sort((a,b)=>a.primary_key_order-b.primary_key_order).map(c=>c.name);
    const current=t.name==='contexts' ? state.context?.context_id : t.name==='generations' ? state.record?.generation_id : state.record ? `${state.record.generation_id} / 시도 ${state.attempt+1}` : null;
    info=`<div class="erd-detail-heading"><h3>${esc(t.name)}</h3>${tag(t.label || '테이블','blue')}</div><p class="erd-description">${esc(t.purpose || '')}</p>`+
      (t.write_when ? `<div class="erd-write"><span>저장 시점</span><span>${esc(t.write_when)}</span><span>저장 방식</span><span>${esc(t.write_mode)}</span></div>` : '')+
      (current ? `<p class="erd-current-link">현재 작업 연결값 · ${esc(current)}</p>` : '')+
      `<div class="table-wrap"><table class="data-table"><thead><tr><th>실제 컬럼</th><th>자료형</th><th>키</th><th>NOT NULL</th></tr></thead><tbody>${t.columns.map(c=>`<tr><td><code>${esc(c.name)}</code></td><td><code>${esc(c.type)}</code></td><td>${esc([c.primary_key_order ? `PK ${c.primary_key_order}` : '',...t.foreign_keys.filter(f=>f.column===c.name).map(f=>`FK → ${f.target_table}.${f.target_column}`)].filter(Boolean).join(' / ') || '—')}</td><td>${c.not_null ? '선언됨' : '—'}</td></tr>`).join('')}</tbody></table></div>`+
      `<p class="schema-note">기본키 ${esc(pk.length>1 ? `(${pk.join(', ')}) · 복합 키` : pk[0] || '없음')}</p>`+
      (t.json_fields?.length ? `<details class="details"><summary>body 내부 JSON 항목</summary><p class="erd-json-note">아래 항목은 개별 SQL 컬럼이 아니라 body TEXT에 직렬화하여 저장합니다.<br>${esc(t.json_source)}</p><div class="erd-json-fields">${t.json_fields.map(k=>`<code>${esc(k)}</code>`).join('')}</div></details>` : '')+
      details('CREATE TABLE · 실제 DDL',t.ddl,'db-ddl')+details('인덱스 · 외래키',{indexes:t.indexes,foreign_keys:t.foreign_keys},'db-keys');
  }
  $('database-content').innerHTML=`<div class="erd-meta"><span>${esc(schema.engine)} · ${schema.physical_database_count || schema.databases.length}개 DB · ${schema.databases.length}개 영역</span><span>${schema.databases.map(d=>`<code>${esc(d.file)}</code>`).join(' / ')}</span><span>${esc(dateText(schema.inspected_at))} 조회${state.schemaLoading ? ' · 갱신 중' : ''}</span></div>`+
    `<div class="erd-legend"><span><i class="logical"></i>ID 연결 · 외래키 미선언</span><span><i></i>DB 외래키</span><span>PK 기본키 · FK 외래키 · 1 : N 관계</span></div>`+
    `<div class="erd-scroll"><div class="erd-strip">${diagram}</div></div>`+
    `<div class="erd-relations">${schema.relationships.map(r=>`<div class="erd-relation-row"><code>${esc(r.parent_table.split('.').slice(1).join('.'))}.${esc(r.parent_column)} → ${esc(r.child_table.split('.').slice(1).join('.'))}.${esc(r.child_column)}</code><span>${esc(r.note)}</span></div>`).join('')}</div>`+
    info+`<p class="schema-note">테이블을 누르면 상세 구조를 확인합니다. 선택·실행·성과 테이블은 아직 없습니다.</p>`;
}
function render() {
  renderWorkspaceHeader();
  renderMeta(); renderContext(); renderPrompt(); renderValidation(); renderRewrite(); renderStorage(); controls();
}
function dirtyInput() { state.dirty = true; renderMeta(); controls(); message('입력이 변경됐습니다. Context를 다시 준비하면 변경된 값으로 실행할 수 있습니다.'); }
function applyPreset(name) {
  const p = {limited:['납기 유지','100000','0','','false'],growth:['주문 회복','100000','10','7','false'],unknown:['','','','','']}[name];
  ['goal','budget','capacity','lead-time','promotion'].forEach((id,i) => $(id).value=p[i]); $('notes').value='';
}
async function prepareContext() {
  setBusy(true); message('Context와 프롬프트를 준비하고 있습니다.');
  try {
    let c;
    if (state.source === 'json') {
      c = JSON.parse($('external-context').value);
      if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('Context JSON 객체를 입력하세요.');
      state.contextRequest = null;
    } else {
      const numberOrNull = id => $(id).value.trim() === '' ? null : Number($(id).value);
      const body = {seller_conditions: {goal:$('goal').value.trim() || null, advertising_budget_won:$('budget').value.trim() || null,
        additional_weekly_capacity:numberOrNull('capacity'),lead_time_days:numberOrNull('lead-time'),
        promotion_active:$('promotion').value === '' ? null : $('promotion').value === 'true',notes:$('notes').value.trim() || null}};
      c = await api(`/products/${encodeURIComponent($('product').value)}/context`,body); state.contextRequest=body;
    }
    const preview = await api('/output/preview',{context:c});
    state.context=c; state.preview=preview; state.record=null; state.attempts=[]; state.attempt=0; state.manual=null; state.dirty=false; state.verified=false;
    updateAttempts(); render(); selectTab('context'); message('');
  } catch(e) { message(e.message,true); } finally {setBusy(false);}
}
async function run() {
  if (!state.context || state.dirty || state.busy) return;
  selectView('flow');
  state.generating=true;
  setBusy(true); state.record=null; state.attempts=[]; state.manual=null; state.verified=false; updateAttempts(); render();
  message(state.health.llm_provider === 'mock' ? '목 응답 생성 · 출력 검증 · 기록 저장 중' : '모델 호출 중입니다. 완료 후 응답·검증·재작성 기록을 표시합니다.');
  try {
    const record = await api('/generations', requestContext(),150000);
    const [saved, trace] = await Promise.all([api(`/generations/${encodeURIComponent(record.generation_id)}`),api(`/generations/${encodeURIComponent(record.generation_id)}/attempts`)]);
    state.record=saved; state.verified=JSON.stringify(saved)===JSON.stringify(record); state.attempts=trace.items; state.attempt=Math.max(0,trace.items.length-1); updateAttempts(); render();
    selectTab(saved.status === 'completed' ? 'response' : 'validation');
    message(saved.status === 'completed' ? '생성 · 검증 · DB 저장을 완료했습니다.' : saved.status === 'provider_failed' ? `모델 호출 실패 · ${saved.error_code} · 실패 기록은 저장했습니다.` : '재작성 후에도 검증에 실패했습니다. 오류와 각 시도를 확인하세요.',saved.status !== 'completed');
    await loadHistory();
  } catch(e) { message(e.message,true); await loadHistory().catch(()=>{}); } finally {state.generating=false;setBusy(false);}
}
async function manualValidate() {
  if (state.busy || state.dirty || !state.context) return;
  setBusy(true); message('모델 호출 없이 출력 하네스를 검사합니다.');
  try {
    state.manual=await api('/output/validate',{...requestContext(),raw_output:$('raw-output').value});
    renderValidation();renderMeta();selectTab('validation');message('수동 검사 완료 · 저장된 생성 결과는 유지됩니다.');
  } catch(e) {message(e.message,true);} finally {setBusy(false);}
}
async function loadHistory(append=false) {
  const offset=append ? state.nextOffset : 0;
  if (append && offset === null) return;
  const data=await api(`/generations?limit=12&offset=${offset}`);
  state.history=append ? [...state.history,...data.items] : data.items; state.nextOffset=data.next_offset;
  renderHistory();
}
function renderHistory() {
  $('history-list').innerHTML=state.history.length ? state.history.map(r => `<button type="button" class="history-item ${state.record?.generation_id===r.generation_id ? 'active' : ''}" data-generation="${esc(r.generation_id)}"><div class="history-top"><span>상품 ${esc(r.product_id)}</span>${statusTag(r.status)}</div><div class="history-id">${esc(r.generation_id)}</div><div class="history-time">${esc(dateText(r.created_at))} · ${esc(r.provider)}</div></button>`).join('') : '<p class="muted">저장된 실행이 없습니다.</p>';
  $('history-more').hidden=state.nextOffset===null;
}
async function loadRecord(id) {
  if (state.busy) return;
  setBusy(true);message('저장된 입력과 실행 기록을 불러옵니다.');
  try {
    const r=await api(`/generations/${encodeURIComponent(id)}`);
    const [c,trace]=await Promise.all([api(`/contexts/${encodeURIComponent(r.context_id)}`),api(`/generations/${encodeURIComponent(id)}/attempts`)]);
    const preview=await api('/output/preview',{context:c});
    state.context=c;state.record=r;state.preview=preview;state.attempts=trace.items;state.attempt=Math.max(0,trace.items.length-1);
    state.manual=null;state.verified=false;state.dirty=false;state.contextRequest=null;
    state.source='json';$('external-context').value=JSON.stringify(c,null,2);sourceView();
    selectView('flow');updateAttempts();render();renderHistory();selectTab('storage');message('저장된 실행 기록을 불러왔습니다. 재호출하지 않았습니다.');
  } catch(e) {message(e.message,true);} finally {setBusy(false);}
}
function sourceView() {
  $('demo-fields').hidden=state.source!=='demo';$('json-fields').hidden=state.source!=='json';
  ['demo','json'].forEach(k => {$('source-'+k).classList.toggle('selected',state.source===k);$('source-'+k).setAttribute('aria-pressed',String(state.source===k));});
}
async function copy(text) {
  try {await navigator.clipboard.writeText(text);toast('복사했습니다.');} catch {toast('브라우저에서 복사를 허용하지 않았습니다. 텍스트를 선택해 복사하세요.');}
}
function exportTrace() {
  const data={exported_at:new Date().toISOString(),context_request:state.contextRequest,context:state.context,
    prompt_preview:state.preview,generation:state.record,attempts:state.attempts,manual_validation:state.manual,
    edited_raw_output:$('raw-output').value};
  const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=`cmo-output-${state.record?.generation_id || state.context.context_id}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function init() {
  const requestedView=location.hash==='#db' ? 'database' : location.hash==='#materials' ? 'materials' : 'flow';
  if (requestedView!=='flow') selectView(requestedView);
  render();updateAttempts();
  try {
    const [health,products]=await Promise.all([api('/health'),api('/products')]);state.health=health;
    if(health.storage_engine==='D1')document.querySelector('.side-footer').innerHTML='입력 API · 출력 하네스 · D1<br><span>실행·성과 기록은 아직 연결 전</span>';
    $('connection').classList.add('online');$('connection').textContent=`${health.deployment==='cloudflare'?'Cloudflare':'로컬'} API · ${health.llm_provider==='mock'?'목 모델':health.llm_provider}`;
    $('foot-mode').textContent=health.llm_provider==='mock' ? '목 응답 모드 · LLM 호출·과금 없음' : `${health.llm_provider} · ${health.llm_model} · ${health.llm_ready === false ? "API 키 미설정" : "실제 API 호출"}`;
    $('paid-mode').hidden=health.llm_provider==='mock';
    $('product').innerHTML=products.items.map(p => `<option value="${esc(p.product_id)}">${esc(p.name)}</option>`).join('');
    if (!products.items.length) throw new Error('선택할 상품이 없습니다. 외부 JSON 입력을 사용할 수 있습니다.');
    await loadHistory();await prepareContext();
  } catch(e) {$('connection').classList.add('offline');$('connection').textContent='연결 확인 필요';message(e.message,true);}
}

$('context-form').addEventListener('submit',e=>{e.preventDefault();selectView('flow');prepareContext();});
$('view-flow').addEventListener('click',()=>selectView('flow'));
$('view-database').addEventListener('click',()=>selectView('database'));
$('view-materials').addEventListener('click',()=>selectView('materials'));
installMaterialEvents();
$('refresh-schema').addEventListener('click',loadDatabaseSchema);
document.querySelectorAll('[data-schema-mode]').forEach(b=>b.addEventListener('click',()=>{state.schemaMode=b.dataset.schemaMode;renderDatabaseSchema();}));
installServiceErdEvents();
$('run-button').addEventListener('click',run);$('validate-button').addEventListener('click',manualValidate);
$('export-trace').addEventListener('click',exportTrace);$('paid-confirm').addEventListener('change',controls);
$('preset').addEventListener('change',()=>{applyPreset($('preset').value);dirtyInput();});
document.querySelectorAll('#demo-fields input,#demo-fields textarea,#demo-fields select').forEach(el=>el.addEventListener('input',dirtyInput));
$('external-context').addEventListener('input',dirtyInput);
['demo','json'].forEach(k=>$('source-'+k).addEventListener('click',()=>{state.source=k;sourceView();dirtyInput();}));
$('context-file').addEventListener('change',async e=>{const file=e.target.files[0];if(!file)return;if(file.size>250000){message('Context 파일은 250 KB 이하로 준비하세요.',true);return;}$('external-context').value=await file.text();dirtyInput();});
document.querySelectorAll('[data-tab]').forEach(el=>{el.addEventListener('click',()=>selectTab(el.dataset.tab));el.addEventListener('keydown',e=>{if(!['ArrowRight','ArrowLeft','Home','End'].includes(e.key))return;e.preventDefault();const tabs=[...document.querySelectorAll('[data-tab]')];let i=tabs.indexOf(el);i=e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;selectTab(tabs[i].dataset.tab,true);});});
$('attempt-select').addEventListener('change',()=>{state.attempt=Number($('attempt-select').value);state.manual=null;updateAttempts();renderPrompt();renderValidation();renderMeta();controls();});
$('raw-output').addEventListener('input',()=>{state.manual=null;$('manual-label').textContent='편집 중 · 저장된 원응답은 유지됩니다.';renderValidation();renderMeta();controls();});
$('restore-response').addEventListener('click',()=>{state.manual=null;updateAttempts();renderValidation();renderMeta();controls();});
$('copy-response').addEventListener('click',()=>copy($('raw-output').value));
$('refresh-history').addEventListener('click',()=>loadHistory().catch(e=>message(e.message,true)));
$('history-more').addEventListener('click',()=>loadHistory(true).catch(e=>message(e.message,true)));
document.addEventListener('click',e=>{const copyButton=e.target.closest('[data-copy]');if(copyButton)copy(buffers.get(copyButton.dataset.copy)||'');const record=e.target.closest('[data-generation]');if(record)loadRecord(record.dataset.generation);const table=e.target.closest('[data-db-table]');if(table){state.selectedTable=table.dataset.dbTable;renderDatabaseSchema();$('database-content').querySelector(`[data-db-table="${CSS.escape(state.selectedTable)}"]`)?.focus();}});
window.addEventListener('hashchange',()=>{const view=location.hash==='#materials'?'materials':location.hash==='#db'?'database':'flow';if(state.view!==view)selectView(view);});
init();
