import {advertisingSource} from './advertising-source.mjs';
import {buildProductStory} from './product-story.mjs';
// Read-only review of already calculated facts. No seller interview or model call.
const available=m=>m&&m.status!=='unavailable'&&m.recent!=null;
const metric=(m,ref)=>available(m)?{label:m.label,unit:m.unit,recent:m.recent,previous:m.previous??null,change_percent:m.change_percent??null,status:m.status,reason:m.reason??null,context_ref:ref,evidence_refs:m.evidence_refs||[]}:null;
const fields=(object,keys,root)=>keys.map(k=>metric(object?.[k],root+'/'+k)).filter(Boolean);
const hasText=v=>typeof v==='string'&&v.trim().length>0;
const finding=(text,refs=[])=>({text,context_refs:refs});
export function responsePlan(ctx,unmatched,orderMetrics,adMetrics,conditions={}){
 const p=ctx.product||{},q=orderMetrics.find(m=>m.context_ref==='/analysis/orders/initial_quantity');
 const comparable=q?.status==='complete'&&q.previous!=null;
 const falling=comparable&&Number(q.recent)<Number(q.previous);
 const clicks=adMetrics.find(m=>m.context_ref.endsWith('/clicks')),purchases=adMetrics.find(m=>m.context_ref.endsWith('/purchase_conversions'));
 const hasGap=hasText(p.seo?.pageTitle)&&unmatched.length>0;
 const reasons=[];
 if(hasGap)reasons.push(finding('상품명에 있는 ‘'+unmatched.slice(0,2).join('·')+'’ 용도가 검색 페이지 제목에는 빠져 있어요. 이 용도로 찾는 사람에게 쓰임이 덜 드러날 수 있어요.',['/product/name','/product/seo/pageTitle']));
 if(clicks&&purchases&&Number(clicks.recent)>0&&Number(purchases.recent)===0)reasons.push(finding('광고를 누른 기록은 있지만 광고 구매는 아직 없어요. 찾던 용도와 상품 설명이 맞지 않았을 수 있어요.',['/analysis/advertising/metrics/clicks','/analysis/advertising/metrics/purchase_conversions']));
 else if(falling)reasons.push(finding('주문하는 날짜나 한 번에 사는 수량이 달라졌을 수도 있어요. 지금 주문 수량만으로 방문이 줄었다고 보기는 어려워요.',['/analysis/orders/initial_quantity']));
 else reasons.push(finding('상품을 찾는 사람이 어떤 용도로 쓰는지에 따라 설명에서 먼저 보고 싶은 내용이 다를 수 있어요.',['/product/name']));
 const canEdit=conditions.available_actions==null||conditions.available_actions.includes('detail');
 const task=hasGap?{
  title:canEdit?'검색 페이지 제목에 빠진 용도를 넣는 수정안 만들기':'검색 페이지 제목과 상품의 용도 비교하기',
  detail:'위치: 스마트스토어 상품 수정 → 검색설정 → 페이지 제목. '+(canEdit?'원문에 있는 ‘'+unmatched.slice(0,2).join('·')+'’를 반영할 초안을 검토해요. 가격·혜택은 바꾸지 않아요.':'현재 제목과 상품명의 용도가 같은지 비교해요. 변경이 어렵다는 기존 답변을 유지해요.'),
  current_text:p.seo.pageTitle,context_refs:['/product/name','/product/seo/pageTitle'],kind:canEdit?'draft':'check'
 }:{title:'상품을 고를 때 필요한 설명부터 비교하기',detail:'위치: 스마트스토어 상품 상세설명 첫 소개 문단. 상품명에 적힌 쓰임을 처음 읽는 사람도 알아볼 수 있는지 비교하고, 원문에 빠진 사실을 새로 만들지 않는 실행안을 골라요.',current_text:null,context_refs:['/product/name',...(hasText(p.detail_text)?['/product/detail_text']:[])],kind:'check'};
 const follow=orderMetrics.length?orderMetrics.slice(0,2):adMetrics.filter(m=>/\/(clicks|purchase_conversions)$/.test(m.context_ref)).slice(0,2);
 return {reasons:reasons.slice(0,2),task,follow_up:{metrics:follow,timing:task.kind==='draft'?'실제로 바꾼 날을 기록해요. 적용 당일을 빼고 전후 7일을 비교하며, 적용 후 8일째 확인해요.':'확인 결과를 기록하고, 7일 후 같은 길이의 전후 기간을 비교해요.',note:follow.length?'판매 변화만으로 이 작업의 효과라고 단정하지 않아요. 광고·가격·행사도 함께 바뀌었는지 확인해요.':'확보된 판매·광고 지표가 없어 효과 비교는 아직 할 수 없어요. 먼저 상품 자료의 수집 상태를 확인해요.'}};
}
export function buildCmoReview(ctx,{input=null,run=null,visual=null,associations=null,seller_conditions={},meta=null}={}){
 const p=ctx.product||{},a=ctx.analysis||{},ads=a.advertising||{},seo=p.seo||{},text=p.detail_text||'';
 const adMetrics=ads.status==='unavailable'?[]:fields(ads.metrics,['roas_percent','observed_purchase_cvr_percent','clicks','purchase_conversions','cost','ctr_percent','cpc'],'/analysis/advertising/metrics');
 const adFindings=[],adMissing=[];
 if(adMetrics.length){
  adFindings.push(finding('상품 연결이 확인된 광고 실적으로 비용·클릭·구매 전환을 따로 볼 수 있어요.',['/analysis/advertising']));
  if(adMetrics.some(m=>m.previous===null))adFindings.push(finding('현재 값은 확보했지만 이전 기간 값이 없어 광고 효율의 개선·악화는 비교할 수 없어요.',['/analysis/advertising']));
 }else adMissing.push(ads.reason||'이 상품에 연결된 광고 실적이 없어요.');
 adMissing.push('GFA·외부 매체 실적은 이 자료에 연결돼 있지 않아요.');
 const tags=(seo.sellerTags||[]).flatMap(t=>typeof t==='string'?[t]:hasText(t?.text)?[t.text]:[]);
 const pageTitle=seo.pageTitle||'',uses=[...new Set((p.name||'').match(/첫영성체|룸미러|차량용?|탁상용?|세례|견진|성탄|결혼|답례|집들이|수납|선물/g)||[])];
 const unmatched=uses.filter(s=>!pageTitle.includes(s));
 const searchFindings=[];
 if(hasText(p.name))searchFindings.push(finding('현재 상품명: '+p.name,['/product/name']));
 if(hasText(pageTitle))searchFindings.push(finding('검색 페이지 제목: '+pageTitle,['/product/seo/pageTitle']));
 if(hasText(pageTitle)&&unmatched.length)searchFindings.push(finding('상품명에는 ‘'+unmatched.slice(0,3).join('’, ‘')+'’가 있지만 검색 페이지 제목에는 없어요. 같은 사용 장면을 전달할지 검토할 수 있어요.',['/product/name','/product/seo/pageTitle']));
 if(tags.length)searchFindings.push(finding('등록된 검색 태그: '+tags.join(' · '),['/product/seo/sellerTags']));
 if(tags.some(t=>/\d+대|남성|여성/.test(t)))searchFindings.push(finding('연령·성별 태그는 판매자가 등록한 표현이에요. 실제 구매자 연령·성별 자료는 아니에요.',['/product/seo/sellerTags']));
 const searchMissing=['검색 순위·검색어별 자연 유입이 없어 상단 노출이나 유입 효과는 확인할 수 없어요.'];
 if(!hasText(pageTitle))searchMissing.push('검색 페이지 제목을 수집하지 못했어요. 실제 페이지에 없다는 뜻은 아니에요.');
 searchMissing.push('카테고리·속성·제조사 간 일치 여부는 현재 분석 자료로 대조하지 못했어요.');
 const orderMetrics=fields(a.orders,['initial_quantity','initial_payment_amount'],'/analysis/orders');
 const productFindings=[],peak=input?.facts?.find(f=>f.fact_id==='peak_week');
 if(peak)productFindings.push(finding('전체 수집 기간에서 주문이 가장 많았던 완전한 주간: '+peak.values.start+' ~ '+peak.values.end,['/analysis/product_patterns/facts']));
 const excerpt=text.trim().split(/\n\s*\n/).find(s=>s.trim().length>=20)||text.trim();
 if(hasText(excerpt))productFindings.push(finding('상세설명에서 확인한 판매 포인트: '+excerpt.slice(0,420),['/product/detail_text']));
 const pairs=associations?.pairs||[];
 if(pairs.length)productFindings.push(finding('함께 담긴 상품 후보: '+pairs.slice(0,3).map(x=>x.companion_product.name).join(' · ')+'. 함께 구매한 기록이며 앞으로의 구매 확률은 아니에요.',['/analysis/customer_purchase/associations']));
 const productMissing=['원가·마진과 경쟁 상품 가격이 없어 할인 폭이나 적정 가격을 정할 수 없어요.'];
 if(!hasText(text))productMissing.push('상세설명 원문을 확보하지 못했어요. 문구가 없는 상품으로 판단하지 않아요.');
 const contentFindings=hasText(text)?[finding('상품 설명의 실제 용도·제작 이야기를 홍보 초안에 재사용할 수 있어요.',['/product/detail_text'])]:[];
 const channelComparison=a.channel_response?.comparison;
 if(channelComparison)contentFindings.push(finding(channelComparison.priority_channel?'같은 조건의 글에서 '+({blog:'네이버 블로그',threads:'Threads',x:'X',daangn:'당근'}[channelComparison.priority_channel])+'의 링크 반응이 더 좋아 다음 소규모 시험 후보예요.':'집중 채널을 정할 비교 자료가 아직 부족해요. 같은 조건의 작은 게시 시험부터 준비할 수 있어요.',['/analysis/channel_response/comparison']));
 const measures=fields(a.marketing?.metrics,['purchase_cvr','cart_rate','refund_rate'],'/analysis/marketing/metrics');
 const performanceFindings=[finding('위 주문 비교는 최초 주문 기준이에요. 취소·반품 후 잔여 실적과 구분해요.',['/analysis/orders'])];
 if(available(a.orders.initial_quantity)&&Number(a.orders.initial_quantity.change_percent)<0)performanceFindings.push(finding('최근 주문 수량은 줄었어요. 방문 자료가 없으면 유입 감소와 구매 전환 문제 중 어느 쪽인지 구분할 수 없어요.',['/analysis/orders/initial_quantity']));
 const areas=[
  {id:'advertising',title:'유료 광고 성과·예산',source:advertisingSource(meta,ads.items||[],{start:ctx.periods?.previous?.start||ctx.periods?.recent?.start,end:ctx.periods?.recent?.end}),status:adMetrics.length?'available':'limited',metrics:adMetrics,findings:adFindings,missing:adMissing,next:adMetrics.length?'비용·클릭·구매 전환을 함께 보고, 목표·마진·공급 여력에 맞는 변경부터 검토해요.':'광고가 없다는 결론 대신, 상품 연결과 수집 상태를 먼저 확인해요.'},
  {id:'search',title:'검색 노출·상품명',status:searchFindings.length?'available':'limited',metrics:[],findings:searchFindings,missing:searchMissing,next:unmatched.length&&hasText(pageTitle)?'상품명과 검색 제목의 사용 장면을 맞추는 문구를 검토해요.':'확보한 상품명·검색 표현을 상세설명의 실제 용도와 대조해요.'},
  {id:'product',title:'상품·상세페이지·함께 소개',status:orderMetrics.length||hasText(text)?'available':'limited',metrics:orderMetrics,findings:productFindings,missing:productMissing,next:'현재 원문을 살려 구매 용도가 더 잘 드러나는 문구를 만들고, 함께 소개할 상품은 판매 조건을 확인한 뒤 선택해요.'},
  {id:'channels',title:'채널·마케팅 콘텐츠',status:contentFindings.length?'available':'limited',metrics:[],findings:contentFindings,missing:[channelComparison?'같은 길이의 게시물당 링크 클릭 비교이며 구매 기여도·노출수·작성 비용은 확인하지 못해요.':'채널별 방문·게시 반응 자료가 없어 어떤 채널이 더 잘 팔리는지 판단할 수 없어요.',visual?.status==='completed'?'사진의 외관은 모델이 분석했지만 실제 고객 반응·채널 판매 효과는 검증되지 않았어요.':'사진 분석을 완료한 뒤 상품의 시각적 차별점을 함께 해석할 수 있어요.'],next:'홍보 목적·채널이 정해지면 확인된 상품 사실로 그 채널에 맞는 초안을 만들어요.'},
  {id:'performance',title:'성과 확인·다음 실험',status:orderMetrics.length?'available':'limited',metrics:measures,findings:performanceFindings,missing:[...(!available(a.marketing?.metrics?.purchase_cvr)?['전체 방문·구매 전환 자료를 확보하지 못해 전체 방문 전환율은 판단하지 않아요.']:[]),'이익·LTV는 원가·고객 생애 기간 등 필요한 원자료가 있어야 판단할 수 있어요.'],next:'적용한 문구·날짜를 기록하고 다음 확인 날짜에 같은 기준의 지표를 비교해요. 가격·광고·행사가 함께 바뀌었는지도 남겨요.'}
 ];
 const goal=seller_conditions.goal||ctx.seller_conditions?.goal||null;
 return {version:'cmo-review-3',snapshot_id:ctx.snapshot_id,periods:ctx.periods,goal,areas,response_plan:responsePlan(ctx,unmatched,orderMetrics,adMetrics,{...ctx.seller_conditions,...seller_conditions}),product_story:buildProductStory(ctx,{input,run,visual}),
  introduction:goal?'현재 운영 목표: '+goal:'판매 변화와 상품의 선택 이유를 함께 검토합니다.',
  review_note:'코드로 계산한 지표와 수집한 상품 원문을 정리한 사전 검토예요. 실행 문구는 모델 생성·출력 검증을 거쳐 제안해요.'};
}
