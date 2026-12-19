import test from 'node:test';
import assert from 'node:assert/strict';
import {buildMvpV2} from '../mvp-v2.mjs';
import {answerKakaoLookup} from '../kakao-qa.mjs';

test('collector effective price survives the MVP overview and Kakao price lookup',()=>{
 const observed=new Date(Date.now()-1000).toISOString();
 const product={product_id:'P1',name:'원목 십자가',sale_status:'SALE',price:'42000',collected_at:observed,customer_benefits:{},price_snapshot:{base_price:'42000',discounted_price:'38500',discounted_price_present:true,observed_at:observed},detail_text:'상품 소개'};
 const catalog={store_id:'imwood',name:'아임우드',snapshot_id:'snapshot',product_snapshot_at:observed,sales_period_end:'2026-11-20',items:[{product_id:'P1',name:product.name,sale_status:'SALE',price:42000,metrics:{paid_quantity:{previous:0,recent:0},payment_amount:{recent:0}}}]};
 const overview=buildMvpV2(catalog,[{product,order_daily:[],advertising:{status:'unavailable'}}],{includeQaProducts:true});
 assert.equal(overview.qa_products[0].pricing.current_price,38500);
 const reply=JSON.stringify(answerKakaoLookup('가격',overview,'P1'));
 assert.match(reply,/확인된 상품 가격 38,500원/);
 assert.match(reply,/할인 전 기본가 42,000원/);
 assert.doesNotMatch(reply,/등록 판매가 42,000원/);
 assert.doesNotMatch(reply,/자료 기준일/); // Sales window end is not the price observation time.
 const unknown=structuredClone(overview);unknown.qa_products[0].pricing={status:'unavailable'};
 const unavailable=JSON.stringify(answerKakaoLookup('가격',unknown,'P1'));
 assert.match(unavailable,/현재 할인 적용 가격을 확인하지 못/);
 assert.doesNotMatch(unavailable,/42,000/);
});
