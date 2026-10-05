'use strict';
const materialState={catalog:null,detail:null,job:null,ref:'P003',tab:'source',loading:false,error:null,selectedImages:new Set(),timer:null,loadSeq:0,browserActive:false,browserProgress:null};
const materialStatuses={queued:'대기',running:'OCR 처리 중',completed:'완료',partial:'일부 이미지 실패',failed:'실패',missing:'미추출',ocr_low_confidence:'OCR 신뢰도 확인 필요',cross_source_match:'본문·OCR 일치',cross_source_difference:'본문·OCR 차이',html_only:'본문에서만 추출',ocr_only:'OCR에서만 추출',review_confirmed:'확인 완료',excluded:'제외'};
async function loadMaterials(force=false){
  if(materialState.catalog&&!force){renderMaterials();return;}
  materialState.loading=true;renderMaterials();
  try{materialState.catalog=await api('/materials/products');await selectMaterialProduct(materialState.ref);}
  catch(e){materialState.error=e.message;renderMaterials();}
  finally{materialState.loading=false;renderMaterials();}
}
async function selectMaterialProduct(ref){
  const seq=++materialState.loadSeq;clearTimeout(materialState.timer);materialState.ref=ref;materialState.job=null;materialState.detail=null;materialState.error=null;materialState.tab='source';renderMaterials();
  try{
    const d=await api('/materials/products/'+encodeURIComponent(ref));if(seq!==materialState.loadSeq)return;
    materialState.detail=d;materialState.selectedImages=new Set(d.images.map(i=>i.image_id));
    if(d.latest_job)materialState.job=await api('/materials/jobs/'+encodeURIComponent(d.latest_job));
    renderMaterials();scheduleMaterialPoll();
  }catch(e){if(seq===materialState.loadSeq){materialState.error=e.message;renderMaterials();}}
}
function scheduleMaterialPoll(){
  clearTimeout(materialState.timer);
  if(materialState.catalog?.ocr_execution==='browser'||!['queued','running'].includes(materialState.job?.status))return;
  materialState.timer=setTimeout(async()=>{
    const jid=materialState.job.job_id;const seq=materialState.loadSeq;
    try{const job=await api('/materials/jobs/'+jid);if(seq!==materialState.loadSeq)return;materialState.job=job;renderMaterials();scheduleMaterialPoll();}
    catch(e){materialState.error=e.message;renderMaterials();}
  },2000);
}
async function startMaterialOCR(){
  if(!materialState.detail||!materialState.selectedImages.size)return;
  materialState.error=null;
  try{materialState.job=await api(`/materials/products/${materialState.ref}/prepare`,{image_ids:[...materialState.selectedImages]});materialState.tab='ocr';renderMaterials();
    if(materialState.catalog.ocr_execution==='browser'){
      materialState.browserActive=true;renderMaterials();
      materialState.job=await runBrowserOCR(materialState.job,materialState.detail.images,
        async result=>{const saved=await api('/materials/jobs/'+materialState.job.job_id+'/images',result);materialState.job=saved;renderMaterials();return saved;},
        status=>{materialState.browserProgress=status;const node=document.getElementById('browser-ocr-progress');if(node)node.textContent=status;});
    }else scheduleMaterialPoll();
  }catch(e){materialState.error=e.message;}
  finally{materialState.browserActive=false;materialState.browserProgress=null;renderMaterials();}
}
function materialStatus(value){return tag(materialStatuses[value]||value,['completed','review_confirmed'].includes(value)?'green':['failed','cross_source_difference'].includes(value)?'red':'blue');}
function renderMaterials(){
  const m=materialState,d=m.detail,j=m.job;
  if(!m.catalog){$('materials-content').innerHTML=m.error?`<p class="danger-note">${esc(m.error)}</p><button type="button" class="button secondary" data-material-reload>다시 불러오기</button>`:blank('상품 자료 불러오는 중','아임우드 로컬 상품 내보내기 자료');return;}
  const browser=m.catalog.ocr_execution==='browser';
  const busy=browser?m.browserActive:['queued','running'].includes(j?.status);
  const tabs=[['source','01','본문·이미지'],['ocr','02','이미지 OCR'],['compare','03','정보 대조·확인'],['canonical','04','표준 상품 정보']];
  let content='';
  if(d&&m.tab==='source'){
    const parsed=d.parsed;
    content=`${heading('본문 파싱 결과',parsed.input_mode==='parsed_export'?'팀원 코드로 추출된 text·blocks 사용 · 원본 HTML 미포함':'원본 HTML에서 텍스트·이미지 블록 추출',tag(`${parsed.blocks.length}개 블록`))}
      <div class="material-summary"><div><small>상품 식별값</small><code>${esc(d.product_id)}</code></div><div><small>본문 텍스트</small><strong>${parsed.text.length.toLocaleString()}자</strong></div><div><small>상세 이미지</small><strong>${d.images.length}개</strong></div><div><small>자료 관측 시각</small><strong>${esc(dateText(d.observed_at))}</strong></div></div>
      <div class="material-columns"><div><h3>HTML 본문에서 추출한 텍스트</h3><pre class="material-plain">${esc(parsed.text)}</pre></div><div><h3>상세 이미지 · OCR 대상 선택</h3><div class="material-image-actions"><button type="button" class="text-button" data-material-images="all">전체 선택</button><button type="button" class="text-button" data-material-images="none">선택 해제</button></div><div class="material-images">${d.images.map((i,index)=>`<label class="material-image"><img loading="lazy" src="${esc(i.preview_url)}" alt="상세 이미지 ${index+1}"><span><input type="checkbox" data-material-image="${esc(i.image_id)}" ${m.selectedImages.has(i.image_id)?'checked':''} ${busy?'disabled':''}> 이미지 ${index+1}</span><small>${esc(i.availability)}</small></label>`).join('')}</div></div></div>
      <details class="details"><summary>텍스트·이미지 블록 순서 확인</summary>${code('HTML 파싱 블록',parsed.blocks,'material-blocks')}</details>
      <details class="details"><summary>원본 HTML 파서 직접 검사</summary><p class="schema-note">팀원 TextOnly·clean 로직을 바탕으로 블록과 이미지 URL을 보존하도록 확장.</p><textarea id="material-html" class="code-input" rows="5" spellcheck="false" placeholder="상세설명 HTML을 붙여 넣으세요"></textarea><button type="button" class="button secondary" data-material-parse>HTML 파싱만 검사</button><div id="material-parse-result"></div></details>`;
  }else if(d&&m.tab==='ocr'){
    content=heading('상세 이미지 OCR',browser?'Tesseract.js · 이 브라우저에서 처리 · 한국어·영어 · 결과는 D1 저장':'Apple Vision · 로컬 실행 · 한국어·영어 · 긴 이미지는 구간별 처리')+
      (browser?'<p id="browser-ocr-progress" class="schema-note">'+esc(m.browserProgress||'처리 중에는 이 탭을 열어 두세요. 중단된 작업은 이어서 실행할 수 있습니다.')+'</p>':'')+
      (j?`<div class="material-progress"><strong>${esc(materialStatuses[j.status])}</strong><span>${j.progress.done} / ${j.progress.total}개 이미지 처리</span><progress max="${j.progress.total}" value="${j.progress.done}"></progress></div>`:'')+
      (j?.images.length?`<div class="material-ocr-grid">${j.images.map((i,index)=>`<article class="material-ocr-card"><div class="material-ocr-title"><strong>이미지 ${d.images.findIndex(a=>a.image_id===i.image_id)+1}</strong>${materialStatus(i.status)}<small>${i.cached?'캐시 사용':'OCR 실행'} · ${i.lines.length}줄</small></div><div class="material-ocr-body"><img loading="lazy" src="${esc(i.preview_url)}" alt="OCR 원본 이미지"><div>${i.error?`<p class="danger-note">${esc(i.error)}</p>`:''}${i.lines.map(l=>`<div class="material-ocr-line"><span>${esc(l.text)}</span><small>신뢰도 ${Number(l.confidence).toFixed(2)}</small></div>`).join('')||'<p class="schema-note">인식된 문구 없음</p>'}</div></div>${details('좌표·신뢰도·원본 해시',i,'material-ocr-'+index)}</article>`).join('')}</div>`:blank(busy?'첫 이미지 처리 중':'OCR 실행 전','본문에 없는 규격·제작·배송 안내를 상세 이미지에서 추출합니다.'));
  }else if(d&&m.tab==='compare'){
    content=heading('본문과 이미지의 정보 대조','동일 값·한쪽에만 있는 값·서로 다른 값을 구분. 확인한 후보만 최종 상품 정보에 포함.')+
      (j?.fields.length?j.fields.map(f=>`<article class="material-fact"><div class="material-fact-heading"><h3>${esc(f.label)} <code>${esc(f.key)}</code></h3>${materialStatus(f.comparison_status)}</div><div class="material-source-values"><div><small>HTML 본문</small><p>${f.html_values.map(esc).join('<br>')||'추출 값 없음'}</p></div><div><small>이미지 OCR · 기준 신뢰도 이상</small><p>${f.ocr_values.map(esc).join('<br>')||'추출 값 없음'}</p></div></div>
        ${f.candidates.length?`<details class="details" ${f.review_required?'open':''}><summary>출처 확인 · 후보 선택 (${f.candidates.length}개)</summary><div class="material-candidates">${f.candidates.map(c=>{const src=j.sources.find(s=>s.source_id===c.evidence_ref);return `<label><input type="checkbox" data-material-candidate="${esc(f.key)}" value="${esc(c.candidate_id)}"><div><strong>${esc(c.value)}</strong><span>정규화: ${esc(c.normalized)}</span><small>${c.source_kind==='html_text'?'본문':'이미지 OCR'} · ${esc(c.evidence_ref)}${c.confidence===null?'':` · 신뢰도 ${Number(c.confidence).toFixed(2)}`}</small><blockquote>${esc(src?.text||'')}</blockquote></div></label>`;}).join('')}</div><div class="material-review-actions"><button type="button" class="button primary" data-material-confirm="${esc(f.key)}">선택한 정보 확인</button><button type="button" class="button secondary" data-material-exclude="${esc(f.key)}">이 항목 제외</button></div></details>`:'<p class="schema-note">규칙으로 추출한 후보가 없습니다. 추측하여 채우지 않습니다.</p>'}</article>`).join(''):blank('아직 대조 결과가 없습니다','이미지 OCR이 끝나면 본문과 같은 항목끼리 대조합니다.'));
  }else if(d&&m.tab==='canonical'){
    content=heading('표준 상품 정보','API에서 확인한 기본값과 검토한 상세 정보 · 추출 후보와 확인된 사실을 구분')+
      (j?.canonical?`<div class="material-summary"><div><small>최종 정보</small><strong>${j.canonical.facts.length}개 항목</strong></div><div><small>확인 대기</small><strong>${j.canonical.pending_review_fields.length}개 항목</strong></div><div><small>규격 버전</small><code>${esc(j.canonical.schema_version)}</code></div><div><small>자료 ID</small><code>${esc(j.canonical.artifact_id)}</code></div></div><p class="material-canonical-note">OCR·본문이 일치해도 자동으로 사실을 확정하지 않습니다. ‘정보 대조·확인’에서 확인한 값만 추가됩니다.</p><button type="button" class="button secondary" data-material-export>상품 정보 JSON 내려받기</button>${code('상품 정보 · LLM 입력에 연결할 데이터',j.canonical,'material-canonical',true)}${details('추출·OCR·검토 전체 작업 기록',j,'material-trace')}<p class="schema-note">${browser?'작업·상품 정보 버전: Cloudflare D1 · OCR 문구는 브라우저 제출값':'작업 기록: var/materials/jobs · 최종 자료 버전: var/materials/artifacts · OCR 캐시: var/materials/ocr'}</p>`:blank('아직 상품 정보가 생성되지 않았습니다','OCR·대조를 완료하고 필요한 후보를 확인하세요.'));
  }else content=blank('상품 자료 불러오는 중','본문·이미지·저장된 작업 기록을 읽습니다.');
  $('materials-content').innerHTML=`<div class="material-toolbar"><div><label for="material-product">아임우드 상품 · ${m.catalog.items.length}개</label><select id="material-product" ${busy?'disabled':''}>${m.catalog.items.map(p=>`<option value="${esc(p.product_ref)}" ${p.product_ref===m.ref?'selected':''}>${esc(p.product_ref)} · ${esc(p.name)}</option>`).join('')}</select></div><button type="button" class="button primary" data-material-start ${busy||!d||!m.selectedImages.size?'disabled':''}>${busy?'OCR 처리 중':browser&&j?.status==='running'?'OCR 이어서 실행':'선택한 이미지 OCR · 대조 실행'}</button></div>
    <p class="schema-note">자료: ${esc(m.catalog.source_file)} · 상품 API 내보내기 자료 · LLM 호출 없음</p>
    ${m.error?`<p class="danger-note">${esc(m.error)}</p>`:''}${j?.error?`<p class="danger-note">${esc(j.error)}</p>`:''}
    <nav class="material-tabs" aria-label="상품 정보 처리 단계">${tabs.map(([t,n,label])=>`<button type="button" data-material-tab="${t}" aria-pressed="${m.tab===t}"><span>${n}</span>${label}</button>`).join('')}</nav>${content}`;
}
function installMaterialEvents(){
  document.addEventListener('change',e=>{
    if(e.target.id==='material-product')selectMaterialProduct(e.target.value);
    if(e.target.dataset.materialImage){if(e.target.checked)materialState.selectedImages.add(e.target.dataset.materialImage);else materialState.selectedImages.delete(e.target.dataset.materialImage);document.querySelector('[data-material-start]').disabled=!materialState.selectedImages.size||(materialState.catalog?.ocr_execution==='browser'?materialState.browserActive:['queued','running'].includes(materialState.job?.status));}
  });
  document.addEventListener('click',async e=>{
    const tab=e.target.closest('[data-material-tab]');if(tab){materialState.tab=tab.dataset.materialTab;renderMaterials();}
    if(e.target.closest('[data-material-start]'))startMaterialOCR();
    if(e.target.closest('[data-material-reload]'))loadMaterials(true);
    const all=e.target.closest('[data-material-images]');if(all){materialState.selectedImages=new Set(all.dataset.materialImages==='all'?materialState.detail.images.map(i=>i.image_id):[]);renderMaterials();}
    const confirm=e.target.closest('[data-material-confirm]'),exclude=e.target.closest('[data-material-exclude]');
    if(confirm||exclude){
      const key=confirm?.dataset.materialConfirm||exclude.dataset.materialExclude;
      const ids=confirm?[...document.querySelectorAll(`[data-material-candidate="${CSS.escape(key)}"]:checked`)].map(el=>el.value):[];
      if(confirm&&!ids.length){toast('확인할 추출 후보를 선택하세요.');return;}
      try{materialState.job=await api('/materials/jobs/'+materialState.job.job_id+'/review',{field:key,decision:confirm?'confirm':'exclude',candidate_ids:ids});renderMaterials();toast('상품 정보 확인 기록을 저장했습니다.');}catch(err){materialState.error=err.message;renderMaterials();}
    }
    if(e.target.closest('[data-material-parse]')){
      try{const parsed=await api('/materials/parse-html',{html:$('material-html').value});$('material-parse-result').innerHTML=code('파싱 결과',parsed,'material-html-preview');}catch(err){toast(err.message);}
    }
    if(e.target.closest('[data-material-export]')){
      const data=materialState.job.canonical,url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=data.artifact_id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
  });
}
