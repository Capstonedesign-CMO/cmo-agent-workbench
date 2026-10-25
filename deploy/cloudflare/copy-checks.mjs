// Deterministic preservation checks. Meaning and necessity are reviewed separately.
const compact=s=>String(s||'').normalize('NFKC').replace(/[\s,]/g,'').toLowerCase();
export const DEFAULT_COPY_CHECKS={allow_source_numbers:true,preserve_source_numbers:true,protected_terms:['한 달','베스트 리뷰','참여함']};
export function copyNumbers(text){
 const clean=String(text||'').replace(/^\s*\d+[.)]\s+/gm,'');
 return [...new Set((clean.match(/[+-]?\d[\d,]*(?:\.\d+)?\s*(?:개월|시간|퍼센트|원|개|일|달|주|%|명|건|년|월)?/g)||[]).map(compact))];
}
export function targetProseWithoutSourceQuotes(plan,ctx){
 const text=String(plan?.target||'');
 let source=ctx;
 try{if(!plan?.current_text_ref?.startsWith('/'))return text;for(const k of plan.current_text_ref.slice(1).split('/'))source=source[k.replaceAll('~1','/').replaceAll('~0','~')];}catch{return text;}
 if(typeof source!=='string'||!plan.current_text||!source.includes(plan.current_text))return text;
 // Exempt only a literal, source-verified quotation identifying the edit location.
 // Other numbers in target or other prose still undergo the usual check.
 return text.replace(/(['"])(.*?)\1|“([^”]+)”|‘([^’]+)’/g,(match,_quote,plain,curlyDouble,curlySingle)=>{
  const excerpt=plain??curlyDouble??curlySingle;
  return excerpt.length>=4&&plan.current_text.includes(excerpt)?'':match;
 });
}
export function copyChecks(plan,ctx,policy,path,issue){
 const cfg={...DEFAULT_COPY_CHECKS,...policy.copy_checks};
 if(plan?.mode!=='change'||!plan.replacement_text)return;
 const original=plan.current_text||'',next=plan.replacement_text;
 let validOriginal=false;
 if(plan.current_text_ref){try{let source=ctx;for(const k of plan.current_text_ref.slice(1).split('/'))source=source[k.replaceAll('~1','/').replaceAll('~0','~')];validOriginal=typeof source==='string'&&!!original&&source.includes(original);}catch{}}
 const oldNumbers=validOriginal?copyNumbers(original):[],newNumbers=copyNumbers(next);
 // A complete literal companion name is a collected fact (e.g. 십자가 5종).
 // Exempt only that literal occurrence; a new price, count or benefit stays blocked.
 let numericText=next;
 for(const pair of ctx.analysis?.customer_purchase?.associations?.pairs||[]){const name=pair.companion_product?.name;if(typeof name==='string'&&name.length>=4)numericText=numericText.replaceAll(name,'');}
 for(const n of cfg.allow_source_numbers?copyNumbers(numericText):newNumbers)if(!cfg.allow_source_numbers||!oldNumbers.includes(n))issue('UNSUPPORTED_FACT',path+'/replacement_text','변경 문구의 수치·단위를 확보한 원문에서 확인할 수 없음: '+n);
 if(validOriginal&&cfg.preserve_source_numbers)for(const n of oldNumbers)if(!newNumbers.includes(n))issue('FACT_LOSS',path+'/replacement_text','원문의 수치·단위가 변경 문구에서 빠짐: '+n);
 if(validOriginal)for(const term of cfg.protected_terms)if(compact(original).includes(compact(term))&&!compact(next).includes(compact(term)))issue('FACT_LOSS',path+'/replacement_text','원문에서 보존하도록 지정한 조건·혜택이 빠짐: '+term);
}
export function protectedCopyFacts(plan){return {source_ref:plan.current_text_ref,source_text:plan.current_text,numbers:copyNumbers(plan.current_text),replacement_text:plan.replacement_text};}
