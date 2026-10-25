'use strict';
// Both views use only inspected tables, columns and foreign-key constraints.
// The design document supplies human-readable explanations, never schema edges.
function databaseViewModel(schema, documentation) {
  const descriptions=new Map((documentation?.tables||[]).map(t=>[t.name,t]));
  const groupLabels=new Map((documentation?.groups||[]).map(g=>[g.id,g.label]));
  const bridgeInfo={runtime_links:{label:'입력·조건·생성 연결',purpose:'생성 기록이 어느 요청·입력·판매자 조건을 사용했는지 외래키로 연결합니다.'},decision_targets:{label:'선택 대상 연결',purpose:'판매자의 선택이 어떤 의사결정 제안 또는 콘텐츠 버전을 대상으로 하는지 연결합니다.'}};
  const tables=(schema?.databases||[]).flatMap(d=>d.tables.map(t=>{
    const doc=descriptions.get(t.name),bridge=bridgeInfo[t.name];
    const group=doc?.group|| (bridge?t.database_id: 'runtime_'+t.database_id);
    return {...t,group,label:doc?.label||bridge?.label||t.label||t.name,purpose:doc?.purpose||bridge?.purpose||t.purpose||'',documentation:doc||null};
  }));
  const ids=new Map(tables.map(t=>[t.table_id,t])),byName=new Map();
  tables.forEach(t=>{const list=byName.get(t.name)||[];list.push(t);byName.set(t.name,list);});
  const relationships=[],unresolved=[];
  for(const child of tables){
    const constraints=new Map();
    for(const f of child.foreign_keys){const key=String(f.id);if(!constraints.has(key))constraints.set(key,[]);constraints.get(key).push(f);}
    for(const [id,fields] of constraints){
      fields.sort((a,b)=>a.sequence-b.sequence);
      const candidates=byName.get(fields[0].target_table)||[];
      const parent=candidates.find(t=>t.database_id===child.database_id)|| (candidates.length===1?candidates[0]:null);
      if(!parent){unresolved.push({child:child.name,target:fields[0].target_table,constraint:id});continue;}
      const parentPK=parent.columns.filter(c=>c.primary_key_order).sort((a,b)=>a.primary_key_order-b.primary_key_order);
      relationships.push({id:child.table_id+':fk:'+id,parent:parent.name,child:child.name,parent_id:parent.table_id,child_id:child.table_id,
        fields:fields.map((f,i)=>({parent:f.target_column||parentPK[i]?.name||'(기본키)',child:f.column})),
        kind:'foreign_key',on_delete:fields[0].on_delete,on_update:fields[0].on_update,note:'DB 외래키'});
    }
  }
  for(const r of schema?.relationships||[])if(r.kind!=='foreign_key'){
    const parent=ids.get(r.parent_table),child=ids.get(r.child_table);
    if(parent&&child)relationships.push({id:'ref:'+r.parent_table+':'+r.child_table+':'+r.child_column,parent:parent.name,child:child.name,parent_id:parent.table_id,child_id:child.table_id,fields:[{parent:r.parent_column,child:r.child_column}],kind:r.kind,note:r.note});
    else unresolved.push({child:r.child_table,target:r.parent_table,constraint:'ID 참조'});
  }
  const groupIDs=[...new Set(tables.map(t=>t.group))];
  const groups=groupIDs.map(id=>({id,label:groupLabels.get(id)||({'runtime_input':'수집·분석·정책 보관','runtime_output':'생성·콘텐츠 보관','runtime_materials':'HTML·OCR 자료','runtime_source':'수집 보관'}[id])||id}));
  groups.sort((a,b)=>{const rank=id=>['source','input','generation','execution','performance','evaluation','runtime_input','runtime_output','runtime_materials'].indexOf(id);return (rank(a.id)<0?99:rank(a.id))-(rank(b.id)<0?99:rank(b.id));});
  const focuses=(documentation?.focuses||[{id:'all',label:'전체',tables:tables.map(t=>t.name)}]).map(f=>({...f,tables:f.id==='all'?tables.map(t=>t.name):[...new Set([...f.tables,...(f.id==='lifecycle'?['runtime_links','decision_targets']:[])])]}));
  return {tables,relationships,groups,focuses,unresolved};
}
function servicePositions(tables, focus, groups) {
  const positions=new Map();
  const order=['stores','api_connections','products','snapshots','product_snapshots','metric_observations','ad_product_links','store_planning','store_planning_versions','contexts','tasks','seller_conditions','runtime_links','question_sets','question_answers','context_cases','operation_events','domain_documents','policy_versions','generations','generation_attempts','proposals','content_versions','decisions','decision_targets','executions','execution_verifications','publications','performance_reviews','metric_comparisons','cases','channel_observations','tracking_links','tracking_daily','tracking_dedup','eval_cases','eval_runs','eval_results'];
  const rank=name=>order.includes(name)?order.indexOf(name):999;
  groups.forEach((g,x)=>tables.filter(t=>t.group===g.id).sort((a,b)=>rank(a.name)-rank(b.name)).forEach((t,y)=>positions.set(t.name,{x:35+x*252,y:60+y*188})));
  tables.filter(t=>!positions.has(t.name)).forEach((t,i)=>positions.set(t.name,{x:35+groups.length*252,y:60+i*188}));
  return positions;
}
function schemaRelationRows(rels) {
  if(!rels.length)return '<p class="schema-note">선언된 외래키 또는 확인된 ID 참조가 없습니다.</p>';
  return `<div class="table-wrap"><table class="data-table schema-relations-table"><thead><tr><th>참조되는 테이블 · 컬럼</th><th>참조하는 테이블 · 컬럼</th><th>연결 방식</th><th>삭제 / 갱신</th></tr></thead><tbody>${rels.map(r=>`<tr data-relation-id="${esc(r.id)}"><td><button type="button" data-service-table="${esc(r.parent)}">${esc(r.parent)}</button><code>${esc(r.fields.map(f=>f.parent).join(', '))}</code></td><td><button type="button" data-service-table="${esc(r.child)}">${esc(r.child)}</button><code>${esc(r.fields.map(f=>f.child).join(', '))}</code></td><td>${esc(r.kind==='foreign_key'?'외래키'+(r.fields.length>1?' · 복합키':''):'ID 참조 · FK 미선언')}</td><td>${esc(r.kind==='foreign_key'?r.on_delete+' / '+r.on_update:r.note)}</td></tr>`).join('')}</tbody></table></div>`;
}
function schemaTableDetail(t,model) {
  const rels=model.relationships.filter(r=>r.parent_id===t.table_id||r.child_id===t.table_id);
  const doc=t.documentation,pk=t.columns.filter(c=>c.primary_key_order).sort((a,b)=>a.primary_key_order-b.primary_key_order);
  return `<section class="schema-table-detail" id="service-table-detail"><div class="erd-detail-heading"><h3>${esc(t.name)} <small>${esc(t.label)}</small></h3>${tag('저장 '+t.row_count+'건','green')}</div><p class="erd-description">${esc(t.purpose)}</p>
    ${t.write_when?`<p class="schema-note">저장 시점: ${esc(t.write_when)} · ${esc(t.write_mode||'')}</p>`:''}
    <div class="table-wrap"><table class="data-table"><thead><tr><th>실제 컬럼</th><th>자료형</th><th>키</th><th>NOT NULL</th><th>기본값</th><th>설명</th></tr></thead><tbody>${t.columns.map(c=>`<tr><td><code>${esc(c.name)}</code></td><td>${esc(c.type)}</td><td>${esc([c.primary_key_order?'PK '+c.primary_key_order:'',...t.foreign_keys.filter(f=>f.column===c.name).map(f=>'FK → '+f.target_table+'.'+(f.target_column||'(기본키)'))].filter(Boolean).join(' / ')||'—')}</td><td>${c.not_null?'선언됨':'—'}</td><td><code>${esc(c.default??'—')}</code></td><td>${esc(doc?.fields.find(f=>f.name===c.name)?.description||'—')}</td></tr>`).join('')}</tbody></table></div>
    <p class="schema-note">기본키: ${esc(pk.map(c=>c.name).join(', ')||'없음')}${pk.length>1?' · 복합키':''}. 컬럼·키·저장 건수는 실제 DB 조회 결과입니다.</p>
    ${doc?.rules?.length?`<details class="details"><summary>업무 규칙 · 설명</summary><ul>${doc.rules.map(r=>`<li>${esc(r)}</li>`).join('')}</ul></details>`:''}
    <div class="section-label">이 테이블의 연결 · ${rels.length}개</div>${schemaRelationRows(rels)}
    ${t.json_fields?.length?`<details class="details"><summary>JSON 내부 항목 · SQL 컬럼과 별도</summary><div class="erd-json-fields">${t.json_fields.map(k=>`<code>${esc(k)}</code>`).join('')}</div></details>`:''}
    ${details('CREATE TABLE · 실제 DDL',t.ddl,'db-ddl')}${details('실제 인덱스 · 외래키',{indexes:t.indexes,foreign_keys:t.foreign_keys},'db-keys')}</section>`;
}
function schemaTableIndex(model,selected,highlight) {
  return `<div class="schema-index">${model.groups.map(g=>`<div><strong>${esc(g.label)}</strong>${model.tables.filter(t=>t.group===g.id).map(t=>`<button type="button" class="${t.name===selected.name?'selected':''} ${highlight&&!highlight.has(t.name)?'muted':''}" aria-pressed="${t.name===selected.name}" data-service-table="${esc(t.name)}"><code>${esc(t.name)}</code><small>${esc(t.label)} · ${t.row_count}건</small></button>`).join('')}</div>`).join('')}</div>`;
}
function renderServiceErd() {
  if(!state.database){$('database-content').innerHTML=blank('DB 구조 조회 중','실제 테이블·외래키·저장 건수를 읽고 있습니다.');return;}
  const model=databaseViewModel(state.database,state.serviceSchema),selected=model.tables.find(t=>t.name===state.serviceTable)||model.tables[0];
  if(!selected){$('database-content').innerHTML=blank('조회된 테이블 없음','DB 연결 상태를 확인해주세요.');return;}
  state.serviceTable=selected.name;state.selectedTable=selected.table_id;
  const focus=model.focuses.find(f=>f.id===state.schemaFocus)||model.focuses[0];
  const highlight=focus.id==='all'?null:new Set(focus.tables);
  const fk=model.relationships.filter(r=>r.kind==='foreign_key'),refs=model.relationships.filter(r=>r.kind!=='foreign_key');
  const metadata=`<div class="schema-summary"><strong>실제 DB ${model.tables.length}개 테이블 · 외래키 ${fk.length}개 · ID 참조 ${refs.length}개</strong><p>업무 흐름 보기와 테이블 상세 보기는 같은 조회 결과를 사용합니다. 연결 테이블과 운영 보조 테이블도 모두 포함합니다.</p><span>${esc(state.database.engine)} · ${esc(dateText(state.database.inspected_at))} 조회${state.schemaLoading?' · 갱신 중':''}</span></div>`;
  const focusUI=`<div class="schema-focus" role="group" aria-label="업무 영역 강조">${model.focuses.map(f=>`<button type="button" data-schema-focus="${esc(f.id)}" aria-pressed="${focus.id===f.id}">${esc(f.label)}</button>`).join('')}</div><p class="schema-note">영역 선택은 강조만 바꿉니다. ${model.tables.length}개 테이블과 모든 연결은 계속 표시됩니다.</p>`;
  let view;
  if(state.schemaMode==='actual'){
    view=`<details class="details" open><summary>실제 테이블 선택 · ${model.tables.length}개</summary>${schemaTableIndex(model,selected,highlight)}</details>`;
  }else{
    const pos=servicePositions(model.tables,focus.id,model.groups),width=Math.max(...[...pos.values()].map(p=>p.x))+245,height=Math.max(...[...pos.values()].map(p=>p.y))+190;
    const paths=model.relationships.map((r,i)=>{
      const a=pos.get(r.parent),b=pos.get(r.child),active=r.parent===selected.name||r.child===selected.name;
      let d;
      if(r.parent===r.child){const x=a.x+218,y=a.y+100;d=`M${x},${y-25} C${x+35},${y-55} ${x+35},${y+55} ${x},${y+25}`;}
      else if(a.x===b.x){const x=a.x+218,y1=a.y+100,y2=b.y+100,lane=x+18+(i%4)*5;d=`M${x},${y1} C${lane},${y1} ${lane},${y2} ${x},${y2}`;}
      else{const forward=b.x>a.x,x1=a.x+(forward?218:0),x2=b.x+(forward?0:218),y1=a.y+100,y2=b.y+100;d=`M${x1},${y1} C${x1+(forward?28:-28)},${y1} ${x2+(forward?-28:28)},${y2} ${x2},${y2}`;}
      return `<path data-relation-id="${esc(r.id)}" d="${d}" class="schema-edge ${active?'active':''} ${r.kind==='foreign_key'?'enforced':'planned'}" marker-end="url(#erd-arrow${active?'-active':''})"><title>${esc(r.parent+' ('+r.fields.map(f=>f.parent).join(', ')+') → '+r.child+' ('+r.fields.map(f=>f.child).join(', ')+') · '+r.note)}</title></path>`;
    }).join('');
    const nodes=model.tables.map(t=>{
      const p=pos.get(t.name),keys=t.columns.filter(c=>c.primary_key_order||t.foreign_keys.some(f=>f.column===c.name));
      const fields=(keys.length?keys:t.columns).slice(0,4);
      return `<g class="schema-node ${t.name===selected.name?'selected':''} ${highlight&&!highlight.has(t.name)?'muted':''}" transform="translate(${p.x},${p.y})" data-service-table="${esc(t.name)}" role="button" tabindex="0" aria-label="${esc(t.name+' · '+t.label)} 상세" aria-pressed="${t.name===selected.name}"><rect width="218" height="154" rx="9"/><text x="14" y="25" class="schema-node-name">${esc(t.name)}</text><text x="14" y="46" class="schema-node-label">${esc(t.label.length>23?t.label.slice(0,22)+'…':t.label)}</text><text x="14" y="66" class="schema-node-status implemented">저장 ${t.row_count}건 · ${t.columns.length}컬럼</text><path d="M14,77 H204" class="schema-divider"/>${fields.map((c,i)=>`<text x="14" y="96" dy="${i*16}" class="schema-field"><tspan class="schema-key">${c.primary_key_order?'PK':''}${t.foreign_keys.some(f=>f.column===c.name)?(c.primary_key_order?'/FK':'FK'):c.primary_key_order?'':'·'}</tspan><tspan x="61">${esc(c.name.length>21?c.name.slice(0,20)+'…':c.name)}</tspan></text>`).join('')}</g>`;
    }).join('');
    view=`<div class="schema-graph-toolbar"><span>${model.tables.length}개 테이블 · ${model.relationships.length}개 연결 <small>박스 선택 → 연결 강조 · 컬럼 상세</small></span><div><button type="button" data-erd-zoom="out" aria-label="ERD 축소">−</button><span>${Math.round(state.erdZoom*100)}%</span><button type="button" data-erd-zoom="in" aria-label="ERD 확대">+</button><button type="button" data-erd-zoom="fit">전체 너비 맞춤</button></div></div><div class="schema-graph-scroll" id="service-graph-scroll"><svg width="${width*state.erdZoom}" height="${height*state.erdZoom}" viewBox="0 0 ${width} ${height}" aria-label="실제 DB 전체 업무 흐름"><defs><marker id="erd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10" fill="#a9b5c7"/></marker><marker id="erd-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10" fill="#3478f6"/></marker></defs>${model.groups.map((g,i)=>`<text x="${35+i*252}" y="28" class="schema-group">${esc(g.label)}</text>`).join('')}${paths}${nodes}</svg></div><div class="schema-graph-legend"><span>실선: DB 외래키</span><span>점선: ID 참조 · FK 미선언</span><span>파란 선: 선택 테이블의 연결</span><span>화살표: 참조되는 쪽 → 참조하는 쪽</span></div><details class="details"><summary>전체 테이블 목록 · ${model.tables.length}개</summary>${schemaTableIndex(model,selected,highlight)}</details>`;
  }
  $('database-content').innerHTML=metadata+focusUI+view+schemaTableDetail(selected,model)+`<details class="details"><summary>전체 연결 목록 · ${model.relationships.length}개 · 복합키는 한 연결로 표시</summary>${schemaRelationRows(model.relationships)}</details>`+(model.unresolved.length?`<p class="erd-error">조회되지 않은 참조 대상 ${model.unresolved.length}개: ${esc(model.unresolved.map(r=>r.child+' → '+r.target).join(', '))}</p>`:'');
}
function installServiceErdEvents() {
  function activate(e) {
    const focus=e.target.closest('[data-schema-focus]'),table=e.target.closest('[data-service-table]'),zoom=e.target.closest('[data-erd-zoom]');
    if(!focus&&!table&&!zoom)return;
    const scroll=$('service-graph-scroll'),previous=scroll?{left:scroll.scrollLeft,top:scroll.scrollTop}:null;
    if(focus)state.schemaFocus=focus.dataset.schemaFocus;
    if(table)state.serviceTable=table.dataset.serviceTable;
    if(zoom&&scroll){const v=zoom.dataset.erdZoom;state.erdZoom=v==='fit'?Math.max(0.25,Math.min(1,(scroll.clientWidth-20)/scroll.querySelector('svg').viewBox.baseVal.width)):Math.max(0.25,Math.min(1.6,state.erdZoom+(v==='in'?0.15:-0.15)));}
    renderDatabaseSchema();
    const next=$('service-graph-scroll');if(previous&&next){next.scrollLeft=previous.left;next.scrollTop=previous.top;}
    if(table)$('service-table-detail').scrollIntoView({block:'start',behavior:'smooth'});
  }
  document.addEventListener('click',activate);
  document.addEventListener('keydown',e=>{if(['Enter',' '].includes(e.key)&&e.target.matches('svg [data-service-table]')){e.preventDefault();activate(e);}});
}
