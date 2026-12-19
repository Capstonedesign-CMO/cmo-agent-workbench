import test from 'node:test';
import assert from 'node:assert/strict';
import {contentPricing,checkContentPrices} from '../content-pricing.mjs';
const at=Date.parse('2026-11-21T18:00:00+09:00');
const product=()=>({price:'42000',collected_at:'2026-11-21T06:30:00+09:00',
 customer_benefits:{immediateDiscountPolicy:{discountMethod:{value:3500,unitType:'WON'}}},
 price_snapshot:{base_price:'42000',discounted_price:'38500',discounted_price_present:true,
  observed_at:'2026-11-21T06:30:00+09:00',benefits_observed_at:'2026-11-21T06:30:00+09:00'}});
const issues=(text,pricing,when=at)=>{const found=[];checkContentPrices({title:'',body:text,hashtags:[]},{pricing,facts:pricing.facts,brief:{}},(code)=>found.push(code),when);return found;};

test('current catalog price wins over base price; unchanged full price is blocked',()=>{
 const p=contentPricing(product(),at);
 assert.equal(p.current_price,38500);assert.equal(p.facts.price,'38500원');assert.equal(p.facts.base_price,'42000원');
 assert.ok(issues('현재 42,000원입니다.',p).includes('BASE_PRICE_AS_CURRENT'));
 assert.deepEqual(issues('42,000원에서 3,500원 할인된 38,500원입니다.',p),[]);
 assert.deepEqual(issues('3.85만원에 만나보세요.',p),[]);
 assert.ok(issues('37,000원입니다.',p).includes('PRICE_MISMATCH'));
});
test('same-day collection without preserved benefits cannot promote the base as current price',()=>{
 const p=contentPricing({price:'42000',collected_at:'2026-11-21T06:30:00+09:00'},at);
 assert.equal(p.status,'unavailable');assert.deepEqual(p.facts,{});
 assert.ok(issues('42,000원입니다.',p).includes('PRICE_NOT_VERIFIED'));
 assert.ok(issues('지금 할인 중이에요.',p).includes('DISCOUNT_NOT_VERIFIED'));
 assert.deepEqual(issues('차량이나 책상에 둘 십자가를 살펴보세요.',p),[]);
});
test('stale or future collection cannot be called a current discount; KST date is used',()=>{
 const p=product();p.price_snapshot.observed_at='2026-11-20T23:59:59+09:00';
 assert.equal(contentPricing(p,at).status,'unavailable');
 p.price_snapshot.observed_at='2026-11-22T06:30:00+09:00';
 assert.equal(contentPricing(p,at).status,'unavailable');
 p.price_snapshot.observed_at='2026-11-20T22:00:00Z';
 assert.equal(contentPricing(p,at).current_price,38500);
});
test('flat discount fallback uses explicit periods; percentages require API effective price',()=>{
 const p=product();delete p.price_snapshot;
 p.customer_benefits.immediateDiscountPolicy.discountMethod={unitType:'WON',value:3500,startDate:'2026-11-21T00:00:00+09:00',endDate:'2026-11-21T23:59:59+09:00'};
 assert.equal(contentPricing(p,at).current_price,38500);
 p.customer_benefits.immediateDiscountPolicy.discountMethod.unitType='PERCENT';
 assert.equal(contentPricing(p,at).status,'unavailable');
});
test('today-only claims require today expiry; midnight invalidates even a saved draft price',()=>{
 const p=contentPricing(product(),at);
 assert.ok(issues('오늘만 38,500원',p).includes('DISCOUNT_END_NOT_VERIFIED'));
 assert.deepEqual(issues('할인 적용 가격은 38,500원',p),[]);
 const ended=product();ended.customer_benefits.immediateDiscountPolicy.discountMethod.endDate='2026-11-21T23:59:59+09:00';
 const confirmed=contentPricing(ended,at);
 assert.deepEqual(issues('오늘까지 38,500원',confirmed),[]);
 assert.ok(issues('38,500원',confirmed,Date.parse('2026-11-22T00:00:00+09:00')).includes('PRICE_NOT_VERIFIED'));
});
test('discount policy transitions require a new observation and inconsistent prices fail closed',()=>{
 const p=product();p.customer_benefits.immediateDiscountPolicy.discountMethod.endDate='2026-11-21T12:00:00+09:00';
 assert.equal(contentPricing(p,at).reason,'discount_period_changed_since_snapshot');
 p.customer_benefits.immediateDiscountPolicy.discountMethod.endDate='2026-11-22T23:59:59+09:00';
 p.price_snapshot.base_price='43000';assert.equal(contentPricing(p,at).reason,'source_price_conflict');
 p.price_snapshot.base_price='42000';p.price_snapshot.discounted_price='43000';
 assert.equal(contentPricing(p,at).status,'unavailable');
});
test('member, quantity and review benefits are never deducted as universal discounts',()=>{
 const p=product();delete p.price_snapshot;
 p.customer_benefits={multiPurchaseDiscountPolicy:{discountMethod:{value:3500,unitType:'WON'},orderValue:2,orderValueUnitType:'COUNT'},reviewPointPolicy:{textReviewPoint:1000}};
 const result=contentPricing(p,at);assert.equal(result.current_price,42000);assert.equal(result.discounted,false);
});

test('verified API price exclusions are not coupon offers; actual coupon promotions remain blocked',async()=>{
 const {checkContent}=await import('../content.mjs');
 const when=Date.now(),observed=new Date(when).toISOString();
 const p=product();p.collected_at=observed;p.price_snapshot.observed_at=observed;p.price_snapshot.benefits_observed_at=observed;
 const pricing=contentPricing(p,when);
 const scope='개인 쿠폰·회원·결제수단·수량별 할인, 유료 옵션과 배송비까지 반영한 최종 결제금액은 아니에요.';
 const input={facts:{...pricing.facts},pricing,brief:{channel:'threads'},brand_style:{}};
 const policy={channels:{threads:{body_limit:2000,hashtags_limit:3}},additional_instructions:''};
 const text='기본 가격 42000원에서 할인 적용 가격은 38500원이에요.\n'+scope;
 const output={title:'',body:text,hashtags:[],claims:[],warnings:[]};
 assert.deepEqual(checkContent(output,input,policy).issues,[]);
 output.body=text.replace('아니에요','아닙니다');
 assert.deepEqual(checkContent(output,input,policy).issues,[]);
 output.body+='\n추가 쿠폰을 드려요.';
 assert.ok(checkContent(output,input,policy).issues.some(x=>x.code==='UNCONFIRMED_OFFER'));
});
