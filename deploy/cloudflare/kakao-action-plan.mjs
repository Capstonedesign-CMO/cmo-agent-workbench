import {ACTION_CATALOG} from './generated/action-catalog-v05.mjs';
import {ownerMeasurement} from './chat-pilot.mjs';
const checks={
 AD02:'하루예산을 줄이기 전에 실제 집행 기간, 현재 예산과 같은 광고그룹의 다른 상품부터 확인해 주세요.',
 AD04:'입찰가를 낮추기 전에 키워드별 비용·구매와 노출 순위를 확인해 주세요.',
 AD05:'제외할 검색어를 정하기 전에 검색어별 비용·클릭·구매와 상품 관련성을 확인해 주세요.',
 AD07:'중지할 키워드를 정하기 전에 키워드별 비용·구매와 등록 기간을 확인해 주세요.',
 CT04:'상세페이지에 보완할 정보가 있는지, 같은 주제의 문의나 반품이 있었는지 확인해 주세요.',
 CT05:'상품 정보가 이미지에만 있는지, 읽을 수 있는 텍스트 설명도 있는지 확인해 주세요.',
};
const changes={
 AD01:['예산이 소진된 날과 재고를 확인한 뒤, 감당할 수 있는 범위에서 하루예산을 조정해 주세요.','어느 광고의 하루예산을 얼마에서 얼마로 바꿨는지 알려주세요.'],
 AD02:['구매와 광고비를 확인하고, 줄일 광고의 하루예산을 조정해 주세요.','어느 광고의 하루예산을 얼마에서 얼마로 바꿨는지 알려주세요.'],
 AD03:['수익성과 클릭당 비용을 확인한 뒤 해당 입찰가를 조정해 주세요.','광고그룹·키워드와 변경 전후 입찰가를 알려주세요.'],
 AD04:['클릭당 비용과 노출을 확인한 뒤 해당 입찰가를 조정해 주세요.','광고그룹·키워드와 변경 전후 입찰가를 알려주세요.'],
 AD05:['검색어별 비용·구매를 보고 상품과 무관한 검색어만 제외해 주세요.','제외한 검색어와 적용한 광고그룹을 알려주세요.'],
 AD07:['키워드별 비용·구매를 확인하고, 비효율이 확인된 키워드를 중지해 주세요.','중지한 키워드와 광고그룹을 알려주세요.'],
 AD11:['소재와 연결 상품을 확인하고, 상품의 강점이 드러나도록 문구나 대표이미지를 수정해 주세요.','수정한 광고와 문구·이미지의 변경 내용을 알려주세요.'],
 CT01:['실제 상품을 설명하는 핵심 검색어를 상품명에 반영해 주세요.','추가한 검색어와 변경 전후 상품명을 알려주세요.'],
 CT02:['중복·홍보성 표현을 덜고 상품 종류와 핵심 특징을 알아보기 쉽게 정리해 주세요.','변경 전후 상품명과 정리한 표현을 알려주세요.'],
 CT03:['실제 상품과 관련된 태그인지 확인하고 누락·중복 태그를 정리해 주세요.','추가하거나 뺀 태그를 알려주세요.'],
 CT04:['현재 설명에서 빠졌다고 확인한 구매 정보를 상세페이지에 보완해 주세요.','보완한 정보와 변경한 상세페이지 부분을 알려주세요.'],
 CT06:['대표이미지에서 상품과 핵심 특징을 알아보기 쉬운지 확인하고 이미지를 바꿔 주세요.','바꾼 대표이미지와 변경 이유를 알려주세요.'],
 OP03:['판매 가능한 실제 재고와 입고일을 확인한 뒤 재고 정보를 갱신해 주세요.','실제 재입고 수량과 판매 가능해진 날짜를 알려주세요.'],
 OP04:['재고·배송 가능 여부를 확인한 뒤 판매 상태를 재개해 주세요.','판매를 재개한 날짜와 함께 바꾼 설정을 알려주세요.'],
};
// Seller-facing MVP: proposal logging does not establish execution or an outcome.
export function proposalFollowup(action){
 const id=action.id,measure=ownerMeasurement(id);
 let detail;
 if(id.startsWith('OB')||['AD14','OP05'].includes(id))detail='관련 자료와 판매·광고 운영 상태를 살펴보고, 다음에 검토할 작업의 근거로 삼을 항목이에요. 자료를 확인한 것만으로 매출 개선 성과를 판단하지 않아요.';
 else if(['CT01','CT03','CT07'].includes(id))detail='상품 정보 변경과 이후 주문·광고 지표의 변화를 살펴볼 작업이에요. 검색어별 자연검색 방문 수는 현재 자동 수집하지 않아요.';
 else if(measure.ad){
  const metrics=measure.ctr?'광고 클릭률·노출·클릭·구매':measure.cpc?'클릭당 광고비·노출·구매·ROAS':'광고비·클릭·구매·ROAS';
  detail=`이 작업 후 살펴볼 지표는 ${metrics}예요.${measure.manual?' 검색어·기기·시간대별 세부 효과는 별도 확인이 필요해요.':''}`;
 }else detail='상품 주문 수량과 판매 상태의 변화를 살펴볼 작업이에요. 문의·반품 등 수집되지 않은 세부 효과는 별도 확인이 필요해요.';
 return `${detail}\n\n추천 내용과 당시 자료는 크모가 자동으로 보관해요. 적용 여부를 따로 입력하지 않으셔도 돼요. 실제 변경 여부와 성과는 제안 기록과 구분해 확인해요.`;
}
export function sellerActionPlan(action,canApply){
 const catalog=ACTION_CATALOG.actions.find(a=>a.id===action.id)||action;
 const measure=ownerMeasurement(action.id);
 const configured=changes[action.id];
 const where=(catalog.execution_target_description||action.execution_target_description||'작업 방법의 관리자 화면').replace('캐페인','캠페인');
 const what=canApply?(configured?.[0]||`${where}에서 ${catalog.name||action.name} 작업을 검토해 주세요.`):
  checks[action.id]||action.steps?.[0]||'먼저 작업에 필요한 자료와 적용 조건을 확인해 주세요.';
 return {version:'seller-action-plan.1',what,where,record:configured?.[1]||`${where}에서 실제로 변경한 내용과 변경 전후 값을 알려주세요.`,
  expected:catalog.follow_up_description||measure.detail,
  tracking:canApply?`바꾼 내용과 적용일을 남기면, ${measure.detail} 적용 당일을 제외한 전후 7일을 먼저 비교해요.${measure.manual?' 세부 지표는 관리자 화면에서 확인한 내용도 함께 남겨 주세요.':''}`:
   `지금은 변경 전 확인 단계예요. 확인한 내용을 남겨 주세요. 조건이 확인되기 전에는 설정 변경을 권하지 않아요.\n${!action.id.startsWith('OB')&&!['AD14','OP05'].includes(action.id)?'이미 직접 변경했다면 내용과 적용일을 기록해 전후를 비교할 수 있어요.\n':''}변경을 검토할 때 확인할 지표: ${measure.detail}`};
}
