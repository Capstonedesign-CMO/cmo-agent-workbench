// Semantic operations, not free-form instructions. Only the compiler renders copy.
export const CATALOG_VERSION = 'action-parts.v1';
export const OPERATORS = Object.freeze([
  {id:'title', label:'상품명 표현 정리', operation:'COMPOSE_PRODUCT_NAME', target:'/product/name', needs:['use','maker','brand','gift'], group:'identity', order:10,
   rationale:'확인된 용도·작가·선물 맥락을 한 상품명으로 정리. 검색 순위 개선을 보장하는 규칙은 아님.', completion:'판매자가 상품명 변경 전후와 옵션 연결을 확인'},
  {id:'seo', label:'페이지 설명의 용도 일치', operation:'COMPOSE_META_DESCRIPTION', target:'/product/seo/metaDescription', needs:['use','maker','options'], group:'identity', order:20,
   rationale:'현재 페이지 설명의 탁상용·스탠드 표현과 본상품의 차량용 설명을 비교. 전환 감소 원인으로 확정하지 않음.', completion:'페이지 설명이 선택 상품의 용도·옵션과 일치하는지 확인'},
  {id:'intro', label:'본문 소개 문단 정리', operation:'REPLACE_EXACT_PARAGRAPH', target:'/product/detail_text', needs:['use','maker'], group:'detail', order:30,
   rationale:'사용 위치와 제작자를 한 문단으로 설명. 원문에 있는 정보를 정리하며, 첫 화면 누락을 가정하지 않음.', completion:'지정 문단 교체 후 원문 이미지·이벤트 안내가 유지되는지 확인'},
  {id:'specs', label:'옵션·소재·크기 묶기', operation:'FORMAT_SOURCE_SPEC_BLOCK', target:'/product/detail_text', needs:['options','materials','size','variation'], group:'detail', order:40,
   rationale:'옵션과 크기를 비교할 수 있게 기존 문구를 묶음. 수작업 오차·줄길이·부속 소재 안내를 보존.', completion:'두 옵션의 크기·단위·줄길이·오차 안내가 원문과 같은지 확인'}
]);

// These references explain the planning design, not empirical marketing uplift.
export const DESIGN_REFERENCES = [
  {title:'SHOP2 — 선행 조건과 하위 작업 분해', url:'https://ipc02.icaps-conference.org/SHOP.html', role:'작업 분해·의존 관계 설계 참고'},
  {title:'LLM-Modulo — 후보와 외부 검사 분리', url:'https://arxiv.org/abs/2402.01817', role:'판단 엔진과 코드 검사 분리 참고'}
];
