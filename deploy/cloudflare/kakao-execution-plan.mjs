// Compile a selected catalog Action into an evidence-bound seller task.
// No new action selection, invented settings, external writes or model calls.
const fmt=n=>Number(n).toLocaleString('ko-KR',{maximumFractionDigits:1});
const short=(v,n)=>Array.from(String(v||'')).slice(0,n).join('');
const shift=(day,days)=>new Date(Date.parse(day+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
export const sellerProductLabel=name=>{
 const tail=name.match(/심상무\s+([^/]{1,12})$/)?.[1];
 const cross=name.match(/심상무\s+([^/]{1,16}?십자가)/)?.[1];
 return tail?`심상무 ${tail.trim()}`:cross||short(name,28);
};
const titleName=sellerProductLabel;
export const adBudgetTaskTitle=name=>`${short(titleName(name),20)} 광고 유지·감액 점검`;
export function selectedActionProof(product,action){
 const s=product.selector;
 if(!s||!s.action_ids?.includes(action.id))return null;
 if(s.method==='jev_score'&&s.model_called&&['jev-1.13','jev-1.13.0'].includes(s.model)&&Number.isFinite(s.scores?.[action.id])&&s.scores[action.id]>=2)
  return {method:s.method,model:s.model,model_called:true,cache_key:s.cache_key,snapshot_id:s.snapshot_id,action_id:action.id,score:s.scores[action.id]};
 if(s.method==='single_candidate'&&!s.model_called&&s.candidate_ids?.length===1&&s.candidate_ids[0]===action.id)
  return {method:s.method,model:null,model_called:false,action_id:action.id};
 return null;
}
export function buildExecutionPlan(product,action,overview){
 const proof=selectedActionProof(product,action);
 if(!proof||action.readiness?.status==='blocked'||product.selector.snapshot_id&&product.selector.snapshot_id!==overview.snapshot.id)return null;
 const id=String(product.product_id),end=overview.snapshot.end;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(end)||!id)return null;
 const ad=product.ad_period?.recent,previous=product.ad_period?.previous;
 const context=product.comparison_context||{},facts=context.facts||{};
 const missing=(action.readiness?.required_fact_ids||[]).filter(k=>facts[k]?.status!=='observed');
 const location=action.execution_target_description||'상품에 연결된 관리자 화면';
 const advertising=action.id.startsWith('AD')||action.id==='OB03';
 let title,steps,watch,limit;
 const targetStep=`아래 상품번호와 연결된 광고 소재를 찾으세요.\n상품번호\n${id}`;
 switch(action.id){
  case 'AD02':
   title=adBudgetTaskTitle(product.name);
   steps=[`쇼핑검색에서 ${targetStep}`,'소속 광고그룹의 하루예산과 함께 묶인 다른 상품을 확인하세요.','집행 이력에서 실제 광고 시작일을 확인하세요. 확인 전에는 예산을 유지하세요.'];
   watch='광고비가 줄어도 구매가 함께 줄지 않는지 살펴볼 작업이에요.';
   limit='현재 하루예산·집행 기간이 확인되지 않아 감액 금액은 정하지 않았어요.';break;
  case 'OB03':
   title='광고 보고서의 상품·조회 기간 맞추기';
   steps=[`쇼핑검색에서 ${targetStep}`,`보고서 기간을 ${shift(end,-13)}~${end}로 맞추세요.`,'이전 기간도 같은 상품으로 조회되는지 확인하세요. 연결 전 날짜를 0건으로 보지 마세요.'];
   watch='연결이 확인된 같은 기간의 광고비·구매로 효율을 비교할 수 있어요.';
   limit='자료 연결 점검이며 광고 설정을 바꾸는 작업은 아니에요.';break;
  case 'AD05':
   title='비용이 든 검색어와 상품의 관련성 확인';
   steps=[`검색어 보고서에서 연결 소재를 선택하세요.\n상품번호\n${id}`,`기간을 ${shift(end,-13)}~${end}로 맞추고 비용이 큰 검색어부터 보세요.`,'구매 0건만으로 제외하지 말고, 실제 상품과 무관한 검색어인지 확인하세요.'];
   watch='상품과 무관한 검색어에 쓰인 비용과 이후 구매를 살펴볼 작업이에요.';
   limit='검색어별 자료가 없어 제외할 검색어를 임의로 지정하지 않았어요.';break;
  case 'AD07':case 'AD04':case 'AD03':
   title='키워드별 비용·구매와 집행 상태 확인';
   steps=[`쇼핑검색에서 ${targetStep}`,'연결된 키워드의 비용·구매·노출 위치를 같은 기간으로 비교하세요.','브랜드명과 새 키워드를 따로 구분하세요. 확인 전에는 입찰가·집행 상태를 유지하세요.'];
   watch='클릭당 비용·노출·구매가 함께 어떻게 달라지는지 볼 작업이에요.';
   limit='키워드별 근거가 없어 중지할 키워드나 변경 입찰가는 정하지 않았어요.';break;
  case 'AD14':
   title='상품에 연결된 광고의 집행 상태 확인';
   steps=[`쇼핑검색에서 ${targetStep}`,'소재의 집행·중지·검토 상태와 표시된 사유를 확인하세요.','집행 이력의 시작일과 현재 조회 기간이 겹치는지 확인하세요.'];
   watch='광고 상태와 노출·클릭 수를 함께 살펴볼 작업이에요.';
   limit='광고 상태가 미확인이므로 재개나 중지를 바로 권하지 않아요.';break;
  case 'CT04':case 'CT05':
   title=action.id==='CT05'?'상세페이지의 이미지·글 설명 비교':'상세페이지에서 빠진 구매 정보 확인';
   steps=[`상품 조회/수정에서 아래 상품을 여세요.\n상품번호\n${id}`,'상세설명의 크기·소재·옵션 안내가 이미지에만 있는지 글 설명과 비교하세요.','실제로 빠진 정보만 상품 사실에 맞게 보완하세요. 이미 있는 설명은 반복하지 마세요.'];
   watch='정보 보완 후 상품 주문과 광고 클릭 대비 구매 변화를 살펴볼 작업이에요.';
   limit='이미지 속 설명은 아직 분석하지 않아 정보 누락을 확정하지 않았어요.';break;
  case 'AD11':case 'CT06':
   title='현재 상품 사진·광고 문구의 전달력 확인';
   steps=[advertising?`쇼핑검색에서 ${targetStep}`:`상품 조회/수정에서 아래 상품을 여세요.\n상품번호\n${id}`,'현재 사진에서 제품 전체와 실제 특징이 잘 보이는지 확인하세요.','상품 사실과 맞지 않거나 알아보기 어려운 부분만 수정 대상으로 정하세요.'];
   watch='광고 클릭률과 클릭 이후 구매를 함께 살펴볼 작업이에요.';
   limit='사진의 문제를 아직 확인하지 않아 특정 이미지 교체를 확정하지 않았어요.';break;
  case 'OB02':
   title='주문 변화와 겹친 판매·광고 변경 확인';
   steps=[`아래 상품의 판매 상태와 품절 이력을 확인하세요.\n상품번호\n${id}`,'최근 상품 정보·가격·광고 설정의 변경이 주문 변화 시점과 겹치는지 보세요.','겹친 변경이 없다면 그 항목을 원인으로 단정하지 말고 다음 자료를 살펴보세요.'];
   watch='품절·설정 변경과 주문 변화의 시점이 겹치는지 확인할 작업이에요.';
   limit='변화의 원인을 확정하는 작업은 아니에요.';break;
  case 'OB01':
   title='현재 주문·광고 수치를 기준으로 보관';
   steps=[`자료 기준일 ${end}의 상품 주문과 광고 수치를 살펴보세요.`,'당장 변경할 근거가 없다면 설정을 유지하고 다음 같은 길이의 기간과 비교하세요.'];
   watch='다음 수집 기간의 주문·광고비·구매 변화를 볼 작업이에요.';
   limit='관찰 제안이며 판매 증가를 보장하거나 자동으로 설정을 바꾸지 않아요.';break;
  default:
   title=`${action.name}에 필요한 조건 확인`;
   steps=[`${location}에서 아래 상품의 설정을 여세요.\n상품번호\n${id}`,...((action.check_steps||[]).filter(s=>typeof s==='string').slice(0,2))];
   if(steps.length===1)steps.push('안내된 적용 조건과 실제 상품 상태가 맞는지 확인한 뒤 변경을 검토하세요.');
   watch='변경 대상과 관련된 주문·광고 지표를 함께 살펴볼 작업이에요.';
   limit='변경값을 정할 근거가 없는 항목은 현재 값을 유지하세요.';
 }
 const reasons=[];
 if(ad&&[ad.cost,ad.clicks,ad.purchase_conversions].every(Number.isFinite))reasons.push(`[최근 14일 광고]\n광고비 [${fmt(ad.cost)}원]\n클릭 [${fmt(ad.clicks)}회]\n광고 구매 [${fmt(ad.purchase_conversions)}건]`);
 else if(product.primary?.reason)reasons.push(product.primary.reason);
 if(previous&&ad&&Number.isFinite(previous.cvr)&&Number.isFinite(ad.cvr)&&previous.cvr!==ad.cvr)reasons.push(`광고 클릭 대비 구매율\n${fmt(previous.cvr*100)}% → ${fmt(ad.cvr*100)}%`);
 const plan={version:'seller-execution.2',snapshot_id:overview.snapshot.id,source_end:end,product_id:id,action_id:action.id,task_kind:action.task_kind,
  mode:'check',title,product_name:product.name,product_label:titleName(product.name),reason:reasons.join('\n'),steps,where:advertising?'네이버 광고주센터 → 쇼핑검색 → 상품에 연결된 소재·광고그룹':'스마트스토어센터 → 상품관리 → 상품 조회/수정',
  open_url:advertising?'https://searchad.naver.com/':'https://sell.smartstore.naver.com/',watch,limit,missing_fact_ids:missing,
  selection:proof,evidence_refs:[...new Set([...(product.primary?.evidence_refs||[]),...(action.evidence_refs||[])])],
  baseline:{order_metrics:product.metrics||null,advertising:product.ad_period||null,periods:overview.periods||null},requires_seller_record:false,store_write:false};
 if(action.id==='AD02'){
  plan.decision_branches=[
   {question:'다른 상품과 같은 광고그룹인가요?',rules:['다른 상품도 있음 → 그룹 전체 감액 보류','이 상품만 있음 → 다음 항목 확인']},
   {question:'집행 이력·구매 추적은 정상인가요?',rules:['새 광고·집계 미완료 → 유지하며 자료 확인','추적 정상·집계 기간 경과 후에도 구매 0 → 예산 여력을 확인한 뒤 감액 검토']},
  ];
  plan.decision_scope='사전 확인 후 감액 검토. 단독 광고·3일 경과만으로 중지하지 않음.';
  plan.guidance_sources=['https://ads.naver.com/help/faq/1215','https://ads.naver.com/help/faq/1311'];
 }
 plan.mobile_text=executionMobileText(plan);
 validateExecutionPlan(plan,product,action,overview);return plan;
}
export function executionMobileText(plan){
 const parts=plan.decision_branches?.length?[`상품번호\n${plan.product_id}`,...plan.decision_branches.map((b,i)=>`[확인 ${i+1}] ${b.question}\n${b.rules.join('\n')}`),'조건을 확인하기 전에는 예산을 유지하세요.']:
  [...plan.steps.map((s,i)=>`${i+1}. ${s}`),plan.limit];
 parts.push(`이후 볼 변화\n${plan.watch}`,'추천은 자동으로 보관해요.');
 const text=parts.join('\n\n');
 if(text.length>340)return [...parts.slice(0,parts.length-2),'상세 순서·판단 기준은 ‘작업 순서 자세히’에서 볼 수 있어요.'].join('\n\n');
 return text;
}
export function validateExecutionPlan(plan,product,action,overview){
 if(plan.product_id!==String(product.product_id)||plan.action_id!==action.id||plan.snapshot_id!==overview.snapshot.id||plan.task_kind!==action.task_kind||!selectedActionProof(product,action))throw Error('EXECUTION_BINDING_MISMATCH');
 if(plan.mode!=='check'||plan.requires_seller_record!==false||plan.store_write!==false)throw Error('EXECUTION_SCOPE_INVALID');
 if(plan.steps.length<2||plan.steps.length>4||plan.steps.some(s=>typeof s!=='string'||s.length>180))throw Error('EXECUTION_STEPS_INVALID');
 if(!['https://searchad.naver.com/','https://sell.smartstore.naver.com/'].includes(plan.open_url))throw Error('EXECUTION_DESTINATION_INVALID');
 if(typeof plan.mobile_text!=='string'||plan.mobile_text.length>340)throw Error('EXECUTION_TEXT_TOO_LONG');
 return plan;
}
export function dailyStoreSummary(overview,today,execution){
 const end=overview.snapshot.end,lines=[],s=overview.store_summary||{},q=s.orders_28d;
 if(q&&[q.previous,q.recent].every(Number.isFinite))lines.push(`[최근 28일 주문]\n이전 ${fmt(q.previous)}개 → 최근 ${fmt(q.recent)}개\n[${fmt(Math.abs(q.recent-q.previous))}개 ${q.recent===q.previous?'변화 없음':q.recent>q.previous?'증가':'감소'}]`);
 if(s.biggest_gain)lines.push(`늘어난 상품 · ${titleName(s.biggest_gain.name)}\n${fmt(s.biggest_gain.previous)}개 → ${fmt(s.biggest_gain.recent)}개`);
 const d=s.order_change?.biggest_declines?.[0];if(d)lines.push(`줄어든 상품 · ${titleName(d.name)}\n${fmt(d.previous)}개 → ${fmt(d.recent)}개`);
 if(q?.covered_products<overview.compared_products)lines.push(`두 기간을 확인한 ${q.covered_products}/${overview.compared_products}개 상품 기준`);
 if(!lines.length)lines.push('가게 전체 변화를 비교할 자료를 확인하고 있어요.');
 if(execution){
  const recent=execution.baseline?.advertising?.recent;
  const why=recent?.cost>0&&recent.purchase_conversions===0?'광고비가 나갔지만 광고 구매가 없어 먼저 점검해요.':'현재 관측과 선택 근거를 바탕으로 먼저 점검할 상품이에요.';
  lines.push(`[오늘 먼저 볼 상품]\n${execution.product_label}\n${why}`);
 }
 lines.push(`자료 기준 ${end}${end<shift(today,-1)?' · 최신 수집 전 자료':''}`);
 return {title:end===shift(today,-1)?'어제까지의 가게 변화':'가게 변화 · '+end+' 기준',description:lines.join('\n\n')};
}
