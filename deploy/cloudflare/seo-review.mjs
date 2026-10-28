// Limited code checks implementing the received v0.5 case descriptions.
// No network/model calls; unknown evidence is never treated as a pass.
const norm=x=>String(x??'').normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
const promoTerms=['무료배송','당일발송','최저가보상','인기1위'];
function promos(s){const v=norm(s);return [...promoTerms.filter(t=>v.includes(t)),...(/\d+%할인/u.test(v)?['숫자%할인']:[])];}
const tagText=t=>typeof t==='string'?t:typeof t?.text==='string'?t.text:null;
export function reviewSeo(product){
 const name=product.name||'',tokens=name.normalize('NFKC').toLowerCase().replace(/[()[\]\/·,]/gu,' ').split(/\s+/u).filter(x=>x.length>=2);
 const count=new Map();for(const t of tokens)count.set(t,(count.get(t)||0)+1);
 const repeated=[...count].filter(([,v])=>v>1).map(([k])=>k);
 const titleIssues=[];
 if(repeated.length)titleIssues.push({kind:'repeated_tokens',values:repeated});
 const promotions=promos(name);if(promotions.length)titleIssues.push({kind:'promotional_text',values:promotions});
 const decorations=[...new Set(name.match(/[★☆♥♡◆◇]/gu)||[])];if(decorations.length)titleIssues.push({kind:'decorative_symbols',values:decorations});
 const tags=Array.isArray(product.seo?.sellerTags)?product.seo.sellerTags:null;
 const fields=product.search_fields||{},sameFields=[['brand',fields.brand],['manufacturer',fields.manufacturer],['store_name',product.store_name],...(Array.isArray(fields.category_names)?fields.category_names.map(x=>['category',x]):[])].filter(([,v])=>typeof v==='string'&&v.trim());
 const tagIssues=[];
 const restrictions=product.seo?.restricted_tag_checks;
 for(const tag of tags||[]){
  const text=tagText(tag);if(text==null||!text.trim())continue;
  const identical=sameFields.filter(([,v])=>norm(v)===norm(text)).map(([field])=>field);
  if(identical.length)tagIssues.push({text,kind:'same_as_product_field',fields:identical});
  const promo=promos(text);if(promo.length)tagIssues.push({text,kind:'promotional_text',values:promo});
  // Normalized collector contract, only an explicit restricted=true is evidence.
  // Caller must supply the matching product snapshot and dated evidence reference.
  if(Array.isArray(restrictions)&&restrictions.some(r=>r?.text===text&&r.restricted===true&&r.evidence_ref&&r.checked_at&&r.product_collected_at===product.collected_at))tagIssues.push({text,kind:'restricted_tag',evidence:restrictions.filter(r=>r.text===text&&r.restricted===true&&r.evidence_ref&&r.checked_at&&r.product_collected_at===product.collected_at)});
 }
 return {version:'seo-case-review.v0.5',repeated,title_issues:titleIssues,tag_issues:tagIssues,
  title_status:titleIssues.length?'review':'unassessed_relevance_and_length',
  tags_status:tags==null?'not_collected':tagIssues.length?'review':'unassessed_semantics_and_dictionary',
  tag_count:tags?.length??null,
  unchecked:['상품명·태그의 의미 관련성','상품명 길이의 공식 진단','미수집 제한 태그 조회','네이버 검색 순위·개선 효과'],
  basis_ids:['N02','N05','N06','N25','N26'],ranking_score:null};
}
