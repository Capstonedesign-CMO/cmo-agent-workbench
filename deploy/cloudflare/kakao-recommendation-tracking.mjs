// Recommendation history and observed metrics are distinct from actual execution.
import {koreaDay,pilotDayOffset,ownerMeasurement} from './chat-pilot.mjs';
import {adStats,adLinksCover,windowTotal} from './mvp-v2.mjs';
import {sellerProductLabel,adBudgetTaskTitle} from './kakao-execution-plan.mjs';
export function dailyRecommendationKey(row){
 const time=new Date(row.created_at);
 if(!Number.isFinite(time.getTime()))throw Error('INVALID_RECOMMENDATION_DATE');
 return JSON.stringify([row.store_id,String(row.product_id),row.action_id,koreaDay(time)]);
}
export function dailyRecommendationGroups(events){
 const offers=events.filter(e=>e.type==='offered'&&e.pilot==='imwood-owner-v1').sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||String(a.id).localeCompare(String(b.id)));
 const grouped=new Map();
 for(const offer of offers){
  const key=dailyRecommendationKey(offer),g=grouped.get(key);
  if(g){g.latest=offer;g.offer_ids.push(offer.id);g.deliveries++;}
  else grouped.set(key,{key,date:koreaDay(new Date(offer.created_at)),first:offer,latest:offer,offer_ids:[offer.id],deliveries:1});
 }
 return [...grouped.values()].map(g=>{
  const records=events.filter(e=>g.offer_ids.includes(e.offer_id)).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at));
  const latest_record=[...records].reverse().find(e=>e.type==='applied')||records.at(-1)||null;
  return {...g,records,latest_record};
 }).sort((a,b)=>Date.parse(b.latest.created_at)-Date.parse(a.latest.created_at));
}
export function recommendationObservation(group,overview){
 const day=group.date,end=overview.snapshot?.end;
 const base={version:'recommendation-observation.1',recommendation_date:day,baseline_snapshot:group.first.source?.snapshot?.id||null,observed_snapshot:overview.snapshot?.id||null,source_end:end,
  actual_application:'not_determined',attribution:'not_established',metrics:[],days:0};
 const days=Math.min(7,Math.floor((Date.parse(end+'T00:00:00Z')-Date.parse(day+'T00:00:00Z'))/86400000));
 if(!Number.isFinite(days)||days<1)return {...base,status:'waiting',label:'새 자료 대기',message:'추천일 다음 날부터 새 자료가 쌓이면 크모가 자동으로 비교해요. 별도 입력은 필요 없어요.'};
 const before={start:pilotDayOffset(day,-days),end:pilotDayOffset(day,-1)},after={start:pilotDayOffset(day,1),end:pilotDayOffset(day,days)};
 const history=overview.pilot_observations?.[group.latest.product_id],measure=group.latest.action?.measurement||ownerMeasurement(group.latest.action_id);
 const metrics=[],add=(key,label,a,b,unit)=>{if([a,b].every(Number.isFinite))metrics.push({key,label,before:a,after:b,unit,difference:b-a});};
 let primaryAvailable=false;
 if(measure.ad){
  if(adLinksCover(history?.advertising,group.latest.product_id,before.start,after.end)){
   const a=adStats(history.advertising,group.latest.product_id,before.end,days),b=adStats(history.advertising,group.latest.product_id,after.end,days);
   if(a&&b){
    add('ad_cost','광고비',a.cost,b.cost,'원');add('clicks','광고 클릭',a.clicks,b.clicks,'회');add('ad_purchases','광고 구매',a.purchase_conversions,b.purchase_conversions,'건');
    if(measure.ctr)add('ctr','광고 클릭률',a.ctr==null?null:a.ctr*100,b.ctr==null?null:b.ctr*100,'%');
    if(measure.cpc)add('cpc','클릭당 광고비',a.cpc,b.cpc,'원');
    if(measure.roas)add('roas','광고비 대비 전환매출',a.roas==null?null:a.roas*100,b.roas==null?null:b.roas*100,'%');
    primaryAvailable=!measure.ctr||a.ctr!=null&&b.ctr!=null;
   }
  }
 }else{
  const a=windowTotal(history?.orders,before.end,days,r=>r?.initial_quantity),b=windowTotal(history?.orders,after.end,days,r=>r?.initial_quantity);
  add('orders','상품 주문',a,b,'개');primaryAvailable=metrics.length>0;
 }
 const common={...base,days,before,after,metrics,metric_scope:measure.ad?'product_advertising':'product_orders'};
 if(!primaryAvailable)return {...common,status:'checking',label:'자료 확인 중',message:'새 자료는 있지만 비교할 날짜나 상품·광고 연결이 부족해요. 자료가 확인되면 자동으로 비교해요.'};
 const changed=metrics.some(m=>Math.abs(m.difference)>1e-9);
 return {...common,status:changed?'changed':'observing',label:changed?'지표 변화 관측':'지표 확인 중',
  message:changed?'같은 길이의 기간에서 관측한 수치 변화예요. 설정 적용이나 이 작업의 효과를 확정한 표시는 아니에요.':days===7?'추천일 전후 7일의 수치는 같아요. 별도 입력은 필요 없어요.':'현재 비교 구간의 수치는 같아요. 추천일 이후 7일까지 자료를 모아 비교해요. 별도 입력은 필요 없어요.'};
}
export function recommendationDisplay(group){
 const e=group.latest,product_label=sellerProductLabel(e.product_name||e.action?.execution?.product_name||'상품');
 const title=e.action_id==='AD02'?adBudgetTaskTitle(e.product_name||'상품'):e.action?.execution?.title||(e.action_id==='OB02'?'판매·광고 상태 점검':e.action?.name||'추천 작업');
 return {product_label,title,date:group.date};
}
