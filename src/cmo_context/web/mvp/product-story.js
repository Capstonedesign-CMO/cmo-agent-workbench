window.CMOProductStory=(()=>{
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const thumbnail=url=>{try{const u=new URL(url);u.searchParams.set('type','w860');return u.href;}catch{return url;}};
 const number=v=>v==null?'미확보':Number(v).toLocaleString('ko-KR',{maximumFractionDigits:2});
 const visualRequests=new Map();
 function evidence(e){return e?`<details class="story-evidence"><summary>근거 원문</summary><blockquote>${esc(e.quote)}</blockquote><small>${esc(e.source_label)}</small></details>`:'';}
 function observations(story){
  const m=story.observations,peak=story.peak_week;
  return `${peak?`<div class="story-peak"><span>수집 기간 중 주문이 가장 많았던 완전한 주간</span><b>${esc(peak.start)} ~ ${esc(peak.end)}</b><strong>${number(peak.quantity)}<small>개 · 최초 주문</small></strong><p>이때 주문이 많았던 이유는 아직 확인되지 않았어요. 아래 가능한 설명을 참고해 다음 작업을 골라요.</p></div>`:''}${m?`<p>이전 ${number(m.previous)} → 최근 ${number(m.recent)} ${esc(m.unit)} · ${esc(m.label)}</p>`:''}${!m&&!peak?'<p>시기별 비교에 필요한 주문 기록이 부족합니다.</p>':''}`;
 }
 function visualView(story){
  const v=story.visual;
  if(!v||v.status==='running')return '<div class="story-visual-pending" role="status"><i aria-hidden="true"></i><div><b>사진의 차별점을 분석하고 있습니다.</b><p>판매 지표는 먼저 확인할 수 있습니다. 완료된 사진 분석은 아래에 추가됩니다.</p></div></div>';
  if(v.status!=='completed')return `<p class="story-muted">사진 분석 미완료 · 원문 기반 해석은 아래에서 확인할 수 있습니다. ${esc(v.error_code||'')}</p>`;
  const r=v.result,refs=ids=>(ids||[]).map(id=>v.sources.find(i=>i.id===id)).filter(Boolean);
  const labelText=text=>String(text||'').replace(/image_\d+/g,id=>{const i=v.sources.findIndex(s=>s.id===id);return i<0?'확인하지 않은 사진':v.sources[i].role==='representative'?'대표 사진':'상세 사진 '+i;});
  return `<section class="story-visual"><div class="analysis-subtitle"><h3>사진이 보여주는 차별점</h3><span class="analysis-tag">AI 이미지 분석 · ${esc(v.coverage.analyzed)}장</span></div><div class="story-selling">${r.selling_points.map(o=>{const obs=r.observations.filter(v=>o.observation_ids.includes(v.id)),pic=refs(obs[0]?.image_ids)[0];return `<article>${pic?`<img class="story-selling-photo" src="${esc(thumbnail(pic.url))}" alt="${esc(o.title)} 근거 사진" loading="lazy">`:''}<div><b>${esc(o.title)}</b><p>${esc(o.reason)}</p><details class="story-evidence"><summary>사진 관찰 근거</summary>${obs.map(v=>`<p><b>${esc(v.title)}</b><br>${esc(labelText(v.description))}</p>${v.text_quote?`<blockquote>${esc(v.text_quote)}</blockquote>`:''}`).join('')}</details></div></article>`;}).join('')}</div><div class="story-audiences"><div class="analysis-subtitle"><h3>구매 목적별 적합성</h3><span class="analysis-tag">AI 해석 · 검증 전</span></div>${r.audiences.map(a=>`<article><b>${esc(a.label)}</b><p>${esc(labelText(a.reason))}</p><small>판단 근거: ${a.observation_ids.map(id=>esc(r.observations.find(o=>o.id===id)?.title||id)).join(' · ')}</small></article>`).join('')}<p class="story-muted">사진·원문으로 추론한 구매 맥락입니다. 실제 구매자 구성이나 시장 수요를 뜻하지 않습니다.</p></div><details class="story-limits"><summary>분석 범위 · ${esc(v.coverage.available)}장 중 ${esc(v.coverage.analyzed)}장</summary><p>분석 ${esc(v.created_at.slice(0,10))} · ${esc(v.model)}</p><ul>${r.uncertainties.map(t=>`<li>${esc(t)}</li>`).join('')}</ul><div class="story-photo-strip">${v.sources.map(i=>`<a href="${esc(i.url)}" target="_blank" rel="noopener noreferrer"><img src="${esc(thumbnail(i.url))}" alt="분석 원본 ${esc(i.id)}" loading="lazy"></a>`).join('')}</div></details></section>`;
 }
 function render(story,key='product'){
  if(!story)return '';
  return `<section class="product-story" data-product-story="${esc(key)}"><div class="analysis-section-heading"><span class="eyebrow">02 · 구매 이유와 차별점</span><h2>이 상품을 선택할 이유</h2><p>고객의 비교 기준에 맞춰, 먼저 보여줄 특징을 찾아봐요.</p></div><div class="story-features">${story.features.length?story.features.map(f=>`<article><div><span>상품 설명에서 확인</span><h3>${esc(f.label)}</h3><b class="story-fact-term">${esc(f.evidence.term)}</b></div><div><p>${esc(f.meaning)}</p>${evidence(f.evidence)}</div></article>`).join(''):'<p class="story-muted">비교할 상품 특징을 확보하지 못했습니다.</p>'}</div><div data-story-visual>${visualView(story)}</div><details class="story-observed"><summary>잘 팔렸던 시기와 가능한 설명</summary>${observations(story)}${story.hypotheses.map(h=>`<article class="story-hypothesis"><span>가능한 이유 · 아직 확인 전</span><p>${esc(h.explanation)}</p><details><summary>다른 설명과 근거</summary>${h.observations.map(o=>`<p>${esc(o.label)} · ${Object.entries(o.values).filter(([k])=>['start','end','date','quantity','positive_days'].includes(k)).map(([,v])=>esc(v)).join(' / ')}</p>`).join('')}<ul>${h.alternatives.map(a=>`<li>${esc(a)}</li>`).join('')}</ul></details></article>`).join('')}</details></section>`;
 }
 function bind(story,key='product'){
  const root=document.querySelector('[data-product-story]');if(!root||!story)return;
  if(!story.visual||story.visual.status==='running'){
   const endpoint='/mvp/products/'+encodeURIComponent(key)+'/visual';
   if(!visualRequests.has(key))visualRequests.set(key,liveApi(endpoint,{}).finally(()=>visualRequests.delete(key)));
   const active=()=>document.querySelector('[data-product-story]')===root;
   const show=v=>{story.visual=v;if(!active())return;root.querySelector('[data-story-visual]').innerHTML=visualView(story);if(v?.status==='running')setTimeout(()=>{if(active())liveApi(endpoint).then(show).catch(fail);},5000);};
   const fail=e=>{if(active())root.querySelector('[data-story-visual]').innerHTML=`<p class="story-muted">사진 분석을 불러오지 못했습니다. ${esc(e.message)}</p>`;};
   visualRequests.get(key).then(show).catch(fail);
  }
 }
 return {render,bind,visualView};
})();
