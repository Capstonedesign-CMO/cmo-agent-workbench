import {selectedStyle} from './content-style.mjs';
export const EDITORIAL_DIMENSIONS=['seller_voice','buyer_decision_help','selective_detail'];
export function editorialRules(input,policy){return selectedStyle(input,policy)?.editorial||null;}
export function editorialGuidance(input,policy){
 const rules=editorialRules(input,policy);if(!rules)return '';
 return '\n판매자 문안 편집 계약:\n'+JSON.stringify(rules)+'\n사양을 문장으로 풀어 나열하는 것만으로는 편집이 아닙니다. 먼저 원문에 실제로 있는 선택 기준을 고르고, 독자가 무엇을 비교하거나 확인해야 하는지 설명하세요. 편집 지침의 예시 문장을 복사하지 마세요. 판매자 화자는 담백한 안내 말투이며, 실제로 판매자가 제공하지 않은 제작 경험·개인 일화·고객 질문·인기·후기를 꾸미면 안 됩니다. 특정 색·옵션을 임의로 더 좋다고 추천하지 말고 확인된 차이를 설명합니다. 전체 상품명·작가 소개·모든 규격을 반복하지 않습니다. 정보가 없으면 일반적인 선택 조언을 구체적인 사실처럼 만들지 않습니다.';
}
export function editorialChecks(output,input,policy,issue){
 const r=editorialRules(input,policy);if(!r)return;
 const opening=output.body.split(/\n\s*\n/)[0]||'',norm=s=>s.normalize('NFKC').replace(/\s/g,'');
 for(const phrase of r.banned_openings)if(norm(opening).includes(norm(phrase)))issue('CONTENT_EDITORIAL','/body','상투적인 도입을 실제 상품의 선택 기준으로 다시 쓰세요: '+phrase);
 for(const phrase of r.banned_register||[])if(norm(output.body).includes(norm(phrase)))issue('CONTENT_EDITORIAL','/body','카탈로그 문구 대신 판매자가 고르는 기준을 설명하는 쉬운 문장으로 바꾸세요: '+phrase);
 // Brief announcements need no filler paragraphs; longer descriptions need a
 // visible split between the item, the choice and the next action.
 if(r.min_paragraphs&&output.body.replace(/https?:\/\/\S+/g,'').length>150&&output.body.trim().split(/\n\s*\n/).length<r.min_paragraphs)issue('CONTENT_EDITORIAL','/body','상품 소개·선택 차이·확인할 내용을 짧은 문단으로 나누세요');
 if(Array.from(output.title).length>r.title_max_chars)issue('CONTENT_EDITORIAL','/title','키워드를 나열하지 말고 상품 유형과 선택 기준으로 짧게 제목을 쓰세요');
 if(Array.from(output.body).length>r.body_max_chars)issue('CONTENT_EDITORIAL','/body','이 채널에서는 구매 판단에 필요한 특징과 선택 조건만 남기세요. 과도한 브랜드 소개·사양 나열을 줄이세요');
}
export function editorialReview(r){
 if(EDITORIAL_DIMENSIONS.some(k=>typeof r[k]!=='boolean'))throw Error('CONTENT_REVIEW_INVALID');
 return EDITORIAL_DIMENSIONS.every(k=>r[k]);
}
