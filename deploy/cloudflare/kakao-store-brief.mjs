const fmt=v=>Number(v).toLocaleString('ko-KR');
export function storeBrief(overview){
 const s=overview.store_summary||{},orders=s.orders_28d,lines=[];
 if(orders&&Number.isFinite(orders.previous)&&Number.isFinite(orders.recent)){
  const diff=orders.recent-orders.previous;
  lines.push(`최근 28일 주문 수량은 이전 28일 ${fmt(orders.previous)}개에서 ${fmt(orders.recent)}개로 ${diff===0?'같아요':`${fmt(Math.abs(diff))}개 ${diff>0?'늘었어요':'줄었어요'}`}.`);
  if(orders.covered_products<overview.compared_products)lines.push(`두 기간을 모두 확인한 ${orders.covered_products}/${overview.compared_products}개 상품 기준이에요.`);
 }else lines.push('가게 전체 주문을 비교할 자료를 확인하고 있어요.');
 const decline=s.order_change?.biggest_declines?.[0];
 if(decline?.loss>0)lines.push(`주문 감소 폭이 가장 큰 상품은 ${decline.name.slice(0,34)}…예요 (${fmt(decline.previous)} → ${fmt(decline.recent)}개, ${fmt(decline.loss)}개 감소).`);
 else if(s.biggest_gain?.gain>0)lines.push(`주문이 가장 많이 늘어난 상품은 ${s.biggest_gain.name.slice(0,34)}…예요 (${fmt(s.biggest_gain.previous)} → ${fmt(s.biggest_gain.recent)}개).`);
 const ad=overview.top3.filter(p=>p.ad_period?.recent?.cost>0&&p.ad_period.recent.purchase_conversions===0);
 if(ad.length)lines.push('전체 주문 변화와 함께, 광고비가 쓰였지만 광고 구매가 없는 상품의 집행 내역도 살펴볼 필요가 있어요.');
 lines.push(`자료 기준 ${overview.snapshot.end}`);
 return lines.join('\n\n');
}
export function briefTaskCandidates(overview,events=[]){
 const offers=events.filter(e=>e.type==='offered');
 const closed=new Set(events.filter(e=>['applied','rejected'].includes(e.type)).map(e=>e.offer_id));
 const checked=new Set(events.filter(e=>e.type==='checked').map(e=>e.offer_id));
 const available=(p,a)=>!events.some(e=>e.type==='applied'&&e.product_id===p.product_id&&e.action_id===a.id)&&
  !offers.some(e=>e.product_id===p.product_id&&e.action_id===a.id&&e.snapshot_id===overview.snapshot.id&&(closed.has(e.id)||!e.can_apply&&!e.can_record&&checked.has(e.id)));
 return overview.top3.flatMap(p=>(p.actions||[]).filter(a=>a.readiness?.status!=='blocked'&&available(p,a)).map(action=>({product_id:p.product_id,product_name:p.name,action_id:action.id,action_name:action.name,reason:action.daily_plan?.why||p.primary.reason,action,selector:p.selector,image_url:p.image_url,
  source:{snapshot:overview.snapshot,periods:overview.periods,metrics:p.metrics||null,ad_period:p.ad_period||null,mean_reference:p.baseline||null,forecast_reference:p.forecast||null}})));
}
export function briefTasks(overview,events=[]){
 const seen=new Set();
 return briefTaskCandidates(overview,events).filter(task=>!seen.has(task.product_id)&&seen.add(task.product_id)).slice(0,3);
}
