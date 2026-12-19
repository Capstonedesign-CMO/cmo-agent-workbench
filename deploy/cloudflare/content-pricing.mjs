const kstDay=ms=>new Date(ms+9*3600000).toISOString().slice(0,10);
const amount=value=>/^(?:0|[1-9]\d*)$/.test(String(value))&&Number.isSafeInteger(Number(value))?Number(value):null;
const instant=value=>typeof value==='string'&&/(?:Z|[+-]\d\d:\d\d)$/.test(value)?Date.parse(value):NaN;
const fresh=(value,at)=>Number.isFinite(instant(value))&&instant(value)<=at&&kstDay(instant(value))===kstDay(at);
function window(method,at){
 for(const key of ['startDate','endDate'])if(method[key]!=null&&!Number.isFinite(instant(method[key])))return false;
 return (!method.startDate||instant(method.startDate)<=at)&&(!method.endDate||at<=instant(method.endDate));
}

export function contentPricing(product,at=Date.now()){
 const snapshot=product.price_snapshot,benefits=product.customer_benefits;
 const observed=snapshot?.observed_at??product.collected_at;
 const unavailable=reason=>({version:'content-price-1.0',status:'unavailable',reason,observed_at:observed??null,checked_at:new Date(at).toISOString(),facts:{}});
 if(!fresh(observed,at))return unavailable('price_snapshot_not_from_today');
 const base=amount(snapshot?.base_price??product.price);
 if(base===null)return unavailable('base_price_missing');
 if(snapshot?.base_price!=null&&amount(product.price)!==null&&base!==amount(product.price))return unavailable('source_price_conflict');
 const policies=[benefits?.immediateDiscountPolicy?.discountMethod,benefits?.reservedDiscountPolicy?.discountMethod].filter(Boolean);
 if(policies.some(x=>Array.isArray(x)))return unavailable('unsupported_discount_policy_shape');
 const policyObserved=snapshot?.benefits_observed_at??product.collected_at;
 if(policies.length&&!fresh(policyObserved,at))return unavailable('discount_policy_not_from_today');
 // A scheduled price transition after the snapshot requires a new API observation.
 if(policies.some(m=>['startDate','endDate'].some(k=>Number.isFinite(instant(m[k]))&&instant(m[k])>instant(observed)&&instant(m[k])<=at)))
  return unavailable('discount_period_changed_since_snapshot');
 const active=policies.filter(m=>window(m,at));
 if(policies.some(m=>!['startDate','endDate'].every(k=>m[k]==null||Number.isFinite(instant(m[k])))))return unavailable('invalid_discount_period');
 let price=null,source;
 if(snapshot?.discounted_price_present){
  price=amount(snapshot.discounted_price);source='commerce.products.channelProducts.discountedPrice';
  if(price===null||price>base)return unavailable('invalid_discounted_price');
 }else if(benefits&&typeof benefits==='object'&&!Array.isArray(benefits)){
  if(active.length>1)return unavailable('multiple_discount_policies_without_observed_price');
  if(active.length===1){
   const method=active[0],value=amount(method.value);
   // Percentage rounding is left to NAVER's observed discountedPrice.
   if(method.unitType!=='WON'||value===null||value<=0||value>=base)return unavailable('discounted_price_requires_api_observation');
   price=base-value;source='commerce.detail.customerBenefit.discountMethod.WON';
  }else{price=base;source='commerce.detail.salePrice + customerBenefit';}
 }else return unavailable('discount_information_not_collected');
 if(price<=0)return unavailable('invalid_discounted_price');
 const discounted=price<base;
 if(discounted&&policies.length&&!active.length)return unavailable('observed_price_and_discount_period_conflict');
 const deadlines=active.map(m=>m.endDate).filter(Boolean);
 const transitions=policies.flatMap(m=>[m.startDate,m.endDate]).map(instant).filter(t=>Number.isFinite(t)&&t>at).map(t=>t-1);
 const validUntil=Math.min(Date.parse(kstDay(at)+'T23:59:59.999+09:00'),...deadlines.map(instant),...transitions);
 const facts={price:price+'원',price_observed_at:observed,price_scope:'상품 기본 가격 기준. 유료 옵션·배송비·구매자별 조건에 따른 추가 조정은 별도.'};
 if(discounted){facts.base_price=base+'원';facts.discount_amount=(base-price)+'원';facts.price_discount='기본 가격 '+base+'원에서 할인 적용 가격 '+price+'원. '+observed+' 확인 기준.';}
 if(discounted&&active.length===1){
  if(active[0].startDate)facts.discount_start_at=active[0].startDate;
  if(active[0].endDate)facts.discount_end_at=active[0].endDate;
 }
 return {version:'content-price-1.0',status:'available',observed_at:observed,checked_at:new Date(at).toISOString(),valid_until:new Date(validUntil).toISOString(),current_price:price,base_price:base,discounted,source,facts};
}

const moneyValues=text=>[...text.matchAll(/(?<![\d.])([0-9][\d,]*(?:\.\d+)?)\s*(만\s*원|원)/gu)].map(m=>Math.round(Number(m[1].replaceAll(',',''))*(m[2].includes('만')?10000:1)));
export function checkContentPrices(output,input,issue,at=Date.now()){
 if(!input.pricing)return;
 const text=[output.title,output.body,...(output.hashtags??[])].join('\n').replace(/https?:\/\/\S+/g,'');
 const values=moneyValues(text),pricing=input.pricing;
 const verifiedOffer=input.brief?.offer_confirmed?moneyValues(input.facts.verified_offer??''):[];
 if(pricing.status!=='available'||!Number.isFinite(Date.parse(pricing.valid_until))||at>Date.parse(pricing.valid_until)){
  if(values.some(v=>!verifiedOffer.includes(v)))issue('PRICE_NOT_VERIFIED','/body','당일 할인가와 적용 조건을 확인하지 못했습니다. 가격을 적지 말고 상품의 확인된 특징으로 작성하세요.');
  if(/할인\s*중|할인\s*가격|할인가|세일\s*중/.test(text)&&!input.facts.verified_offer)issue('DISCOUNT_NOT_VERIFIED','/body','현재 할인 여부가 확인되지 않았습니다.');
  return;
 }
 if(pricing.discounted&&values.includes(pricing.base_price)&&!values.includes(pricing.current_price))
  issue('BASE_PRICE_AS_CURRENT','/body','할인 전 가격만 현재 가격처럼 안내했습니다. 확인된 할인 적용 가격을 사용하거나 가격을 생략하세요.');
 const allowed=[pricing.current_price,pricing.base_price,pricing.base_price-pricing.current_price,...verifiedOffer];
 if(values.some(v=>!allowed.includes(v)))issue('PRICE_MISMATCH','/body','가격·할인 금액이 확인된 현재 가격 자료와 다릅니다.');
 if(/오늘만|금일만|오늘\s*(?:자정|까지)|금일\s*한정/.test(text)&&(!input.facts.discount_end_at||kstDay(instant(input.facts.discount_end_at))!==kstDay(at)))
  issue('DISCOUNT_END_NOT_VERIFIED','/body','오늘 종료되는 할인이라는 근거가 없습니다. 오늘만·오늘까지 표현을 사용하지 마세요.');
}
