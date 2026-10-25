// These are recognizable forms, not facts injected into the model prompt.
// Unknown forms/materials still require the independent source-based LLM review.
const forms=['목각인형','나무인형','독서대','수납함','티테이블','테이블','키링','열쇠고리','십자가','차걸이','룸미러','탁상용','차량용'];
const normalize=s=>String(s||'').normalize('NFKC').replace(/\s/g,'');
const terms=s=>forms.filter(t=>normalize(s).includes(t));
const materials=['원목','월넛','오크','느티나무','LDPE','백금도금','오닉스','올리브','장미목','홍대추'];
export function materialEvidence(ctx){
 const lines=String(ctx.product?.detail_text||'').split(/\r?\n/),sections=[];
 for(let i=0;i<lines.length;i++){
  const match=lines[i].match(/^\s*(?:소재|재료)\s*(?:[:：]\s*(.*))?$/);
  if(!match)continue;
  if(match[1]?.trim())sections.push(lines[i]);
  else{const block=[];for(let j=i+1;j<Math.min(i+4,lines.length);j++){if(!lines[j].trim()||/^(?:크기|사이즈|주의|배송|월~금)/.test(lines[j].trim()))break;block.push(lines[j]);}if(block.length)sections.push(lines[i]+'\n'+block.join('\n'));}
 }
 return {source_ref:'/product/detail_text',explicit:sections.length>0,excerpts:sections};
}
export function productIdentity(ctx){
 const p=ctx.product||{};
 return {product_id:p.product_id,name:p.name||'',name_ref:'/product/name',detail_ref:'/product/detail_text',primary_forms:terms(p.name),material_evidence:materialEvidence(ctx),scope:'선택 상품의 이름·상세 원문만 상품 정체성의 근거입니다. 브랜드 공통 설명·증정품·관련 상품·마케팅 사례는 이 상품의 형태가 아닙니다.'};
}
export const PRODUCT_IDENTITY_GUIDANCE='\n상품 정체성 대조: decision_scope.product_identity의 선택 상품을 분석합니다. 프롬프트의 지침·예시·다른 상품·함께 구매 상품·증정품의 이름이나 형태를 선택 상품의 속성으로 옮기지 마세요. 새 상품 형태·재료·용도는 /product/name 또는 이 상품을 설명하는 /product/detail_text의 실제 구절로 확인해야 합니다. 관련 상품·증정품은 별도 대상으로 명시합니다. replacement_text뿐 아니라 title·reason·steps·실행 전 확인·완료 기준도 같은 상품과 일치해야 합니다. 확인하지 않은 형태를 판매자에게 다시 확인하게 넘기지 말고 그 표현을 제거하세요. SEO 제목·설명·태그는 오류가 있을 수 있는 편집 대상이며 상품 사실의 독립 근거가 아닙니다. 소재·재료 명시 구절을 우선하고 브랜드 소개의 나무·공방 문구를 개별 상품 소재로 옮기지 마세요. 옵션별 소재·크기·도금·혜택은 해당 옵션에만 연결하고 모든 옵션에 일반화하지 마세요.';
export const IDENTITY_REVIEW_GUIDANCE='\n생성 지침에 나온 단어는 상품의 사실이 아닙니다. product_identity.name과 evidence의 선택 상품 원문을 기준으로 변경 문구와 실행 안내의 상품 형태·재료·용도를 각각 독립적으로 대조하세요. source_facts는 기존 문구 보존 검사이며 새 표현의 사실 검사를 대체하지 않습니다. source_facts를 모두 보존해도 근거 없는 형태·속성이 추가되면 grounding을 낮게 평가하고 해당 표현을 findings에 인용하세요. 브랜드 공통 문단·관련 상품·증정품의 속성으로 선택 상품을 바꾸면 안 됩니다. material_evidence가 있으면 그 소재·재료 명시 구절을 우선 대조하세요. 기존 SEO·태그와 소재 원문이 충돌하면 SEO·태그를 새 주장 근거로 인정하지 않습니다. 나무 공방이라는 브랜드 설명만으로 이 상품이 원목이라고 판단하지 마세요. 옵션별 속성도 모든 옵션에 일반화하면 안 됩니다. findings에는 해결되지 않은 실제 품질 결함만 적고, 이미 가설로 표시한 내용에 대한 일반적인 주의사항은 넣지 마세요. 근거 없는 새 특징은 grounding을 통과점수 미만으로 평가하세요. 점수와 무관하게 근거 결함을 인용한 finding은 재작성 대상입니다.';
export function identityChecks(result,ctx,issue){
 const p=ctx.product||{},known=normalize((p.name||'')+'\n'+(p.detail_text||''));
 const material=materialEvidence(ctx),materialSource=material.explicit?normalize(material.excerpts.join('\n')):known;
 const companions=(ctx.analysis?.customer_purchase?.associations?.pairs||[]).map(p=>p.companion_product?.name).filter(Boolean);
 const prose=new Set(['statement','title','reason','steps','intended_outcome','replacement_text','target','checks_before_execution','completion_check']);
 function walk(node,path='/result',check=false){
  if(Array.isArray(node))return node.forEach((v,i)=>walk(v,path+'/'+i,check));
  if(node&&typeof node==='object')return Object.entries(node).forEach(([k,v])=>walk(v,path+'/'+k,prose.has(k)));
  if(!check||typeof node!=='string')return;
  const seo=/\/execution_plan\/replacement_text$/.test(path)&&result.proposals?.[Number(path.split('/')[3])]?.execution_plan?.current_text_ref==='/product/seo/pageTitle';
  let text=node;
  // A companion's literal name can occur in a separate introduction, never as the SEO identity.
  if(!seo)for(const name of companions)text=text.replaceAll(name,'');
  for(const term of terms(text))if(!(seo?normalize(p.name):known).includes(term))issue('UNSUPPORTED_FACT',path,'선택 상품의 원문에서 확인되지 않은 상품 형태·용도: '+term+'. 다른 상품·지침의 표현을 옮기지 마세요');
  // This narrow check concerns the primary item's replacement copy. Companion and
  // gift prose still needs semantic review; their materials are not primary facts.
  if(path.endsWith('/execution_plan/replacement_text')&&seo)for(const term of materials)
   if(normalize(text).includes(term)&&!materialSource.includes(term))issue('UNSUPPORTED_FACT',path,'선택 상품 소재 근거와 일치하지 않는 표현: '+term+'. 소재·재료 명시 구절을 우선하며 SEO·태그·브랜드 문단은 소재 근거가 아닙니다');
 }
 walk(result);
}
export function revalidateStoredIdentity(record,ctx){
 if(record.status!=='completed'||record.result?.type!=='proposals')return record;
 const issues=[];identityChecks(record.result,ctx,(code,path,message)=>issues.push({code,path,message}));
 // Read-time view only: original result and historical checks remain in the audit tables.
 return issues.length?{...record,status:'validation_failed',result:null,validation:{status:'failed',issues}}:record;
}
