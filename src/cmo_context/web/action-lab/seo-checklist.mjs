// Official guidance -> explicit, limited Kmo checks. Never a NAVER rank score.
export const SEO_VERSION='naver-guidance-checklist.v0.1';
export const CHECKED_AT='2026-10-27';
const PDF='https://join.shopping.naver.com/misc/download/seo_guide.pdf';
export const SEO_SOURCES=[
 {id:'naver-guide',publisher:'네이버',title:'네이버 쇼핑 검색 SEO 가이드',url:PDF,checked_at:CHECKED_AT,
  summary:'검색어·상품 필드·브랜드·속성·태그·상품명 품질의 등록 방향. 정확한 랭킹 가중치나 크모 점수 산식은 제공하지 않음.'},
 {id:'naver-relevance',publisher:'네이버',title:'가격비교 검색 적합도 안내',url:'https://help.sell.smartstore.naver.com/faq/content.help?faqId=4815',checked_at:CHECKED_AT,
  summary:'검색어와 상품명·카테고리·브랜드/제조사·속성/태그의 연관도를 안내.'},
 {id:'naver-tips',publisher:'네이버',title:'적합도 등록 도움말',url:'https://join.shopping.naver.com/faq/list.nhn?catgCd=H00015&dtlCatgCd=H00017',checked_at:CHECKED_AT,
  summary:'관련 주요 검색어, 적절한 띄어쓰기, 대표 옵션, 간결한 상품 정보 안내.'},
 {id:'naver-fields',publisher:'네이버',title:'상품 정보 제공·태그 가이드',url:'https://join.shopping.naver.com/faq/list.nhn?catgCd=H00015&dtlCatgCd=H00051',checked_at:CHECKED_AT,
  summary:'카테고리 관련 검색어와 등록 속성·태그 활용. 태그 사전과 기준에 맞지 않는 태그는 검색에 활용되지 않을 수 있음.'},
 {id:'naver-surfaces',publisher:'네이버',title:'플러스 스토어와 가격비교 검색 차이',url:'https://help.sell.smartstore.naver.com/faq/content.help?faqId=15662',checked_at:CHECKED_AT,
  summary:'검색 지면별 기준 차이, 개인화와 광고 영역 분리.'}
];

