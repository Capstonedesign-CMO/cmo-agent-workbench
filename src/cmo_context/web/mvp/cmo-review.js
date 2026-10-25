window.CMOReview=(()=>{
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const number=v=>Number(v).toLocaleString('ko-KR',{maximumFractionDigits:2});
 const metrics=items=>`<dl class="cmo-metrics">${items.map(m=>`<div><dt>${esc(m.label)}</dt><dd>${number(m.recent)}<small>${esc(m.unit)}</small></dd><small>${m.previous!=null?'이전 '+number(m.previous)+(m.change_percent!=null?' · 변화 '+number(m.change_percent)+'%':''):'이전 값 미확보 · 비교 불가'}</small></div>`).join('')}</dl>`;
 function adSource(source){
  const types=[...new Set((source?.types||[]).map(t=>t.label))];
  return `<div class="ad-source"><span class="ad-source-kind">유료 광고 · API 집계</span><dl><div><dt>플랫폼</dt><dd>${esc(source?.platform||'플랫폼 미확인')}</dd></div><div><dt>광고 유형</dt><dd>${esc(types.join(' · ')||'광고 유형 미확인')}</dd></div></dl><p>${esc(source?.placement_note||'실제 노출 지면은 미확보예요.')}</p></div>`;
 }
 function diagnosis(review){
  const orders=review.areas.find(a=>a.id==='product')?.metrics||[],q=orders.find(m=>m.context_ref==='/analysis/orders/initial_quantity');
  const available=q&&q.recent!=null&&Number.isFinite(Number(q.recent));
  const comparable=available&&q.previous!=null&&Number.isFinite(Number(q.previous))&&q.status==='complete';
  const falling=comparable&&Number(q.recent)<Number(q.previous),rising=comparable&&Number(q.recent)>Number(q.previous);
  const ads=review.areas.find(a=>a.id==='advertising'),adValue=ref=>ads?.metrics.find(m=>m.context_ref.endsWith('/'+ref));
  const clicks=adValue('clicks'),purchases=adValue('purchase_conversions');
  return {headline:!available?'주문 자료를 더 모으고 있어요.':!comparable?'최근 판매는 확인했어요. 이전과 비교할 기록은 아직 부족해요.':falling?'판매가 줄었어요. 아래 작업부터 작게 시도해 보세요.':rising?'판매가 늘었어요. 잘 팔리는 흐름을 이어갈 방법을 찾아봐요.':'판매 수량은 같아요. 상품의 쓰임이 잘 드러나는지 살펴봐요.',
   facts:available?`${q.label}: ${q.previous==null?'이전 미확보':number(q.previous)+' '+q.unit} → ${number(q.recent)} ${q.unit}${comparable&&q.change_percent!=null?' · '+number(q.change_percent)+'% ('+number(Number(q.recent)-Number(q.previous))+' '+q.unit+')':''}`:'자료가 없다는 뜻이지, 판매가 없었다는 뜻은 아니에요.',
   interpretation:clicks&&purchases&&clicks.recent!=null&&purchases.recent!=null&&Number(clicks.recent)>0&&Number(purchases.recent)===0?'광고를 누른 기록은 있지만, 광고를 통한 구매는 0건이에요. 어떤 점이 구매를 망설이게 했을지 아래에서 살펴봐요.':falling?'보러 오는 사람이 줄었는지, 보고도 덜 샀는지는 아직 알기 어려워요. 그렇다고 기다리기만 할 필요는 없어요. 상품 정보에서 확인한 부분부터 작게 바꿔볼 수 있어요.':rising?'반복해서 팔리는지, 한 번의 큰 주문 때문인지 더 지켜봐요. 바로 광고비를 늘리기보다 상품의 강점을 먼저 살려봐요.':'판매 숫자만으로 고객의 마음을 알 수는 없어요. 상품 설명과 광고 기록에서 시도할 만한 부분을 먼저 찾아봐요.',
   allocation:ads?.metrics.length?'이 상품에서 확보한 광고 지표를 아래에서 함께 볼 수 있어요. 예산을 늘리기 전에는 남는 이익과 더 받을 수 있는 주문량도 확인해야 해요.':'이 상품의 광고 실적은 아직 연결되지 않았어요. 광고비를 바꾸는 일보다 지금 확인할 수 있는 상품 설명부터 살펴봐요.',
   q,comparable};
 }
 function nextSteps(plan){
  if(!plan)return '';
  return `<div class="analysis-next-steps"><article><h4>확인해볼 이유</h4><small>아직 확인되지 않은 설명이에요.</small><ul>${plan.reasons.map(r=>`<li>${esc(r.text)}</li>`).join('')}</ul></article><article><h4>지금 해볼 작업</h4><b>${esc(plan.task.title)}</b><p>${esc(plan.task.detail)}</p>${plan.task.current_text?`<details><summary>현재 제목 보기</summary><blockquote>${esc(plan.task.current_text)}</blockquote></details>`:''}<a class="analysis-next-link" href="#analysis-form">${plan.task.kind==='draft'?'구체적인 수정안 만들기':'구체적인 실행안 보기'} ↓</a></article><article><h4>다음에 확인할 것</h4>${plan.follow_up.metrics.length?`<ul>${plan.follow_up.metrics.map(m=>`<li>${esc(m.label)} <span>현재 ${number(m.recent)}${esc(m.unit)}</span></li>`).join('')}</ul><p>${esc(plan.follow_up.timing)}</p>`:''}<small>${esc(plan.follow_up.note)}</small></article></div>`;
 }
 function area(a){return `<article class="cmo-area"><div class="cmo-area-heading"><h3>${esc(a.title)}</h3><span class="cmo-data-status">${a.status==='available'?'자료 확보':'판단 제한'}</span></div>${a.id==='advertising'?adSource(a.source):''}${a.metrics.length?metrics(a.metrics):''}${a.findings.length?`<ul class="cmo-findings">${a.findings.map(f=>`<li>${esc(f.text)}</li>`).join('')}</ul>`:''}<details class="cmo-limits"><summary>판단의 한계</summary><ul>${a.missing.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></details></article>`;}
 function render(review,key=review?.product_story?.product_id||review?.snapshot_id){
  if(!review)return '<p class="note">분석 자료를 불러오지 못했습니다.</p>';
  const d=diagnosis(review),recent=review.periods?.recent,previous=review.periods?.previous;
  const orders=review.areas.find(a=>a.id==='product')?.metrics||[],ads=review.areas.find(a=>a.id==='advertising')?.metrics||[];
  const feature=review.product_story?.features.find(f=>f.id==='occasion')||review.product_story?.features.find(f=>f.id==='place'),unique=review.product_story?.features.find(f=>f.id==='craft')||review.product_story?.features.find(f=>f.id==='material');
  const positioning=feature?`상품 설명에 ‘${feature.evidence.term}’${unique?'와 ‘'+unique.evidence.term+'’':''}가 나와요. 이 용도와 특징을 찾는 사람에게 먼저 보여줄 수 있어요. 실제 구매자가 이런 이유로 샀는지는 아직 확인하지 않았어요.`:'상품 설명에서 쓰임을 찾기 어려워요. 고객을 임의로 정하기보다 원문에 있는 특징부터 살펴봐요.';
  const headlineMetrics=[...orders,...ads.filter(m=>/\/(cost|clicks|purchase_conversions)$/.test(m.context_ref))].slice(0,5);
  const story=review.product_story&&typeof CMOProductStory!=='undefined'?CMOProductStory.render(review.product_story,key):'';
  return `<section class="cmo-review analysis-overview"><div class="cmo-review-header"><span class="eyebrow">01 · 판매와 마케팅 현황</span><h2>상품 분석</h2><p>얼마나 팔렸는지 보고, 지금 해볼 일을 찾아봐요.</p>${recent?`<small>최근 ${esc(recent.start)} ~ ${esc(recent.end)}${previous?' · 이전 '+esc(previous.start)+' ~ '+esc(previous.end):''}</small>`:''}</div>${headlineMetrics.length?metrics(headlineMetrics):'<p class="story-muted">핵심 지표 미확보</p>'}<div class="analysis-conclusion"><span class="analysis-tag">판매 기록 요약</span><h3>${esc(d.headline)}</h3><p class="analysis-fact">${esc(d.facts)}</p><p>${esc(d.interpretation)}</p>${nextSteps(review.response_plan)}</div><details class="analysis-data"><summary>지표와 수집 상태 자세히 보기</summary><div class="cmo-review-grid">${review.areas.filter(a=>a.id!=='channels').map(area).join('')}</div></details></section>${story}<section class="analysis-decision"><div class="analysis-section-heading"><span class="eyebrow">03 · 다음 작업을 고른 이유</span><h2>누구에게 어떤 점을 보여줄까요?</h2></div><div class="analysis-judgments"><article><b>고객에게 먼저 보여줄 점</b><p>${esc(positioning)}</p></article><article><b>광고비를 바꾸기 전에</b><p>${esc(d.allocation)}</p><p>홍보글의 링크 클릭은 광고 구매나 전체 방문 수와 따로 봐요.</p></article></div><p class="analysis-footer">아래에서 바꿀 위치와 수정 문구를 만들 수 있어요. 홍보글은 콘텐츠 제작 메뉴에서 만들어요.</p></section>`;
 }
 return {render,adSource,diagnosis,nextSteps};
})();
