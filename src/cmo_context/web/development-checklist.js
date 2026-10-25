// Implementation review, maintained with the code. These are read-only statuses.
(() => {
  const host = document.getElementById('checklist-content');
  const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let data;
  let status = 'all';
  let owner = 'all';
  const count = group => group.items.filter(item => item.done).length;
  function renderGroups() {
    const groups = data.groups.filter(g => owner === 'all' || g.owner === owner);
    const visible = groups.map(g => ({...g, visibleItems:g.items.filter(i => status === 'all' || i.done === (status === 'done'))})).filter(g => g.visibleItems.length);
    const owners = Object.fromEntries(data.owners.map(o => [o.id, o.label]));
    const shown = visible.reduce((n,g) => n + g.visibleItems.length, 0);
    host.querySelector('#checklist-visible-count').textContent = `${shown}개 항목 표시`;
    host.querySelector('#checklist-toc').innerHTML = visible.map((g,i) => `<a href="#checklist-section-${esc(g.id)}" data-checklist-section="${esc(g.id)}"><span>${String(data.groups.findIndex(x=>x.id===g.id)+1).padStart(2,'0')}</span>${esc(g.title)}<small>${g.visibleItems.length}</small></a>`).join('');
    host.querySelector('#checklist-groups').innerHTML = visible.map(g => `<section class="checklist-group" id="checklist-section-${esc(g.id)}" aria-labelledby="checklist-heading-${esc(g.id)}">
      <div class="checklist-group-heading"><div><span class="checklist-group-number">${String(data.groups.findIndex(x=>x.id===g.id)+1).padStart(2,'0')}</span><h2 id="checklist-heading-${esc(g.id)}">${esc(g.title)}</h2></div><span class="checklist-owner">${esc(owners[g.owner])}</span></div>
      <div class="checklist-group-meta"><span>${g.scope === 'research' ? '후속 실험 · 기본 흐름과 별도' : '서비스 개발 범위'}</span><span>완료 ${count(g)} / ${g.items.length}</span></div>
      <ul class="checklist-items">${g.visibleItems.map(i => `<li class="checklist-item ${i.done ? 'is-done' : 'is-open'}"><span class="checklist-check" role="img" aria-label="${i.done ? '완료' : '미완료'}">${i.done ? '✓' : ''}</span><div><div class="checklist-item-heading"><h3>${esc(i.title)}</h3><span>${i.done ? '완료' : '미완료'}</span></div><p>${esc(i.detail)}</p></div></li>`).join('')}</ul>
      <details class="checklist-reference"><summary>구현 근거·연결 대상</summary><p>${esc(g.reference)}</p></details>
    </section>`).join('') || '<p class="checklist-empty">이 조건에 해당하는 항목이 없습니다.</p>';
    host.querySelectorAll('[data-checklist-section]').forEach(link => link.addEventListener('click',e=>{
      e.preventDefault();
      // Retain #checklist as the view URL rather than replacing it with a section hash.
      document.getElementById(`checklist-section-${link.dataset.checklistSection}`).scrollIntoView({behavior:'smooth',block:'start'});
    }));
    host.querySelectorAll('[data-checklist-status]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.checklistStatus === status)));
  }
  async function load() {
    try {
      const response = await fetch('/workbench-assets/development-checklist.json', {cache:'no-store'});
      if (!response.ok) throw new Error('체크리스트 자료를 불러오지 못했습니다.');
      data = await response.json();
      const all = data.groups.flatMap(g=>g.items), done = all.filter(i=>i.done).length;
      const research = data.groups.filter(g=>g.scope==='research').reduce((n,g)=>n+g.items.length,0);
      host.innerHTML = `<div class="checklist-scope"><div><strong>구현 확인 기준</strong><p>${esc(data.scope)} · ${esc(data.reviewed_at)} 확인</p><p>완료 = 해당 작업 구현 확인. 미완료 = 개발·연결·평가가 남은 작업. 팀원 별도 구현은 연결 확인 전까지 미완료로 표시.</p></div><span class="checklist-readonly">조회 전용</span></div>
        <div class="checklist-summary"><span><i class="summary-check">✓</i> 완료 <strong>${done}</strong></span><span><i class="summary-open"></i> 미완료 <strong>${all.length-done}</strong></span><span class="checklist-summary-note">${all.length}개 작업 · 추가 학습 ${research}개는 후속 실험</span></div>
        <div class="checklist-filters"><div class="checklist-status-filters" role="group" aria-label="개발 상태 필터"><button type="button" data-checklist-status="all" aria-pressed="true">전체</button><button type="button" data-checklist-status="open" aria-pressed="false">미완료</button><button type="button" data-checklist-status="done" aria-pressed="false">완료</button></div><div class="checklist-owner-filter"><label for="checklist-owner-select">담당</label><select id="checklist-owner-select"><option value="all">전체 담당</option>${data.owners.map(o=>`<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('')}</select></div><span id="checklist-visible-count"></span></div>
        <div class="checklist-body"><aside class="checklist-index"><span class="checklist-index-title">개발 단계</span><nav id="checklist-toc" aria-label="체크리스트 목차"></nav><p>상태는 코드 확인 후 갱신.<br>개발 항목의 개수는 서비스 완성도 점수가 아닙니다.</p></aside><div id="checklist-groups"></div></div>`;
      host.querySelectorAll('[data-checklist-status]').forEach(b => b.addEventListener('click',()=>{status=b.dataset.checklistStatus;renderGroups();}));
      host.querySelector('#checklist-owner-select').addEventListener('change',e=>{owner=e.target.value;renderGroups();});
      renderGroups();
    } catch(e) {
      host.replaceChildren();
      const message = document.createElement('p');message.textContent=e.message;
      const retry = document.createElement('button');retry.className='button secondary';retry.textContent='다시 불러오기';retry.addEventListener('click',load);
      host.append(message,retry);
    }
  }
  load();
})();