export const SEO_CHECKS=[
 {id:'query_title',label:'선택한 핵심어의 상품명 반영',source:'naver-guide',pages:[5],
  guidance:'상품 특성에 맞는 주요 검색어를 상품명에 활용하도록 권장.',
  method:'본상품 근거에서 확인한 검색어 조각의 공백 제거 문자 일치. 모든 단어를 넣어야 한다는 공식 규정이나 네이버 형태소 분석 재현이 아님.',
  target:'/product/name',action:'title'},
 {id:'brand_field',label:'브랜드 필드 등록',source:'naver-guide',pages:[7],
  guidance:'브랜드를 명확하게 입력하도록 안내.',method:'브랜드 필드가 명시적으로 확보됐는지와 입력 여부만 점검. 브랜드 사전의 유효성·권리·정확성은 별도 확인.',target:'/product/search_fields/brand'},
 {id:'brand_repeat',label:'상품명 브랜드 반복',source:'naver-guide',pages:[13,20],
  guidance:'상품명에 브랜드를 불필요하게 반복하는 사례를 지양.',method:'등록 브랜드의 동일 문자열이 상품명에 2회 이상 나타나는지 검사. 2회는 반복 탐지 구현 기준이며 네이버 감점 수식이 아님.',target:'/product/name',action:'title'},
 {id:'title_promo',label:'상품명의 홍보 표현',source:'naver-guide',pages:[13,20],
  guidance:'배송·할인·과장 수식 등 불필요한 홍보 표현을 지양.',method:'공식 예시에서 확인한 제한된 표현 목록을 탐지. 목록에 없다는 사실만으로 모든 상품명 규정을 통과했다고 판단하지 않음.',target:'/product/name',action:'title'},
 {id:'category_fit',label:'카테고리 적합성',source:'naver-guide',pages:[6],
  guidance:'상품에 가장 적합한 구체적 카테고리를 선택.',method:'카테고리 ID만으로 적합성을 판정하지 않음. 전체 분류와 상품 용도 대조 필요.',target:'/product/search_fields/category_id'},
 {id:'attribute_fit',label:'카테고리 속성의 정확성',source:'naver-guide',pages:[8],
  guidance:'상품에 적합한 속성을 정확히 등록.',method:'카테고리별 속성 정의와 등록값을 모두 확보해야 판단. 원문 소재·옵션이 있다는 이유로 속성 등록 완료로 처리하지 않음.',target:'/product/search_fields/attributes'},
 {id:'tags_fit',label:'태그 중복·등록 적합성',source:'naver-guide',pages:[10,11],
  guidance:'필요한 정보만 태그로 보완하고 브랜드·카테고리·홍보성 태그를 피하도록 안내.',method:'등록 브랜드·제조사와 동일하거나 제한된 홍보 표현인 태그는 보완 후보. 나머지는 사전·카테고리 확인 전 미확인. 태그 코드를 노출 증거로 쓰지 않음.',target:'/product/seo/sellerTags'},
 {id:'option_title',label:'대표 옵션의 상품명 반영',source:'naver-tips',
  guidance:'대표 옵션을 상품명에 활용하는 방법을 안내.',method:'대표 옵션과 그룹상품 여부가 미확보면 보류. 여러 옵션 중 첫 항목을 임의로 대표로 정하지 않음.',target:'/product/options'},
 {id:'official_title_check',label:'네이버 상품명 품질 확인',source:'naver-guide',pages:[13],
  guidance:'상품명 입력 후 판매자센터의 검색 품질 안내를 확인.',method:'공식 진단 응답 미수집. 현재 내부 검사 결과로 공식 진단을 대신하지 않음.',target:'/product/name'},
 {id:'image_quality',label:'대표 이미지의 상품 식별성',source:'naver-fields',
  guidance:'상품을 명확하게 보여주는 이미지와 품질 기준을 안내.',method:'저장된 발표용 사진은 수집 원본 품질·이미지 의미 검사의 근거가 아님. 이미지 분석 미실시.',target:'/product/images'}
];

const normalize=x=>String(x??'').normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
export const PROMO_TERMS=['무료배송','당일발송','최저가보상','인기1위'];
function promotions(text) {
 const s=normalize(text),found=PROMO_TERMS.filter(w=>s.includes(normalize(w)));
 if(/\d+%할인/u.test(s))found.push('숫자%할인');return found;
}
export function cleanQuery(query='룸미러 차걸이 십자가') {
 if(typeof query!=='string'||!query.trim()||query.trim().length>80||/[\u0000-\u001f]/u.test(query))throw Error('검색어는 1~80자의 일반 텍스트로 입력해 주세요.');
 return query.trim().replace(/\s+/gu,' ');
}
export function summarizeChecks(checks) {
 const count={pass:0,improve:0,unknown:0,na:0};for(const c of checks){if(!(c.status in count))throw Error('알 수 없는 점검 판정');count[c.status]++;}
 const assessed=count.pass+count.improve,applicable=checks.length-count.na;
 return {...count,assessed,applicable,fulfillment:assessed?Math.round(count.pass/assessed*100):null,coverage:applicable?Math.round(assessed/applicable*100):null,
  formula:'충족도 = 충족 / (충족 + 보완 검토). 확인 범위 = (충족 + 보완 검토) / (전체 − 해당 없음). 미확인은 충족으로 계산하지 않음.',
  interpretation:'크모의 제한된 점검항목 집계. 동일 비중의 자체 산식이며 네이버 점수·순위·상승 확률이 아님.'};
}

