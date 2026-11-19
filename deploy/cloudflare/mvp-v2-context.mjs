// Explicit input contract. An absent field is never evidence of absence.
export const CONTEXT_VERSION='action-evidence.v2-forecast';
export const DETAIL_LIMIT=12000;
const present=v=>v!==undefined&&v!==null&&v!==''&&v!=='unknown';
const numeric=v=>present(v)&&Number.isFinite(Number(v))?Number(v):null;
const day=(end,offset)=>new Date(Date.parse(end+'T00:00:00Z')-offset*86400000).toISOString().slice(0,10);
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(o||{},k)&&o[k]!=null).map(k=>[k,o[k]]));
const SELLER_KEYS=['marketing_goal','goal','fulfillment_capacity','inventory_status','available_actions','product_type','product_lifecycle_stage','margin_level','ad_budget_flexibility','max_daily_orders','inventory_quantity','advertising_budget_won','additional_weekly_capacity','lead_time_days','promotion_active'];
const LABELS={marketing_goal:'마케팅 목표',goal:'상품 운영 목표',fulfillment_capacity:'판매·생산 여력',inventory_status:'실제 재고 상태',available_actions:'변경 허용 범위',product_type:'판매 형태',product_lifecycle_stage:'상품 단계',margin_level:'마진 수준',ad_budget_flexibility:'광고 예산 조정 여력',max_daily_orders:'하루 처리 한도',inventory_quantity:'실제 재고 수량',advertising_budget_won:'광고 예산',additional_weekly_capacity:'주간 추가 생산 여력',lead_time_days:'제작·발송 소요일',promotion_active:'행사 진행 여부'};
const UNITS={advertising_budget_won:'KRW (예산 적용 기간 미확인)',inventory_quantity:'개',max_daily_orders:'주문/일',additional_weekly_capacity:'개/주',lead_time_days:'일'};
const SOURCES=['order_inflow','claim_reason_codes','order_discounts','ordered_options','shipping','gift_and_membership','product_benefits','ad_current_settings','ad_extended_metrics','keyword_performance','search_terms','negative_keywords','keyword_market_demand','bid_estimates','ad_segment_performance','customer_inquiries','recommended_tags','restricted_tags','settlement_review_points'];
// Every catalog action has a separate required-fact list. These are review prerequisites,
// not claims that the catalog thresholds or business effects have been validated.
export const ACTION_REQUIREMENTS={
 AD01:['ad_recent','ad_budget_state','budget_flex','capacity','inventory'],
 AD02:['ad_recent','ad_age','ad_budget_state','budget_flex'],
 AD03:['ad_recent','keyword_metrics','ad_rank','budget_flex'],
 AD04:['ad_recent','keyword_metrics','ad_rank'],
 AD05:['query_metrics','query_relevance'],
 AD06:['query_metrics','keyword_metrics','ad_type'],
 AD07:['keyword_metrics','keyword_age_brand'],
 AD08:['keyword_metrics','budget_flex'],
 AD09:['device_metrics'],AD10:['hour_metrics'],
 AD11:['ad_recent','ad_previous','ad_creative'],AD12:['ad_type','ad_extensions'],
 AD13:['ad_recent','budget_flex','inventory','capacity','detail','images'],
 AD14:['ad_recent','ad_status'],AD15:['sale_status','ad_status','inventory'],
 PR01:['margin','inventory','promotion'],PR02:['margin','inventory','promotion'],
 PR03:['promotion','order_periods'],PR04:['margin','inventory','basket_metrics','promotion'],
 PR05:['review_benefits','review_summary','margin'],PR06:['consent_audience','benefit_rules','margin'],
 PR07:['margin','detail','delivery','ad_recent','inventory'],PR08:['basket_metrics','options','inventory','capacity'],
 PR09:['margin','inventory','order_periods','ad_recent'],
 CT01:['detail','query_metrics','query_relevance','search_fields'],
 CT02:['title','detail'],CT03:['tags','tag_dictionary','query_relevance'],
 CT04:['detail','images','inquiry_topics','claim_reasons'],CT05:['detail','images'],
 CT06:['images','ad_recent','ad_previous'],CT07:['search_fields','inflow_metrics'],
 CT08:['gift_demand','options','capacity'],CT09:['options','option_sales'],CT10:['delivery','inventory'],
 CH01:['consent_audience','message_history','inventory','channels'],CH02:['capacity','inventory','channels'],
 CH03:['promotion','margin','inventory'],CH04:['sale_status','channels'],CH05:['inflow_metrics','channels'],
 CH06:['inquiry_topics','reply_settings'],CH07:['detail','goal','channels'],
 OP01:['delivery','delayed_orders'],OP02:['delivery','capacity','product_type'],OP03:['inventory','capacity','order_periods'],
 OP04:['sale_status','inventory','pause_reason'],OP05:['claim_reasons'],OP06:['season','inventory','margin'],
 OB01:['order_periods','ad_recent'],OB02:['goal'],OB03:['collection_quality'],
};
const UNCOLLECTED={
 ad_budget_state:['현재 광고그룹 예산·소진·같은 그룹의 다른 상품','검색광고 관리자 → 해당 광고그룹 예산·소재 목록'],
 ad_age:['광고 실제 시작일','검색광고 관리자 → 집행 이력 (상품 연결 확인일과 별개)'],
 keyword_metrics:['키워드별 비용·클릭·구매 성과','검색광고 관리자 → 동일 기간 키워드 보고서'],
 query_metrics:['검색어별 비용·클릭·구매 성과','검색광고 관리자 → 동일 기간 검색어 보고서'],
 query_relevance:['검색어·태그와 실제 상품의 관련성','검색어·태그 후보를 상품 원문과 대조'],
 keyword_age_brand:['키워드 등록일·브랜드 키워드 여부','검색광고 관리자 → 키워드 설정·이력'],
 ad_rank:['광고 노출 순위','검색광고 관리자 → 노출 순위 보고서'],
 ad_type:['광고 유형','검색광고 관리자 → 캠페인 유형'],
 device_metrics:['기기별 비용·전환 성과','검색광고 관리자 → PC·모바일 보고서'],
 hour_metrics:['요일·시간대별 비용·전환 성과','검색광고 관리자 → 요일·시간대 보고서'],
 ad_creative:['현재 광고 소재 문구·이미지','검색광고 관리자 → 해당 소재'],
 ad_extensions:['확장소재 등록 상태','검색광고 관리자 → 확장소재'],
 ad_status:['광고 집행·검수·중지 상태','검색광고 관리자 → 소재 상태·집행 이력'],
 images:['상품 이미지 안의 실제 안내','상품 상세·대표 이미지 직접 확인 (자동 OCR·의미 분석 미연결)'],
 review_benefits:['현재 리뷰 포인트 설정','스마트스토어센터 → 상품별 구매 혜택·리뷰 적립'],
 review_summary:['리뷰 수·후기 내용','스마트스토어센터 → 상품별 리뷰'],
 consent_audience:['메시지 수신 동의 고객 범위','스마트스토어센터 → 메시지 수신 대상'],
 benefit_rules:['현재 대상 고객 혜택','스마트스토어센터 → 고객 혜택'],
 basket_metrics:['복수 구매·동시 구매 집계','주문 항목을 원주문 단위로 집계 (고객 식별 정보 제외)'],
 inquiry_topics:['반복 문의 주제·발생 건수','스마트스토어센터 → 상품 문의 주제별 집계'],
 claim_reasons:['반품·교환 사유별 건수','스마트스토어센터 → 클레임 사유 집계'],
 inflow_metrics:['채널·비광고 유입 성과','스마트스토어센터 → 유입 채널 보고서'],
 gift_demand:['선물 구매 수요 근거','선물 옵션·주문 또는 판매자가 확인한 구매 목적 집계'],
 option_sales:['옵션별 판매 수량','상품 옵션 번호별 주문 집계'],
 channels:['운영할 채널·게시·전시 권한','판매자에게 사용 중인 채널과 변경 권한 확인'],
 message_history:['최근 메시지 발송 이력','스마트스토어센터 → 메시지 발송 내역'],
 reply_settings:['현재 FAQ·자동응답 설정','네이버 톡톡 → FAQ·자동응답'],
 delayed_orders:['발송 기한 초과 주문 집계','스마트스토어센터 → 발송 관리 집계'],
 pause_reason:['판매 중지 사유·재개 의사','판매자에게 중지 사유와 재개 시점 확인'],
 season:['상품 시즌·종료 일정','판매자가 확인한 시즌 일정·과거 시즌 판매 자료'],
};
export function decisionContext(record,detected,catalog){
 const p=record.product||{},s=pick(record.seller_conditions,SELLER_KEYS),facts={};
 // Whitelist primitives: free-form notes, customer records and credentials never enter.
 for(const [k,v] of Object.entries(s)){
  if(k==='available_actions')s[k]=Array.isArray(v)?v.filter(x=>typeof x==='string').slice(0,20).map(x=>x.slice(0,100)):null;
  else if(typeof v==='string')s[k]=v.slice(0,k==='goal'?500:100);
  else if(!['boolean','number'].includes(typeof v))delete s[k];
 }
 const source=`product:${p.product_id}:${p.collected_at||catalog.product_snapshot_at}`;
 const put=(id,label,value,origin=source,unit=null,period=null,status=null,check_at=null)=>facts[id]={id,label,status:status||(present(value)?'observed':'unknown'),value:value??null,unit,source:origin,collected_at:p.collected_at||catalog.product_snapshot_at||null,period,check_at};
 const detail=typeof p.detail_text==='string'?p.detail_text:null;
 const original=numeric(p.detail_text_original_length)??detail?.length??null;
 const partial=p.detail_text_status==='truncated'||original>DETAIL_LIMIT;
 const detailInfo={text:detail?.slice(0,DETAIL_LIMIT)??null,status:detail==null?'unknown':partial?'partial':p.detail_text_status==='missing'?'missing':'observed',stored_characters:original,sent_characters:detail?.slice(0,DETAIL_LIMIT).length??0,truncated:partial,image_text_read:false};
 put('title','현재 상품명',p.name);put('sale_status','등록 판매 상태',p.sale_status);
 put('registered_stock','API 등록 재고',numeric(p.stock_quantity),source,'개');
 put('detail','수집된 상세 텍스트',detailInfo,source,null,null,detailInfo.status,'상품 상세 텍스트·이미지 대조');
 put('tags','등록 판매자 태그',Array.isArray(p.seo?.sellerTags)?p.seo.sellerTags.map(x=>typeof x==='object'?pick(x,['text','code']):x).slice(0,100):null);
 put('search_fields','등록 카테고리·속성',p.search_fields?pick(p.search_fields,['category_id','category_name','brand','manufacturer','model_name','attributes','category','brandName','manufacturerName','modelName']):null);
 if(facts.search_fields.value&&Object.keys(facts.search_fields.value).length===0){facts.search_fields.status='unknown';facts.search_fields.value=null;}
 const opts=p.options,rows=opts?.optionCombinations;
 put('options','등록 옵션',opts?{group_names:opts.optionCombinationGroupNames??null,combinations:Array.isArray(rows)?rows.slice(0,100).map(x=>pick(x,['optionName1','optionName2','optionName3','stockQuantity','price','usable'])):null,combination_count:rows?.length??null,truncated:(rows?.length||0)>100}:null);
 if(facts.options.value?.truncated)facts.options.status='partial';
 for(const [key,label] of Object.entries(LABELS)){put('seller.'+key,label,s[key],'product_seller_state:'+p.product_id,UNITS[key]||null,null,null,'판매자 운영 조건 확인');facts['seller.'+key].collected_at=record.seller_conditions_recorded_at??null;}
 for(const [id,key] of Object.entries({goal:present(s.goal)?'goal':'marketing_goal',budget_flex:'ad_budget_flexibility',margin:'margin_level',inventory:'inventory_status',capacity:'fulfillment_capacity',promotion:'promotion_active',product_type:'product_type'})){
  facts[id]={...facts['seller.'+key],id};
 }
 // Actual seller stock and production limits also count; registered stock alone does not.
 if(!present(facts.inventory.value)&&present(s.inventory_quantity))facts.inventory={...facts['seller.inventory_quantity'],id:'inventory'};
 if(!present(facts.capacity.value)&&present(s.additional_weekly_capacity))facts.capacity={...facts['seller.additional_weekly_capacity'],id:'capacity'};
 put('order_periods','기간별 최초 주문 수량',detected.periods,'orders:'+p.product_id,'개',record.periods??null,null,'수집 기간·날짜 누락 확인');
 put('sales_forecast','Prophet 주간성 단순화 예측',detected.forecast?.status==='ready'?detected.forecast:null,detected.forecast?.evidence_ref||'forecast:'+catalog.snapshot_id,'개',detected.forecast?.retrospective?{start:detected.forecast.retrospective.start,end:detected.forecast.retrospective.end}:null,null,'예측 기준일·스냅샷·상품·일별 예측 구간 확인');
 put('ad_recent','최근 14일 검증 광고 성과',detected.advertising.recent,'advertising:'+p.product_id,'비용 KRW / 클릭 회 / 구매 건 / ROAS 배', {start:day(catalog.sales_period_end,13),end:catalog.sales_period_end,days:14},null,'광고 연결·기간별 수집 상태 확인');
 put('ad_previous','이전 14일 검증 광고 성과',detected.advertising.previous,'advertising:'+p.product_id,'비용 KRW / 클릭 회 / 구매 건 / ROAS 배',{start:day(catalog.sales_period_end,27),end:day(catalog.sales_period_end,14),days:14});
 for(const id of ['ad_recent','ad_previous'])facts[id].collected_at=record.advertising?.available_at??null;
 if(Object.values(detected.periods).some(x=>x.before==null||x.recent==null))facts.order_periods.status='partial';
 put('collection_quality','수집·상품 연결 점검',{cases:detected.cases.filter(x=>['I03','I04'].includes(x.id)).map(x=>({id:x.id,reason:x.reason})),ad_status:record.advertising?.status??'unknown',detail_status:detailInfo.status},'collector_snapshot:'+catalog.snapshot_id);
 // Capabilities not wired into this collector stay unavailable, rather than inferring them
 // from aggregate cost, titles, order status or raw link dates.
 for(const [id,[label,check_at]] of Object.entries(UNCOLLECTED))put(id,label,null,'not_collected',null,null,'not_collected',check_at);
 // Source inventory remains visible even before its detailed decision adapter is wired.
 // Do not leak raw inquiry text/order IDs or confuse a captured file with usable facts.
 const sd=record.source_details,valid=sd?.schema_version==='cmo.source-details.v1'&&String(sd.product_id)===String(p.product_id)&&sd.snapshot_id===catalog.snapshot_id;
 const availability=Object.fromEntries(SOURCES.map(key=>{const d=valid?sd.diagnostics?.[key]:null;return [key,{status:d?.status??'unavailable',reason:d?(d.reason??null):(valid?'not_collected':'no_matching_product_snapshot'),period:valid?sd.period:null,decision_adapter:['product_benefits','ad_current_settings'].includes(key)?'connected':'not_connected',scope:d?.scope??d?.interpretation??null}];}));
 const sourceFacts={query_metrics:'search_terms',keyword_metrics:'keyword_performance',inquiry_topics:'customer_inquiries',claim_reasons:'claim_reason_codes',device_metrics:'ad_segment_performance',hour_metrics:'ad_segment_performance',option_sales:'ordered_options',inflow_metrics:'order_inflow'};
 for(const [id,key] of Object.entries(sourceFacts)){const a=availability[key];facts[id].source='source_details.diagnostics.'+key;facts[id].source_status=a.status;facts[id].reason=a.reason; if(['available','partial'].includes(a.status)) {facts[id].status='unknown';facts[id].reason='captured_but_decision_adapter_not_connected';}}
 const benefits=pick(p.customer_benefits,['reviewPointPolicy','purchasePointPolicy','multiPurchaseDiscountPolicy','specialDiscountPolicies','discountMethod']);
 if(Object.hasOwn(benefits,'reviewPointPolicy'))put('review_benefits','현재 리뷰 적립 설정',benefits.reviewPointPolicy,source);
 const settings=valid?sd.diagnostics?.ad_current_settings:null;
 if(settings&&['available','partial'].includes(settings.status)){
  const value={adgroups:(settings.adgroups||[]).map(x=>pick(x,['adgroupType','status','statusReason','userLock','bidAmt','dailyBudget','useDailyBudget'])),campaigns:(settings.campaigns||[]).map(x=>pick(x,['campaignTp','status','statusReason','userLock','dailyBudget','useDailyBudget'])),scope:'현재 광고 설정. 과거 집행 기간의 설정 이력·같은 그룹의 다른 상품은 미확인'};
  put('ad_budget_state','현재 광고 예산·상태 설정',value,'source_details.diagnostics.ad_current_settings',null,sd.period,'partial','현재 광고그룹의 다른 상품·예산 변경 영향 확인');
 }
 const delivery=pick(p.delivery_info,['deliveryType','deliveryAttributeType','deliveryBundleGroupUsable','installationFee']);
 if(s.lead_time_days!=null)delivery.seller_lead_time_days=s.lead_time_days;
 put('delivery','제작·배송 조건',Object.keys(delivery).length?delivery:null,source,null,null,null,'상품 배송 설정·판매자 제작 조건');
 put('tag_dictionary','제한 태그 조회 결과',p.seo?.restricted_tag_checks??null,source,null,null,null,'네이버 태그 사전·제한 태그 조회');
 return {version:CONTEXT_VERSION,product:{product_id:p.product_id,name:p.name,price:numeric(p.price),sale_status:p.sale_status,detail:detailInfo,options:facts.options.value,search_fields:facts.search_fields.value,tags:facts.tags.value,registered_stock:facts.registered_stock.value,benefits},seller_conditions:s,facts,source_availability:availability,order_analysis:pick(record.orders,['initial_quantity','initial_payment_amount','remaining_quantity','remaining_payment_amount','product_order_count','recent_short_initial_quantity','large_order']),ad_link:{status:record.advertising?.status??'unknown',available_at:record.advertising?.available_at??null,scope:record.advertising?.scope??null,items:(record.advertising?.items||[]).map(x=>pick(x,['product_id','valid_from','valid_to','verification']))},source:{snapshot_id:catalog.snapshot_id,product_collected_at:p.collected_at??null,seller_conditions_recorded_at:record.seller_conditions_recorded_at??null,periods:record.periods??null},limitations:['이미지 안의 글자·의미는 읽지 않음','광고 전환 집계와 전체 상품 주문은 귀속 범위가 다름','등록 재고는 실제 제작·공급 여력과 다름','상품-광고 연결 유효 시작일은 광고 실제 시작일이 아님']};
}
const ACTION_PERMISSION={AD01:'ad_increase',AD02:'ad_decrease',AD03:'ad_increase',AD04:'ad_decrease',AD13:'ad_increase',PR01:'discount',PR02:'discount',PR03:'discount',PR04:'discount',PR07:'price',PR09:'price',CT01:'title_thumbnail',CT02:'title_thumbnail',CT04:'detail',CT05:'detail',CT06:'title_thumbnail',CT10:'detail'};
export function qualifyAction(action,context){
 let ids=ACTION_REQUIREMENTS[action.id];if(!ids)throw Error('UNDEFINED_ACTION_REQUIREMENTS:'+action.id);
 if(action.id==='OB01'&&context.facts.ad_recent.value?.cost>0)ids=[...ids,'budget_flex'];
 const required=ids.map(id=>context.facts[id]),missing=required.filter(x=>x.status!=='observed');
 const seller=context.seller_conditions,permission=ACTION_PERMISSION[action.id],blocked=[];
 if(permission&&Array.isArray(seller.available_actions)&&!seller.available_actions.includes(permission))blocked.push('판매자가 허용한 변경 범위에 없음');
 if(['AD01','AD03','AD13'].includes(action.id)&&['maintain','none'].includes(seller.ad_budget_flexibility))blocked.push('판매자 조건상 추가 광고비 사용 불가');
 if(['AD01','AD03','AD13','CH02'].includes(action.id)&&(seller.fulfillment_capacity==='at_limit'||['low','nearly_out'].includes(seller.inventory_status)))blocked.push('판매자 확인 재고·생산 여력 부족');
 const state=blocked.length?'blocked':missing.length?'needs_data':'review_ready';
 const readiness={status:state,required_fact_ids:ids,observed_count:required.length-missing.length,total:required.length,missing_fact_ids:missing.map(x=>x.id),blocked_reasons:blocked};
 // No application instructions survive when their prerequisite data is unavailable.
 const conditional_action={id:action.id,name:action.name,what:action.what,target:action.execution_target_description,follow_up:action.follow_up??null};
 return {...action,readiness,required_facts:required,task_kind:state==='needs_data'?'data_check':state==='blocked'?'blocked':'action_review',conditional_action,
  ...(state==='needs_data'?{steps:missing.map(x=>`${x.check_at||'판매자·수집 자료'}에서 ${x.label} 확인 → 근거가 맞으면 ‘${action.name}’ 검토, 다르면 변경 보류.`),execution_target_description:[...new Set(missing.map(x=>x.check_at||'판매자·수집 자료'))].join(' / '),conditions:missing.map(x=>x.label+' 미확인'),status:'needs_data',follow_up:{description:'누락 자료의 값·기준 기간·출처를 확인한 뒤 변경 여부 결정. 변경 검토 시 확인할 지표: '+(action.follow_up?.description||action.follow_up_description||'조건 확인 후 성과 지표 설정'),after_days:null}}:{}),
 };
}
