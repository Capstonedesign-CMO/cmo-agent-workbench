import {ACTION_CATALOG as CATALOG} from './generated/action-catalog-v05.mjs';
import {reviewSeo} from './seo-review.mjs';
import {decisionContext,qualifyAction} from './mvp-v2-context.mjs';
import {validatedForecast,FORECAST_METHOD} from './mvp-v2-forecast.mjs';
import {contentPricing} from './content-pricing.mjs';
import {withFeedbackMemory} from './action-feedback.mjs';
const DAY=86400000;
const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);
const n=x=>x===null||x===undefined||x===''?null:Number.isFinite(Number(x))?Number(x):null;
const numberFormat=new Intl.NumberFormat('ko-KR',{maximumFractionDigits:1});
const fmt=x=>x==null?'미확인':numberFormat.format(Number(x));
const change=(a,b)=>a>0&&b!=null?(b-a)/a:null;
const familyNames={AD:'광고',PR:'가격·혜택',CT:'상품·콘텐츠',CH:'채널·고객',OP:'운영',OB:'관찰·확인'};
const CASES=new Map(CATALOG.case_catalog.cases.map(x=>[x.id,x]));
const SUPPORTED=['A01','A02','A03','A04','A05','A06','C06','E01','E02','E03','E04','E05','E08','G02','G03','G05','H01','H02','I01','I03','I04','I05','I06','I07'];
const priority={C06:0,E01:10,E02:11,E05:12,E04:13,E03:14,E08:15,A01:20,A06:21,A02:22,A03:23,A04:30,A05:31,H01:37,H02:38,G02:45,G05:46,G03:49,I04:60,I03:61,I07:65,I01:70,I05:71,I06:90};
export function windowTotal(rows,end,days,field){
 const start=shift(end,1-days),byDate=new Map();
 for(const r of rows||[])if(r.date>=start&&r.date<=end){if(byDate.has(r.date))return null;byDate.set(r.date,r);}
 let total=0;
 for(let i=0;i<days;i++){const r=byDate.get(shift(start,i)),v=n(field(r));if(!r||r.status!=='complete'||v==null||v<0)return null;total+=v;}
 return total;
}
const dateCache=new Map();
function salesTotals(rows,end){
 let dates=dateCache.get(end);if(!dates){dates=Array.from({length:180},(_,i)=>shift(end,-i));dateCache.set(end,dates);if(dateCache.size>5)dateCache.delete(dateCache.keys().next().value);}
 const byDate=new Map(),duplicates=new Set();for(const r of rows){if(byDate.has(r.date))duplicates.add(r.date);byDate.set(r.date,r);}
 const sum=[0],bad=[0];for(let i=0;i<180;i++){const r=byDate.get(dates[i]),v=n(r?.initial_quantity),valid=r?.status==='complete'&&v!=null&&v>=0&&!duplicates.has(dates[i]);sum.push(sum[i]+(valid?v:0));bad.push(bad[i]+(valid?0:1));}
 return (days,offset=0)=>offset+days>180||bad[offset+days]!==bad[offset]?null:sum[offset+days]-sum[offset];
}
export function adLinksCover(ads,pid,start,end){
 const items=ads?.items||[];
 return items.length>0&&items.every(x=>x.verification==='verified'&&String(x.product_id)===String(pid)&&x.valid_from<=start&&(!x.valid_to||x.valid_to>=end));
}
export function adStats(ads,pid,end,days,offset=0){
 const until=shift(end,-offset),start=shift(until,1-days);
 if(!adLinksCover(ads,pid,start,until))return null;
 const keys=['cost','clicks','impressions','purchase_conversions','purchase_revenue'],v=Object.fromEntries(keys.map(k=>[k,0])),byDate=new Map();
 for(const r of ads.daily||[]){if(r.date<start||r.date>until)continue;if(byDate.has(r.date))return null;byDate.set(r.date,r);}
 const dates=dateCache.get(end);for(let i=offset;i<offset+days;i++){const r=byDate.get(dates?.[i]??shift(end,-i));if(r?.status!=='complete')return null;for(const k of keys){const value=n(r.metrics?.[k]);if(value==null||value<0)return null;v[k]+=value;}}
 return {...v,ctr:v.impressions>0?v.clicks/v.impressions:null,cpc:v.clicks>0?v.cost/v.clicks:null,cvr:v.clicks>0?v.purchase_conversions/v.clicks:null,roas:v.cost>0?v.purchase_revenue/v.cost:null};
}
export function detectCases(record,catalog,{today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'})}={}){
 const p=record.product||{},o=record.orders||{},ads=record.advertising||{},rows=record.order_daily||[],end=catalog.sales_period_end;
 const sales=salesTotals(rows,end);
 const periods={};for(const d of [7,14,28]){const before=sales(d,d),recent=sales(d);periods[d]={before,recent,change:change(before,recent)};}
 const hit=[],add=(id,reason,refs)=>hit.push({id,name:CASES.get(id).name,kind:CASES.get(id).kind,reason,evidence_refs:refs,priority:priority[id]??80,basis:CASES.get(id).basis});
 const ore=o.initial_quantity?.evidence_refs?.length?o.initial_quantity.evidence_refs:[`orders:${p.product_id}:${end}`],are=[`advertising:${p.product_id}:${end}`],pre=[`product:${p.product_id}:${p.collected_at||catalog.product_snapshot_at}`];
 const q=periods[28],shorts=[periods[7],periods[14]];
 if(shorts.some(v=>v.before>=5&&v.change<=-.5&&v.before-v.recent>=5))add('A01',`최근 짧은 기간의 주문이 이전 같은 기간보다 절반 이상, 5개 이상 줄었어요.`,ore);
 const weekly=Array.from({length:8},(_,i)=>sales(7,(7-i)*7));
 if(q.change<=-.25&&q.change!=null&&weekly.every(x=>x!=null)&&Array.from({length:8},(_,i)=>[sales(7,i*7+7),sales(7,i*7)]).filter(([a,b])=>a!=null&&b!=null&&b<a).length>=5)add('A02',`28일 주문 ${fmt(q.before)} → ${fmt(q.recent)}개. 최근 8주 중 5주 이상 감소했어요.`,ore);
 if(q.change>0&&periods[7].change<0)add('A03','28일 주문은 늘었지만 최근 7일은 이전 7일보다 줄었어요.',ore);
 if([periods[7],q].some(v=>v.change>=.25&&v.recent-v.before>=5))add('A04',`최근 28일 주문 ${fmt(q.before)} → ${fmt(q.recent)}개. 늘어난 수요를 점검할 후보예요.`,ore);
 const seller=record.seller_conditions||{};
 if(q.before>0&&q.recent>=10&&Math.abs(q.change)<=.25&&['growth','grow_orders','increase_sales'].includes(seller.goal||seller.marketing_goal))add('A05','성장이 목표인 상품으로, 28일 주문 변화가 ±25% 안에 있어요.',ore);
 if(q.before>=5&&sales(14)===0)add('A06','이전 28일 주문은 5개 이상인데 최근 14일 주문이 없어요.',ore);
 if(p.sale_status&&p.sale_status!=='SALE')add('C06',`현재 판매 상태가 ${p.sale_status}로 수집됐어요.`,pre);
 const a=adStats(ads,p.product_id,end,14),b=adStats(ads,p.product_id,end,14,14);
 if(a&&a.cost>=10000&&a.purchase_conversions===0)add('E01',`최근 14일 광고비 ${fmt(a.cost)}원, 광고 구매 전환 0건이에요.`,are);
 if(a&&b){
  if(a.cost>=10000&&b.cost>=10000&&b.purchase_conversions>=5&&change(b.roas,a.roas)<=-.3)add('E02',`광고비 대비 매출 비율이 이전 14일보다 ${fmt(-change(b.roas,a.roas)*100)}% 낮아졌어요.`,are);
  if(a.clicks>=20&&b.clicks>=20&&change(b.cpc,a.cpc)>=.3)add('E03',`클릭당 비용이 ${fmt(b.cpc)} → ${fmt(a.cpc)}원으로 올랐어요.`,are);
  if(b.impressions>0&&Math.abs(change(b.impressions,a.impressions))<=.25&&b.clicks>=20&&change(b.ctr,a.ctr)<=-.3)add('E04',`노출 변화는 ±25% 안인데 클릭률은 ${fmt(b.ctr*100)} → ${fmt(a.ctr*100)}%로 낮아졌어요.`,are);
  if(b.purchase_conversions>=5&&change(b.cvr,a.cvr)<=-.3)add('E05',`광고 클릭 대비 구매 전환율이 ${fmt(b.cvr*100)} → ${fmt(a.cvr*100)}%로 낮아졌어요.`,are);
  if(b.impressions>=1000&&change(b.impressions,a.impressions)<=-.5)add('E08',`광고 노출이 ${fmt(b.impressions)} → ${fmt(a.impressions)}회로 줄었어요.`,are);
 }
 const seo=reviewSeo(p),repeated=seo.repeated;
 if(seo.title_issues.length)add('G02',seo.title_issues.map(x=>x.kind==='repeated_tokens'?`상품명에서 ‘${x.values.join(' · ')}’ 표현이 반복돼요.`:x.kind==='promotional_text'?`상품명에 ‘${x.values.join(' · ')}’ 홍보 표현이 있어요.`:`상품명에 ‘${x.values.join(' · ')}’ 장식 문자가 있어요.`).join(' '),pre);
 if(seo.tag_issues.length)add('G03',`등록 태그에서 정리할 후보를 찾았어요: ${[...new Set(seo.tag_issues.map(x=>x.text))].join(' · ')}. 태그 수를 채우기보다 등록 근거를 확인해요.`,pre);
 if(typeof p.detail_text==='string'&&p.detail_text.trim().length<300&&p.detail_text_status!=='truncated')add('G05',`수집된 상세 텍스트가 ${p.detail_text.trim().length}자예요. 이미지 안 안내까지 확인할 필요가 있어요.`,pre);
 const total180=sales(180),recentRows=rows.filter(x=>x.date>=shift(end,-179)&&x.date<=end),zeroDays=recentRows.filter(x=>x.status==='complete'&&n(x.initial_quantity)===0).length;
 if(total180!=null&&(total180<20||zeroDays/180>=.8))add('I01',`180일 주문 ${fmt(total180)}개, 주문이 없던 날 ${zeroDays}일. 작은 변화율은 신중히 봐요.`,ore);
 const collected=p.collected_at||catalog.product_snapshot_at;const aged=collected&&Date.parse(today+'T00:00:00Z')-Date.parse(collected)>3*DAY;
 if(q.before==null||q.recent==null||aged)add('I03',aged?'상품 수집본이 3일보다 오래됐어요.':'비교 기간 중 수집되지 않은 날짜가 있어요.',ore);
 if((ads.items?.length&&!ads.items.every(x=>x.verification==='verified'&&String(x.product_id)===String(p.product_id)))||ads.status==='unavailable')add('I04','이 상품에 사용할 광고 연결·집계 범위를 먼저 확인해요.',are);
 const large=o.large_order||{},exclude=large.comparison_excluding_largest_each_period,share=Math.max(n(large.previous_max_share_percent)||0,n(large.recent_max_share_percent)||0),c=n(exclude?.change_percent);
 const trend=v=>v==null?'unknown':v<=-25?'decline':v>=25?'growth':'stable';
 if(share>=40&&c!=null&&q.change!=null&&trend(q.change*100)!==trend(c))add('I07','대량 주문 한 건을 빼면 주문 추세의 분류가 달라져요.',ore);
 if(hit.some(x=>['A01','A02','A03','A06'].includes(x.id))&&!hit.some(x=>/^[CDE]/.test(x.id)))add('I05','주문 감소는 확인됐지만 어떤 유입·운영 변화와 연결됐는지는 더 확인해야 해요.',ore);
 if(!(seller.goal||seller.marketing_goal)&&!seller.ad_budget_flexibility)add('I06','가게 목표·광고 예산 변경 가능 범위는 아직 확인되지 않았어요.',pre);
 if(hit.some(x=>x.id==='I07'))for(const x of hit)if(/^A/.test(x.id))x.priority=85;
 const forecast=validatedForecast(record,catalog);
 if(forecast.status==='ready'){
  if(forecast.below_dates.length)add('H01',`Prophet 주간성 단순화의 일별 80% 예측 구간보다 주문이 적은 날이 최근 14일 중 ${forecast.below_dates.length}일이에요. 원인과 운영 변화를 확인할 관찰 신호예요.`,[forecast.evidence_ref]);
  if(forecast.above_dates.length)add('H02',`Prophet 주간성 단순화의 일별 80% 예측 구간보다 주문이 많은 날이 최근 14일 중 ${forecast.above_dates.length}일이에요. 재고·공급 여력과 주문 집중을 함께 확인해요.`,[forecast.evidence_ref]);
 }
 hit.sort((a,b)=>a.priority-b.priority||a.id.localeCompare(b.id));
 const train=sales(28,14),actual=sales(14);
 return {cases:hit,periods,weekly,advertising:{recent:a,previous:b},forecast,baseline:train==null||actual==null?null:{method:'mean28',training_start:shift(end,-41),training_end:shift(end,-14),test_start:shift(end,-13),test_end:end,expected:train/2,actual,horizon:14},repeated,seo};
}
const conditions={
 AD01:['추가 광고 예산과 공급 여력 확인'],AD02:['광고 시작 후 7일 이상 경과 여부 확인','광고그룹의 예산·다른 상품 영향 확인'],AD03:['현재 입찰·노출 순위·추가 예산 확인'],AD04:['키워드별 비용·구매 집계 확인'],AD05:['검색어별 비용·구매·상품 관련성 확인'],AD07:['같은 그룹의 키워드 효율·브랜드 키워드 여부 확인'],AD13:['운영 가능한 예산·재고·상세 안내 확인'],AD15:['해당 광고의 집행 상태·공급 여력 확인'],
 PR01:['마진·할인 가능 범위 확인'],PR04:['마진·복수 구매 할인 가능 범위 확인'],PR06:['구매자 대상 혜택 운영 조건 확인'],PR07:['원가·수수료·허용 가격 범위 확인'],PR09:['공급 여력과 가격 변경 가능 범위 확인'],
 CT02:['상품명에서 필요한 정보가 빠지지 않는지 검토'],CT03:['상품과 관련 있고 사용 가능한 태그 후보 확인'],CT05:['이미지 안 안내와 누락 정보 확인'],CT06:['현재 이미지에서 제품·용도가 어떻게 보이는지 확인'],
 OP03:['등록 재고의 실제 의미·추가 제작 여력 확인'],OP04:['재고·중지 사유·판매 재개 가능 여부 확인'],CH01:['메시지 수신 동의·발송 가능 채널 확인'],CH02:['발행 가능한 채널과 소재 확인'],CH04:['운영할 판매 채널·재고 여력 확인'],CH07:['사용할 채널·콘텐츠 게시 권한 확인'],OB02:['판매자만 확인할 수 있는 원인 후보 확인']};
function actionCandidates(record,detected,context){
 const matched=new Set(detected.cases.map(x=>x.id)),p=record.product;
 const hardGate=matched.has('C06'),qualityGate=matched.has('I03');
 const out=[];
 for(const a of CATALOG.actions){
  const basis=detected.cases.filter(x=>a.case_ids.includes(x.id));if(!basis.length)continue;
  if(matched.has('I07')&&['AD01','AD13','PR01','PR04','PR09'].includes(a.id))continue;
  if(a.id==='OP04'&&p.sale_status==='SALE')continue;
  if(a.id==='AD15'&&!matched.has('C06'))continue;
  if(a.id==='AD13'&&detected.advertising.recent?.cost>0)continue;
  if(a.id==='AD12')continue; // Powerlink-only capability is not collected in this path.
  if(hardGate&&!['AD15','OP04','OB02','OB03'].includes(a.id))continue;
  if(qualityGate&&!['OB01','OB02','OB03'].includes(a.id))continue;
  const required=[...(conditions[a.id]||({AD:['광고 유형·등록 상태·변경 가능 범위 확인'],PR:['마진·혜택·가격 변경 가능 범위 확인'],CT:['원문과 실제 상품 특징·수정 가능 위치 확인'],CH:['이용 가능한 채널·대상·게시 권한 확인'],OP:['실제 운영 상태와 변경 가능 조건 확인']}[a.family]||[]))];
  if(a.id==='OB01'&&detected.cases.some(c=>/^E/.test(c.id)))required.push('진행 중 광고의 비용 한도와 운영 문제 확인');
  const matchedPriority=Math.min(...basis.map(x=>x.priority));
  out.push({...a,name:a.name.replace(/\s*\[(강도|문구)\]/g,''),family_label:familyNames[a.family],case_ids:basis.map(x=>x.id),reason:basis[0].reason,evidence_refs:[...new Set(basis.flatMap(x=>x.evidence_refs))],conditions:required,status:required.length?'needs_confirmation':'review_candidate',priority:matchedPriority,
   steps:a.id==='CT02'?[`상품 수정 → 상품명에서 ${detected.seo.title_issues.flatMap(x=>x.values).map(x=>'‘'+x+'’').join(', ')} 부분을 대조해요.`, '홍보·장식·불필요한 중복만 정리하고 용도·소재·모델 구분은 남겨요.']:
   a.id==='CT03'?[detected.seo.tag_issues.length?`검색설정 태그의 ‘${[...new Set(detected.seo.tag_issues.map(x=>x.text))].join(' · ')}’를 등록 필드·제한 태그 조회 근거와 대조해요.`:'태그의 현재 등록값과 관련성을 먼저 확인해요. 상품명에서 뺀 표현을 자동으로 옮기지 않아요.', '태그 개수를 채우지 말고, 실제 상품과 관련 있고 사용 가능한 표현만 남겨요.']:
   a.id==='OB03'?['광고 소재의 연결 상품 번호와 현재 상품 번호를 대조해요.','비교 기간에 연결·수집이 모두 확인된 날짜만 사용해요.']:
   a.id==='OB02'?['확인된 주문·광고 변화 외에 운영상 변경이 있었는지 확인해요.','실제로 변경한 날짜·내용이 있으면 다음 분석에 함께 기록해요.']:
   a.id==='OB01'?['현재 수치를 기준선으로 남겨요.','7일 뒤 같은 길이의 기간으로 주문·광고를 다시 확인해요.']:
   [a.execution_target_description+'에서 현재 설정을 확인해요.',a.what+'에 해당하는지 위 근거와 적용 조건을 대조해요.'],
   follow_up:{description:a.follow_up_description,after_days:a.id==='OB01'?7:14},execution_authority:'preview_only'});
 }
 const qualified=out.map(a=>qualifyAction(a,context)),blocked=qualified.filter(a=>a.readiness.status==='blocked');
 out.splice(0,out.length,...qualified.filter(a=>a.readiness.status!=='blocked'));
 const candidates=[...out].sort((a,b)=>a.id.localeCompare(b.id));
 if(out.length>=4){const i=out.findIndex(a=>a.id==='OB02');if(i>=0)out.splice(i,1);}
 out.sort((a,b)=>a.priority-b.priority||a.conditions.length-b.conditions.length||a.id.localeCompare(b.id));
 const picked=[],remaining=[...out];
 // Preserve primary issue; diversify only within the already matched issue family/next priority band.
 while(remaining.length&&picked.length<4){
  let at=0;if(picked.length>=2){const base=remaining[0].priority;const diverse=remaining.findIndex(a=>a.priority<=base+5&&!picked.some(x=>x.family===a.family));if(diverse>=0)at=diverse;}
  picked.push(remaining.splice(at,1)[0]);
 }
 return {items:picked,candidate_count:candidates.length,candidates,blocked};
}
export function buildMvpV2(catalog,records,options={}){
 options={...options,today:options.today||new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'})};
 const map=new Map(records.map(x=>[String(x.product.product_id),x]));
 let forecastReady=0;
 const storeOrders={previous:0,recent:0,covered_products:0};
 const qaProducts=[];
 let biggestGain=null;
 const orderDeclines=[];
 let gainedOrders=0;
 let lostOrders=0;
 const all=catalog.items.map(item=>{
  const record=map.get(String(item.product_id));if(!record)return null;
  const d=detectCases(record,catalog,options);
  const orders=d.periods[28];
  if(options.includeQaProducts){
   qaProducts.push({
    product_id:item.product_id,name:item.name,image_url:item.image_url,sale_status:item.sale_status,
    price:n(record.product.price??item.price),pricing:contentPricing(record.product),registered_stock:n(record.product.stock_quantity),
    metrics:{paid_quantity:{previous:orders.before,recent:orders.recent}},ad_period:d.advertising,
   });
  }
  if(orders.before!=null&&orders.recent!=null){
   storeOrders.previous+=orders.before;
   storeOrders.recent+=orders.recent;
   storeOrders.covered_products++;
   const gain=orders.recent-orders.before;
   if(gain>0){
    gainedOrders+=gain;
    if(gain>(biggestGain?.gain??0))biggestGain={name:item.name,previous:orders.before,recent:orders.recent,gain};
   }
   if(gain<0){
    lostOrders-=gain;
    orderDeclines.push({
     name:item.name,previous:orders.before,recent:orders.recent,loss:-gain,
     sale_status:item.sale_status,
     recent_ad_cost:d.advertising.recent?.cost??null,
     recent_ad_purchases:d.advertising.recent?.purchase_conversions??null,
    });
   }
  }
  if(d.forecast.status==='ready')forecastReady++;
  // Dormant, stopped listings with neither recent orders nor verified spend are not urgent marketing candidates.
  if(item.sale_status!=='SALE'&&!(d.advertising.recent?.cost>0)&&!(d.periods[28].recent>0))return null;
  const context=decisionContext(record,d,catalog),actions=actionCandidates(record,d,context),primary=d.cases.find(x=>x.id!=='I06');
  if(!primary||!actions.items.length)return null;
  const delta=Math.abs((item.metrics.paid_quantity?.recent||0)-(item.metrics.paid_quantity?.previous||0));
  return withFeedbackMemory({product_id:item.product_id,product_ref:item.product_ref,name:item.name,price:item.price,image_url:item.image_url,sale_status:item.sale_status,metrics:item.metrics,primary,cases:d.cases,actions:actions.items,comparison_candidates:actions.candidates,blocked_actions:actions.blocked,comparison_context:context,candidate_count:actions.candidate_count,weekly:d.weekly,baseline:d.baseline,forecast:d.forecast,ad_period:d.advertising,
   catalog_version:CATALOG.version,action_catalog_version:CATALOG.action_catalog_version,seo_review:d.seo,priority:primary.priority,impact:{ad_cost:d.advertising.recent?.cost||0,unit_change:delta},source:{snapshot_id:catalog.snapshot_id,product_collected_at:record.product.collected_at,data_end:catalog.sales_period_end},selector:{method:'code_priority',label:'Case 근거·적용 조건 기반 후보 정렬',model_called:false}},options.pastCases||[],{storeId:catalog.store_id,asOf:options.today});
 }).filter(Boolean).sort((a,b)=>a.priority-b.priority||b.impact.ad_cost-a.impact.ad_cost||b.impact.unit_change-a.impact.unit_change||a.product_id.localeCompare(b.product_id));
 const orderChange={
  lost_orders:lostOrders,gained_orders:gainedOrders,declining_products:orderDeclines.length,
  biggest_declines:orderDeclines.sort((a,b)=>b.loss-a.loss||a.name.localeCompare(b.name)).slice(0,3),
 };
 return {version:'mvp-v2.prophet.1',catalog_version:CATALOG.version,action_catalog_version:CATALOG.action_catalog_version,store:{id:catalog.store_id,name:catalog.name},snapshot:{id:catalog.snapshot_id,collected_at:catalog.product_snapshot_at,start:catalog.collection_start,end:catalog.sales_period_end},periods:{previous:catalog.previous,recent:catalog.recent},store_summary:{orders_28d:storeOrders,biggest_gain:biggestGain,order_change:orderChange},compared_products:catalog.items.length,qualified_products:all.length,top3:all.slice(0,3).map((p,i)=>({...p,rank:i+1})),...(options.includeQaProducts?{qa_products:qaProducts}:{}),...(options.includeDailyCandidates?{daily_candidates:all}:{}),
  ...(options.includePilotObservations?{pilot_observations:Object.fromEntries(records.map(r=>[r.product.product_id,{orders:r.order_daily,advertising:r.advertising}]))}:{}),
  calculation:{supported_cases:SUPPORTED,total_cases:51,total_actions:50,forecast:{method:FORECAST_METHOD,ready_products:forecastReady,ranking_role:'H01/H02는 광고·운영·확인된 판매 변화 다음의 보조 점검 신호',fallback:'스냅샷·상품·기간·주문값이 일치하는 예측이 없으면 최근 평균만 표시'},ranking:'최근 주문·검증 광고비가 없는 판매중지 상품 제외 → 운영 상태 → 광고 변화 → 표본을 충족한 판매 변화 → Prophet 예측 구간 이탈 → 등록 정보 점검 → 관찰. 같은 단계는 광고비·수량 변화 순.',threshold_status:'Case v0.5 수신본 / Action v0.3 계승·태그 안내 보완. 수치 기준은 검증 전 가설이며, 수집 근거로 확인 가능한 조건만 계산.',not_connected:['Jev의 운영 기본 선택기 적용','연간 시즌 H03/H04 (1년 이상 자료 필요)','미수집 검색어·반품 사유·고객군 기반 Case','태그 의미 관련성·제한 태그 API 실시간 조회'],read_only:true},selection_policy:'후보 0개는 추가 확인, 단일 후보는 코드 처리. 최대 4개는 비교·검토 후보이며 모두 실행할 작업을 뜻하지 않습니다.'};
}
export async function readV2Records(db,meta){
 const rows=await db.rows(`SELECT product_id,
 json_object('product_id',product_id,'name',json_extract(body,'$.context.product.name'),
 'price',json_extract(body,'$.context.product.price'),'sale_status',json_extract(body,'$.context.product.sale_status'),
 'representative_image_url',json_extract(body,'$.context.product.representative_image_url'),
 'collected_at',json_extract(body,'$.context.product.collected_at'),
 'detail_text',substr(json_extract(body,'$.context.product.detail_text'),1,12000),
 'detail_text_original_length',length(json_extract(body,'$.context.product.detail_text')),
 'detail_text_status',json_extract(body,'$.context.product.detail_text_status'),
 'stock_quantity',json_extract(body,'$.context.product.stock_quantity'),
 'options',json_extract(body,'$.context.product.options'),
 'customer_benefits',json_extract(body,'$.context.product.customer_benefits'),
 'delivery_info',json_extract(body,'$.context.product.delivery_info'),
 'detail_image_count',json_array_length(json_extract(body,'$.context.product.detail_image_urls')),
 'search_fields',json_extract(body,'$.context.product.search_fields'),
 'store_name',json_extract(body,'$.context.product.store_name'),
 'seo',json_object('sellerTags',json_extract(body,'$.context.product.seo.sellerTags'),
 'restricted_tag_checks',json_extract(body,'$.context.product.seo.restricted_tag_checks'))) AS product,
 json_object('initial_quantity',json_extract(body,'$.context.analysis.orders.initial_quantity'),
 'initial_payment_amount',json_extract(body,'$.context.analysis.orders.initial_payment_amount'),
 'remaining_quantity',json_extract(body,'$.context.analysis.orders.remaining_quantity'),
 'remaining_payment_amount',json_extract(body,'$.context.analysis.orders.remaining_payment_amount'),
 'product_order_count',json_extract(body,'$.context.analysis.orders.product_order_count'),
 'recent_short_initial_quantity',json_extract(body,'$.context.analysis.orders.recent_short_initial_quantity'),
 'large_order',json_extract(body,'$.context.analysis.orders.large_order')) AS orders,
 (SELECT json_group_array(json_object('date',json_extract(d.value,'$.date'),'status',json_extract(d.value,'$.status'),
 'initial_quantity',json_extract(d.value,'$.initial_quantity'))) FROM json_each(body,'$.observations.order_daily') d) AS order_daily,
 json_extract(body,'$.context.analysis.advertising') AS advertising,
 json_extract(body,'$.context.analysis.source_details') AS source_details,
 json_extract(body,'$.context.periods') AS periods
 FROM collector_products WHERE snapshot_id=?`,meta.id);
 const states=await db.rows('SELECT product_id,body FROM product_seller_state');const sm=new Map(states.map(x=>[x.product_id,JSON.parse(x.body)]));
 return rows.map(r=>Object.fromEntries(Object.entries(r).map(([k,v])=>[k,['product','orders','order_daily','advertising','periods','source_details'].includes(k)&&typeof v==='string'?JSON.parse(v):v]))).map(r=>({...r,seller_conditions:sm.get(r.product_id)?.seller_conditions||{},seller_conditions_recorded_at:sm.get(r.product_id)?.updated_at??null}));
}