export function checkSeo(snapshot,observation,query='룸미러 차걸이 십자가') {
 query=cleanQuery(query);
 const p=snapshot.product,fields=p.search_fields||{},name=normalize(p.name),brand=String(fields.brand??'').trim();
 const terms=[...new Set(query.split(' ').map(normalize))];
 const facts=observation.facts;
 const termEvidence=terms.map(term=>({term,refs:facts.filter(f=>normalize(typeof f.value==='string'?f.value:JSON.stringify(f.value)).includes(term)).map(f=>f.id)}));
 const supported=termEvidence.every(t=>t.refs.length>0),missingTitle=terms.filter(t=>!name.includes(t));
 function row(id,status,reason,evidence=[],extras={}){const rule=SEO_CHECKS.find(c=>c.id===id);return {...rule,status,reason,evidence,...extras};}
 const checks=[];
 checks.push(row('query_title',!supported?'unknown':missingTitle.length?'improve':'pass',
  !supported?'검색어 일부를 확인된 본상품 근거에 직접 연결하지 못했어요. 동의어·검색 의도를 확인하기 전에는 키워드 추가를 제안하지 않아요.':missingTitle.length?`본상품 근거에 있지만 상품명에 같은 표현이 없는 부분: ${missingTitle.join(', ')}. 다른 검색 필드에서 활용되는지는 별도 확인이 필요해요.`:'선택한 표현의 문자 단서가 상품명에 있어요. 실제 검색 매칭·노출을 확인한 것은 아니에요.',
  [{path:'/product/name',value:p.name},...termEvidence.flatMap(t=>t.refs.map(id=>({fact_id:id,term:t.term})))],{missing_terms:missingTitle,term_evidence:termEvidence}));
 checks.push(row('brand_field',brand?'pass':'unknown',
  !Object.hasOwn(fields,'brand')?'브랜드 필드를 확보하지 못했어요.':brand?'브랜드 입력값을 확보했어요. 사전 등록·정확성 확인은 포함하지 않아요.':'브랜드 필드가 비어 있어요. 무브랜드 상품인지 미입력인지 확인하기 전에는 보완이 필요하다고 확정하지 않아요.',[{path:'/product/search_fields/brand',value:fields.brand??null}]));
 const repeats=brand?name.split(normalize(brand)).length-1:0;
 checks.push(row('brand_repeat',!brand?'unknown':repeats>1?'improve':'pass',!brand?'등록 브랜드를 몰라 반복을 확인하지 못했어요.':repeats>1?`같은 브랜드 문자열이 상품명에서 ${repeats}회 확인돼요. 중복을 정리할지 검토하세요.`:`점검한 등록 브랜드의 반복은 없어요 (${repeats}회).`,[{path:'/product/name',value:p.name},{path:'/product/search_fields/brand',value:brand}]));
 const promo=promotions(p.name);checks.push(row('title_promo',promo.length?'improve':'pass',promo.length?`점검 목록의 홍보 표현이 있어요: ${promo.join(', ')}.`:'점검한 홍보 표현 목록에서는 발견되지 않았어요. 전체 상품명 품질 판정은 아니에요.',[{path:'/product/name',value:p.name}],{patterns:PROMO_TERMS,matched:promo}));
 checks.push(row('category_fit','unknown',fields.category_id?`등록 카테고리 ID ${fields.category_id}는 확보했지만 분류명·관련 카테고리 비교 자료가 없어요. 상품명에 카테고리 단어가 없다고 감점하지 않아요.`:'카테고리 자료를 확보하지 못했어요.',[{path:'/product/search_fields/category_id',value:fields.category_id??null}]));
 checks.push(row('attribute_fit','unknown',fields.attributes_state==='absent'?'이 API 수집본에는 구조화된 상품 속성 필드가 없어요. 실제 미등록인지 API 미제공인지 구분하려면 카테고리 속성 정의가 필요해요.':'카테고리 속성 정의와 등록값을 함께 대조하지 못했어요.',[{path:'/product/search_fields/attributes_state',value:fields.attributes_state??'not_collected'}]));
 const tags=Array.isArray(p.seo?.sellerTags)?p.seo.sellerTags:null;
 const badTags=tags?.filter(t=>[brand,fields.manufacturer].filter(Boolean).some(v=>normalize(t.text)===normalize(v))||promotions(t.text).length)||[];
 checks.push(row('tags_fit',badTags.length?'improve':'unknown',badTags.length?`브랜드·제조사와 같거나 홍보 표현인 태그를 검토하세요: ${badTags.map(t=>t.text).join(', ')}.`:tags?`태그 ${tags.length}개를 확보했어요. 태그 사전의 현재 유효성·검색 반영·카테고리 중복은 확인하지 못했어요.`:'태그 자료를 확보하지 못했어요.',[{path:'/product/seo/sellerTags',value:tags}],{problem_tags:badTags}));
 const opts=p.options?.optionCombinations;
 checks.push(row('option_title',Array.isArray(opts)&&opts.length===0?'na':'unknown',Array.isArray(opts)&&opts.length===0?'확보된 옵션 목록에 선택 옵션이 없어요.':'대표 옵션을 확인하지 않았고 그룹상품 여부도 미확인이에요. 옵션을 모두 상품명에 넣도록 권하지 않아요.',[{path:'/product/options/optionCombinations',value:opts??null}]));
 checks.push(row('official_title_check','unknown','네이버 판매자센터의 실제 상품명 검색 품질 검사 결과가 없어요. 내부 점검으로 통과 여부를 추정하지 않아요.'));
 checks.push(row('image_quality','unknown','수집 원본 이미지의 규격과 내용 검사를 하지 않았어요. 화면에 사진이 있다는 이유로 통과 처리하지 않아요.'));
 const recommended=checks.filter(c=>c.status==='improve').map(c=>({check_id:c.id,label:c.label,action_id:c.action||null,target:c.target,reason:c.reason,
  instruction:c.id==='query_title'?'선택한 검색어의 상품 관련성을 검토한 뒤, 카테고리·속성 등 다른 필드도 살펴보고 필요한 표현만 상품명에 반영하세요.':c.id==='tags_fit'?'검출된 태그의 등록 필드를 확인하고 태그 사전·카테고리 기준과 대조하세요.':'현재 등록값과 공식 안내를 확인하고 필요한 부분만 정리하세요.'}));
 return {version:SEO_VERSION,checked_at:CHECKED_AT,query,product_id:p.product_id,snapshot_digest:snapshot.digest,summary:summarizeChecks(checks),checks,recommended,
  query_analysis:{terms:termEvidence,lexical_support:supported?'found':'incomplete',intent_status:'not_evaluated',search_volume:null,rank:null,
    limitation:'문자 단서 확인이며 검색 의도·네이버 동의어 처리·실제 순위 검증은 아님.'},
  excluded:['조회수·광고 클릭을 자연 검색 인기도 점수로 환산하지 않음','페이지 설명 수정에 쇼핑 검색 순위 가점을 주지 않음','첫 화면 배치·체류시간·리뷰 질을 미검증 가중치로 사용하지 않음'],
  field_inventory:{category_id:fields.category_id??null,brand:fields.brand??null,manufacturer:fields.manufacturer??null,model_name:fields.model_name??null,attributes_state:fields.attributes_state??'not_collected',tags_count:tags?.length??null}};
}

export function checkSeoPreview(snapshot,plan,query) {
 const before=checkSeo(snapshot,plan.observation,query);
 if(plan.validation.status!=='passed')return {before,after:null,reason:'작업 검사에서 차단되어 변경 후 점검을 하지 않아요.'};
 const next=structuredClone(snapshot);
 for(const f of plan.fields){const keys=f.target.split('/').slice(1),last=keys.pop();let o=next;for(const k of keys)o=o[k];o[last]=f.after;}
 // Same evidence remains the ground truth; the generated text cannot become new
 // factual evidence, brand validation, category proof or rank observations.
 const after=checkSeo(next,plan.observation,query);
 return {before,after,reason:'메모리의 변경안에 같은 점검표를 적용한 결과. 실제 스토어 반영·순위 변화는 미측정.'};
}
