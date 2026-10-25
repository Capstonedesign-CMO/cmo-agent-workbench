window.CMODashboard=(()=>{
 let data=null,tracking=null,error='',pending=null,metric='amount',range=180,driver='down';
 const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const n=(v,digits=0)=>v==null?'미확보':Number(v).toLocaleString('ko-KR',{maximumFractionDigits:digits});
 const signed=(v,digits=0)=>v==null?'미확보':(v>0?'+':'')+n(v,digits);
 const period=p=>p?`${e(p.start)} ~ ${e(p.end)}`:'기간 미확보';
 const name=v=>e(v);
 const empty=text=>`<p class="dash-empty">${e(text)}</p>`;
 const heading=(k,title,note)=>`<div class="dash-heading"><div><span class="dash-kicker">${e(k)}</span><h2>${e(title)}</h2><p>${e(note)}</p></div></div>`;
 const open=p=>`<button class="dash-product" data-analyze="${e(p.product_ref||'N'+p.product_id)}">${name(p.name)}<span aria-hidden="true">↗</span></button>`;
 async function load(force=false){
  if(pending)return pending;if(data&&!force&&(typeof liveCatalog==='undefined'||data.snapshot_id===liveCatalog?.snapshot_id))return;
  error='';pending=Promise.allSettled([liveApi('/mvp/dashboard'),liveApi('/tracking')]).then(([a,b])=>{if(a.status==='fulfilled')data=a.value;else error=a.reason.message;tracking=b.status==='fulfilled'?b.value:null;}).finally(()=>{pending=null;if(state.screen==='dashboard')render();});
  return pending;
 }
 function series(){
  const rows=(data?.daily||[]).slice(-range),weeks=[];
  for(let i=0;i<rows.length;i+=7){const group=rows.slice(i,i+7),known=group.every(r=>r[metric]!=null);weeks.push({start:group[0].date,end:group.at(-1).date,days:group.length,value:known?group.reduce((a,b)=>a+b[metric],0):null});}
  return weeks;
 }
 function trend(){
  const weeks=series(),max=Math.max(1,...weeks.map(w=>w.value??0)),unit=metric==='amount'?'원':'개';
  return `<article class="dash-panel dash-trend">${heading('01 · 판매 흐름','언제 주문이 늘었나요?','수집 기간을 7일 단위로 묶었습니다. 원인 분석의 출발점으로 봅니다.')}<div class="dash-controls"><div class="dash-tabs" role="group" aria-label="판매 추이 지표"><button data-dash-metric="amount" aria-pressed="${metric==='amount'}">결제금액</button><button data-dash-metric="quantity" aria-pressed="${metric==='quantity'}">주문 수량</button></div><label>자료 범위 <select id="dash-range"><option value="180" ${range===180?'selected':''}>전체 수집 기간</option><option value="56" ${range===56?'selected':''}>최근 56일</option></select></label></div><div class="dash-chart" aria-label="7일 단위 ${metric==='amount'?'최초 상품주문 결제금액':'최초 주문 수량'}">${weeks.map(w=>`<button class="dash-bar ${w.value==null?'missing':''}" style="--height:${w.value==null?0:w.value===0?0:Math.max(2,w.value/max*100)}%" data-dash-week="${e(w.start)}" aria-label="${e(w.start)} ~ ${e(w.end)}, ${w.days}일, ${n(w.value)} ${unit}" title="${e(w.start)} ~ ${e(w.end)} (${w.days}일): ${n(w.value)} ${unit}"><span></span></button>`).join('')}</div><div class="dash-axis"><span>${e(weeks[0]?.start)}</span><span>${e(weeks.at(-1)?.end)}</span></div><p id="dash-week-detail" class="dash-note" aria-live="polite">막대를 누르면 해당 기간의 수치를 볼 수 있어요. 마지막 구간은 7일 미만일 수 있습니다.</p>${weeks.some(w=>w.value===null)?'<p class="dash-note">점선 구간은 일부 상품·날짜의 자료가 빠져 합산하지 않았어요.</p>':''}</article>`;
 }
 function drivers(){
  const rows=data.products.filter(p=>p.difference!==null&&(driver==='down'?p.difference<0:p.difference>0)).sort((a,b)=>driver==='down'?a.difference-b.difference:b.difference-a.difference).slice(0,5),max=Math.max(1,...rows.map(p=>Math.abs(p.difference)));
  return `<article class="dash-panel">${heading('02 · 변화 기여','어떤 상품이 변화를 이끌었나요?','상품별 결제금액 차이로 비교합니다. 작은 주문 수의 변화율보다 실제 차이를 봅니다.')}<div class="dash-tabs" role="group" aria-label="변화 기여 방향"><button data-dash-driver="down" aria-pressed="${driver==='down'}">줄어든 상품</button><button data-dash-driver="up" aria-pressed="${driver==='up'}">늘어난 상품</button></div>${rows.length?`<ol class="dash-ranked">${rows.map(p=>`<li>${open(p)}<div class="dash-row"><span>${n(p.previous)} → ${n(p.recent)}원</span><strong class="${driver==='down'?'dash-down':'dash-up'}">${signed(p.difference)}원</strong></div><div class="dash-track"><i class="${driver}" style="width:${Math.abs(p.difference)/max*100}%"></i></div></li>`).join('')}</ol>`:empty('비교 가능한 상품에서 이 방향의 변화가 관측되지 않았어요.')}<p class="dash-takeaway">${driver==='down'?'금액이 크게 줄어든 상품부터 가격·행사·주문 구성을 대조하세요.':'증가한 상품의 상품 구성·시즌·대량 주문 여부를 확인해 유지할 조건을 찾으세요.'}</p></article>`;
 }
 function concentration(){
  const rows=data.products.filter(p=>p.recent>0).sort((a,b)=>b.recent-a.recent).slice(0,5),s=data.sales;
  return `<article class="dash-panel">${heading('03 · 상품 구성','몇 개 상품에 판매가 집중됐나요?','최근 비교 기간의 결제금액 비중입니다. 전체 수집 목록이 분모입니다.')}<div class="dash-concentration"><strong>${s.top3_share_percent==null?'미확보':n(s.top3_share_percent,1)+'%'}</strong><span>상위 3개 상품의 결제금액 비중</span></div>${rows.length?`<ol class="dash-ranked">${rows.map(p=>`<li>${open(p)}<div class="dash-row"><span>${n(p.recent)}원</span><strong>${p.share_percent==null?'비중 미확보':n(p.share_percent,1)+'%'}</strong></div><div class="dash-track"><i style="width:${p.share_percent??0}%"></i></div></li>`).join('')}</ol>`:empty('이 기간에 확인된 결제금액이 있는 상품이 없어요.')}<p class="dash-takeaway">판매 비중이 높은 상품은 공급·안내 상태를 우선 점검하고, 다른 상품의 역할은 별도로 정하세요.</p></article>`;
 }
 function customers(){
  const c=data.customers,a=c?.associations,pairs=a?.pairs||[];
  return `<article class="dash-panel">${heading('04 · 구매 구성','다시 구매하고, 함께 산 상품은?','고객 연결이 가능한 주문에서 계산한 관측입니다.')}<p class="dash-note">${period(c?.period)} · ${c?.status==='complete'?'전체 기간 연결 확인':c?.status==='partial'?'일부 연결·날짜 누락':'구매자 연결 미확보'}</p>${c?.customer_count!=null?`<div class="dash-customer-stats"><div><b>${n(c.customer_count)}명</b><span>기간 내 연결 구매자</span></div><div><b>${n(c.repeat_customer_count)}명 <small>${c.repeat_percent==null?'비율 없음':n(c.repeat_percent,1)+'%'}</small></b><span>기간 내 두 번 이상 구매</span></div></div>`:empty('구매자 연결 자료를 기다리고 있어요.')}<h3>같은 주문에서 함께 산 조합</h3>${pairs.length?`<ol class="dash-pairs">${pairs.slice(0,3).map(p=>`<li><div>${open(p.anchor_product)}<span class="dash-pair-plus">＋</span>${open(p.companion_product)}</div><p><b>${n(p.metrics.pair_orders.recent)}건 / ${n(p.metrics.anchor_orders.recent)}건 · ${n(p.metrics.observed_conditional_percent.recent,1)}%</b><span>${p.assessment==='experiment_candidate'?'함께 소개할 실험 후보':'표본이 적어 탐색만 가능'}</span></p></li>`).join('')}</ol>`:empty('유효 주문에서 동시 구매 조합이 관측되지 않았어요.')}<p class="dash-note">기준 상품 포함 주문 중 함께 산 비율이에요. 무료·취소·반품·누락 주문은 제외하며, 미래 구매 확률을 뜻하지 않아요. 기간 내 반복 구매도 평생 단골 비율과는 다릅니다.</p></article>`;
 }
 function advertising(){
  const linked=data.ads.filter(p=>p.linked),known=linked.filter(p=>p.metrics.cost!==null),available=known.slice(0,5);
  return `<article class="dash-panel">${heading('05 · 유료 광고','광고비는 어디에 쓰이고 있나요?','네이버 검색광고 · 상품별 연결이 확인된 실적')}<p class="dash-note">${period(data.periods.recent)} · 광고 연결 ${linked.length}/${data.product_count}개 · 비용 확보 ${known.length}개</p>${available.length?`<div class="dash-ad-list">${available.map(p=>`<div>${open(p)}<p class="dash-note">${e(p.source?.platform||'네이버 검색광고')} · ${e(p.source?.types?.map(t=>t.label).join(', ')||'유형 미확인')}${p.shared_ad?' · 다른 상품과 소재 공유':''}</p><dl><div><dt>광고비</dt><dd>${n(p.metrics.cost)}원</dd></div><div><dt>광고 클릭</dt><dd>${n(p.metrics.clicks)}회</dd></div><div><dt>구매 전환</dt><dd>${n(p.metrics.purchase_conversions)}건</dd></div></dl></div>`).join('')}</div>`:empty('이 비교 기간의 비용 실적이 확인된 상품이 없어요. 연결이 있어도 통계 수집·기간이 부족하면 금액은 미확보로 남깁니다.')}<p class="dash-takeaway">광고 클릭이 있는데 구매 전환이 없다면 검색 의도와 상품 안내를 먼저 대조하세요. 마진 확인 없이 예산을 늘리진 마세요.</p><p class="dash-note">현재 광고 지면·전체 방문수는 확인할 수 없어요. 공유 광고의 중복 합산을 피하기 위해 상품 비용을 전체 광고비로 더하지 않습니다.</p></article>`;
 }
 function contents(){
  const rows=(tracking?.channels||[]).filter(r=>r.posts>0),labels={blog:'네이버 블로그',naver_blog:'네이버 블로그',karrot:'당근',daangn:'당근',threads:'Threads',x:'X',instagram:'인스타그램'};
  return `<article class="dash-panel">${heading('06 · 콘텐츠 반응','게시한 링크에 반응이 있었나요?','유료 광고 클릭과 별도로 모은 콘텐츠 추적 링크 클릭입니다.')}<p class="dash-note">등록된 최신 ${tracking?.limit||100}개 이내 링크 · 게시 후 누적 · ${tracking?.as_of?e(tracking.as_of.slice(0,10))+' 기준':'자료 미확보'}</p>${rows.length?`<ul class="dash-channel-list">${rows.map(r=>`<li><b>${e(labels[r.channel]||r.channel)}</b><span>${n(r.posts)}개 게시</span><strong>${n(r.clicks)}회 클릭</strong></li>`).join('')}</ul>`:empty(tracking?'추적 링크가 연결된 게시 기록이 쌓이면 이곳에서 확인할 수 있어요.':'클릭 자료를 불러오지 못했어요. 게시 기록이 없는 것으로 확정하지 않습니다.')}<p class="dash-note">봇·미리보기와 같은 링크의 30분 내 반복 요청은 제외합니다. 실제 방문자나 구매 전환이 아니며, 게시 수·기간이 다른 채널을 클릭 합계로 순위 매기지 않습니다.</p><div class="dash-actions"><button class="btn secondary small" data-nav="lab">같은 조건의 채널 비교 보기</button><button class="btn secondary small" data-nav="content">콘텐츠 제작</button></div></article>`;
 }
 function renderView(){
  if(error)return `<section class="container workflow"><h1>가게 분석을 불러오지 못했어요.</h1><p>${e(error)}</p><button class="btn" id="dash-reload">다시 불러오기</button></section>`;
  if(!data)return storeLoading();
  if(data.status!=='ready')return `<section class="container workflow"><h1>가게 대시보드</h1>${empty(data.message||'수집 자료를 기다리고 있어요.')}</section>`;
  const s=data.sales;
  return `<section class="hero"><div class="container"><div class="intro"><div class="eyebrow">STORE INSIGHTS</div><h1>가게의 변화를 한눈에</h1><p>어떤 상품이 변했는지, 어떤 구매 패턴이 있는지부터 읽습니다.</p><div class="hero-meta"><span class="badge">API 자료 · ${data.product_count}개 상품</span><span>최근 비교 ${period(data.periods.recent)}</span></div></div></div></section><div class="container dash-main"><div class="dash-summary"><article><span>최근 최초 상품주문 결제금액</span><strong>${n(s.recent)}<small>원</small></strong><p>${s.difference===null?'비교 자료 미확보':signed(s.difference)+'원 · '+(s.change_percent==null?'이전 금액 0 · 비율 없음':signed(s.change_percent,1)+'%')}</p></article><article><span>최근 최초 주문 수량</span><strong>${n(s.quantity)}<small>개</small></strong><p>이전 ${n(s.previous_quantity)}개</p></article><article><span>주문이 발생한 상품</span><strong>${n(s.active_products)}<small> / ${data.product_count}개</small></strong><p>주문 0이 확인된 상품 ${n(s.zero_products)}개</p></article><article><span>상위 3개 상품 집중도</span><strong>${n(s.top3_share_percent,1)}<small>${s.top3_share_percent==null?'':'%'}</small></strong><p>최근 결제금액에서 차지하는 비중</p></article></div><p class="dash-scope">${e(data.scope_note)} · 결제금액 확보 ${s.amount_coverage}/${data.product_count}개 · 이전 ${period(data.periods.previous)}</p><div class="dash-grid">${trend()}${drivers()}${concentration()}${customers()}${advertising()}${contents()}</div><div class="dash-bottom"><p>수집 ${e(data.updated_at)}<br>판매 분석은 비교 기간, 구매 구성은 전체 수집 기간, 콘텐츠는 게시 후 누적 기준이에요.</p><button class="btn secondary" data-nav="overview">이번 주 할 일로 돌아가기</button></div></div>`;
 }
 function bind(){
  document.querySelectorAll('[data-dash-metric]').forEach(b=>b.onclick=()=>{metric=b.dataset.dashMetric;render();});
  document.querySelectorAll('[data-dash-driver]').forEach(b=>b.onclick=()=>{driver=b.dataset.dashDriver;render();});
  document.querySelector('#dash-range')?.addEventListener('change',e=>{range=Number(e.target.value);render();});
  document.querySelector('#dash-reload')?.addEventListener('click',()=>{load(true);render();});
  document.querySelectorAll('[data-dash-week]').forEach(b=>b.onclick=()=>{document.querySelector('#dash-week-detail').textContent=b.getAttribute('aria-label');});
 }
 return {load,render:renderView,bind};
})();
