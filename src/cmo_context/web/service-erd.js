'use strict';
const schemaStatus = {implemented:'DB 구현',embedded:'JSON 저장 · 분리 예정',planned:'설계'};
function servicePositions(tables, focus, groups) {
  const positions=new Map();
  if (focus==='lifecycle') {
    const rows=[['contexts','generations','proposals','decisions','executions','execution_verifications'],['context_cases','cases','metric_comparisons','performance_reviews']];
    rows.forEach((row,y)=>row.forEach((n,x)=>positions.set(n,{x:35+x*260,y:55+y*275})));
  } else {
    groups.forEach((g,x)=>tables.filter(t=>t.group===g.id).forEach((t,y)=>positions.set(t.name,{x:35+x*260,y:55+y*198})));
  }
  return positions;
}
function renderServiceErd() {
  const s=state.serviceSchema;
  if (!s) {$('database-content').innerHTML=blank('서비스 설계 조회 중','선택·실행·성과와 전체 데이터 관계를 불러옵니다.');return;}
  const focus=s.focuses.find(f=>f.id===state.schemaFocus)||s.focuses[0];
  const tables=s.tables.filter(t=>focus.tables.includes(t.name));
  const groups=s.groups.filter(g=>tables.some(t=>t.group===g.id));
  const pos=servicePositions(tables,focus.id,groups);
  const width=Math.max(...[...pos.values()].map(p=>p.x))+240;
  const height=Math.max(...[...pos.values()].map(p=>p.y))+205;
  const selected=s.tables.find(t=>t.name===state.serviceTable)||tables[0];
  const rels=s.relationships.filter(r=>pos.has(r.parent)&&pos.has(r.child));
  const paths=rels.map((r,i)=>{
    const a=pos.get(r.parent),b=pos.get(r.child);const sameRow=a.y===b.y;
    let x1=a.x+218,y1=a.y+85,x2=b.x,y2=b.y+85;
    if(b.x<=a.x){x1=a.x+109;x2=b.x+109;y1=a.y+170;y2=b.y+170;}
    const d=sameRow&&b.x>a.x ? `M${x1},${y1} C${x1+25},${y1} ${x2-25},${y2} ${x2},${y2}` :
      b.x<=a.x ? `M${x1},${y1} C${x1},${Math.max(y1,y2)+25+i%3*7} ${x2},${Math.max(y1,y2)+25+i%3*7} ${x2},${y2}` :
      `M${x1},${y1} C${x1+24},${y1} ${x2-24},${y2} ${x2},${y2}`;
    const active=r.parent===selected.name||r.child===selected.name;
    return `<path d="${d}" class="schema-edge ${active?'active':''} ${r.kind==='foreign_key'?'enforced':'planned'}" marker-end="url(#erd-arrow${active?'-active':''})"><title>${esc(`${r.parent}.${r.parent_column} → ${r.child}.${r.child_column} · ${r.cardinality} · ${r.note}`)}</title></path>`;
  }).join('');
  const nodes=tables.map(t=>{
    const p=pos.get(t.name);const keyfields=t.fields.filter(f=>f.key);
    const markers=t.fields.filter(f=>['choice','state','result','status','executed_at','review_status'].includes(f.name));
    const fields=markers.length ? [...keyfields.slice(0,2),...markers].slice(0,4) : (keyfields.length?keyfields.slice(0,4):t.fields.slice(0,3));
    return `<g class="schema-node ${t.name===selected.name?'selected':''}" transform="translate(${p.x},${p.y})" data-service-table="${esc(t.name)}" role="button" tabindex="0" aria-label="${esc(t.name)} · ${esc(t.label)} 상세" aria-pressed="${t.name===selected.name}"><rect width="218" height="170" rx="9"/><text x="14" y="25" class="schema-node-name">${esc(t.name)}</text><text x="14" y="46" class="schema-node-label">${esc(t.label)}</text><text x="14" y="67" class="schema-node-status ${t.status}">${esc(schemaStatus[t.status])}</text><path d="M14,78 H204" class="schema-divider"/>${fields.map((f,i)=>`<text x="14" y="99" dy="${i*17}" class="schema-field"><tspan class="schema-key">${esc(f.key.includes('PK')?(f.key.includes('FK')?'PK/FK':'PK'):f.key.includes('FK')?'FK':f.key?'REF':'·')}</tspan><tspan x="61">${esc(f.name.length>22?f.name.slice(0,21)+'…':f.name)}</tspan></text>`).join('')}</g>`;
  }).join('');
  const actual=state.database?.databases.flatMap(d=>d.tables).find(t=>t.table_id===selected.current_table_id);
  const selectedRels=s.relationships.filter(r=>r.parent===selected.name||r.child===selected.name);
  $('database-content').innerHTML=`<div class="schema-summary"><strong>선택과 실행은 별도 기록</strong><p><code>decisions.choice</code> 수락·거절·보류 → <code>executions.state</code> 실제 반영 상태 → <code>execution_verifications.result</code> 반영 확인 결과</p><span>${s.tables.length}개 테이블 설계 · DB 구현 3개 · 제안·과거 사례는 현재 JSON에 포함</span></div>
    <div class="schema-focus" role="group" aria-label="서비스 ERD 영역">${s.focuses.map(f=>`<button type="button" data-schema-focus="${esc(f.id)}" aria-pressed="${focus.id===f.id}">${esc(f.label)}</button>`).join('')}</div>
    <div class="schema-graph-toolbar"><span>${esc(focus.label)} · ${tables.length}개 테이블 <small>박스 선택 → 필드·연결 상세</small></span><div><button type="button" data-erd-zoom="out" aria-label="ERD 축소">−</button><span>${Math.round(state.erdZoom*100)}%</span><button type="button" data-erd-zoom="in" aria-label="ERD 확대">+</button><button type="button" data-erd-zoom="fit">전체 보기</button></div></div>
    <div class="schema-graph-scroll" id="service-graph-scroll"><svg width="${width*state.erdZoom}" height="${height*state.erdZoom}" viewBox="0 0 ${width} ${height}" aria-label="${esc(focus.label)} 테이블 관계도"><defs><marker id="erd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10" fill="#a9b5c7"/></marker><marker id="erd-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10" fill="#3478f6"/></marker></defs>${focus.id!=='lifecycle'?groups.map((g,i)=>`<text x="${35+i*260}" y="28" class="schema-group">${esc(g.label)}</text>`).join(''):''}${paths}${nodes}</svg></div>
    <div class="schema-graph-legend"><span>실선: 현재 DB 외래키</span><span>점선: ID 연결·추가 설계 관계</span><span>파란 선: 선택한 테이블의 관계</span><span>화살표: 참조되는 쪽 → 참조하는 쪽</span></div>
    <details class="details"><summary>전체 테이블 목록 · ${s.tables.length}개</summary><div class="schema-index">${s.groups.map(g=>`<div><strong>${esc(g.label)}</strong>${s.tables.filter(t=>t.group===g.id).map(t=>`<button type="button" data-service-table="${esc(t.name)}">${esc(t.name)}<small>${esc(t.label)}</small></button>`).join('')}</div>`).join('')}</div></details>
    <section class="schema-table-detail" id="service-table-detail"><div class="erd-detail-heading"><h3>${esc(selected.name)} <small>${esc(selected.label)}</small></h3>${tag(schemaStatus[selected.status],selected.status==='implemented'?'green':'blue')}</div><p class="erd-description">${esc(selected.purpose)}</p><p class="schema-note">${esc(selected.note)}${actual?` 현재 저장 ${actual.row_count}건.`:''}</p>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>필드</th><th>자료형</th><th>키</th><th>설명</th></tr></thead><tbody>${selected.fields.map(f=>`<tr><td><code>${esc(f.name)}</code></td><td>${esc(f.type)}</td><td>${esc(f.key||'—')}</td><td>${esc(f.description||'—')}</td></tr>`).join('')}</tbody></table></div>
    ${selected.rules.length?`<ul class="schema-rules">${selected.rules.map(r=>`<li>${esc(r)}</li>`).join('')}</ul>`:''}
    <div class="section-label">연결 관계 · ${selectedRels.length}개</div><div class="schema-relation-detail">${selectedRels.map(r=>`<div><button type="button" data-service-table="${esc(r.parent)}">${esc(r.parent)}</button><code>${esc(r.parent_column)}</code><span>→ ${esc(r.cardinality)} →</span><button type="button" data-service-table="${esc(r.child)}">${esc(r.child)}</button><code>${esc(r.child_column)}</code><small>${esc(r.kind==='foreign_key'?'현재 DB FK':r.kind==='application_reference'?'현재 ID 참조': '추가 설계 참조')} ${esc(r.note)}</small></div>`).join('')}</div></section>
    <details class="details"><summary>반영 여부 기록 예시 · 상세 설명 수정</summary><ol class="schema-example">${s.decision_example.map(e=>`<li><code>${esc(e.table)}</code><strong>${esc(e.meaning)}</strong><span>${esc(e.value)}</span></li>`).join('')}</ol></details>
    <p class="schema-note">전체 ERD는 개발 설계 초안. ‘현재 DB 구현’에서 실제 생성된 SQL 테이블과 저장 건수를 확인할 수 있습니다. 성과 관찰 결과는 실행 당시 조건과 함께 보관하며, 검토된 사례를 다음 Context에 연결합니다.</p>`;
}
function installServiceErdEvents() {
  function activate(e) {
    const focus=e.target.closest('[data-schema-focus]');
    const table=e.target.closest('[data-service-table]');
    const zoom=e.target.closest('[data-erd-zoom]');
    if (!focus&&!table&&!zoom) return;
    const scroll=$('service-graph-scroll');const previous=scroll?{left:scroll.scrollLeft,top:scroll.scrollTop}:null;
    if(focus){state.schemaFocus=focus.dataset.schemaFocus;state.erdZoom=focus.dataset.schemaFocus==='lifecycle'?0.8:0.8;}
    if(table)state.serviceTable=table.dataset.serviceTable;
    if(zoom){const v=zoom.dataset.erdZoom;state.erdZoom=v==='fit'?Math.max(0.25,Math.min(1,(scroll.clientWidth-20)/ (scroll.querySelector('svg').viewBox.baseVal.width))):Math.max(0.25,Math.min(1.6,state.erdZoom+(v==='in'?0.15:-0.15)));}
    renderDatabaseSchema();
    if(previous&&!focus){$('service-graph-scroll').scrollLeft=previous.left;$('service-graph-scroll').scrollTop=previous.top;}
    if(table) $('service-table-detail').scrollIntoView({block:'start',behavior:'smooth'});
  }
  document.addEventListener('click',activate);
  document.addEventListener('keydown',e=>{if(['Enter',' '].includes(e.key)&&e.target.matches('svg [data-service-table]')){e.preventDefault();activate(e);}});
}
