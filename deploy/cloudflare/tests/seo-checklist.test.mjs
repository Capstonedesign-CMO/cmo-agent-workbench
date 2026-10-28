import test from 'node:test';
import assert from 'node:assert/strict';
import {SEO_CHECKS,SEO_SOURCES,checkSeo,checkSeoPreview,summarizeChecks,cleanQuery} from '../../../src/cmo_context/web/action-lab/seo-checklist.mjs';
function sample(){return {snapshot:{digest:'test-source',product:{product_id:'test-product',name:'테스트목공 차량용 룸미러 차걸이 십자가',search_fields:{brand:'테스트목공',manufacturer:'테스트목공',category_id:'test-category',attributes_state:'absent'},seo:{sellerTags:[{code:1,text:'세례선물'}]},options:{optionCombinations:[{optionName1:'월넛',usable:true},{optionName1:'참죽',usable:true}]}}},observation:{facts:[{id:'use',value:'차량용 룸미러 차걸이 십자가',product_id:'test-product'},{id:'materials',value:'월넛, 참죽나무',product_id:'test-product'}]}};}
const item=(r,id)=>r.checks.find(c=>c.id===id);
test('all criteria cite an inspected official source and disclose operational method',()=>{
 assert.equal(SEO_CHECKS.length,10);
 for(const c of SEO_CHECKS){const s=SEO_SOURCES.find(s=>s.id===c.source);assert.ok(s,c.id);assert.ok(new URL(s.url).hostname.endsWith('.naver.com'));assert.ok(c.guidance&&c.method);assert.equal(s.checked_at,'2026-10-27');}
});
test('source-supported query is matched lexically, not treated as rank or intent proof',()=>{
 const {snapshot:s,observation:o}=sample(),r=checkSeo(s,o,'룸미러 차걸이 십자가');
 assert.equal(item(r,'query_title').status,'pass');assert.equal(r.query_analysis.rank,null);assert.equal(r.query_analysis.intent_status,'not_evaluated');
 assert.deepEqual([r.summary.pass,r.summary.improve,r.summary.unknown,r.summary.coverage],[4,0,6,40]);
});
test('confirmed material missing in title is a review candidate, not an official violation',()=>{
 const {snapshot:s,observation:o}=sample(),r=checkSeo(s,o,'월넛 차걸이 십자가');
 assert.equal(item(r,'query_title').status,'improve');assert.equal(r.summary.fulfillment,75);assert.equal(r.summary.coverage,40);
 assert.ok(r.recommended.some(c=>c.check_id==='query_title'&&c.action_id==='title'));
});
test('unsupported synonym remains unknown; no false material claim or keyword recommendation',()=>{
 const {snapshot:s,observation:o}=sample(),r=checkSeo(s,o,'목재 십자가');
 assert.equal(item(r,'query_title').status,'unknown');assert.equal(r.query_analysis.lexical_support,'incomplete');assert.ok(!r.recommended.some(c=>c.check_id==='query_title'));assert.equal(r.summary.coverage,30);
});
test('all unknown, no assessed items, and not-applicable denominator are explicit',()=>{
 let r=summarizeChecks([{status:'unknown'},{status:'unknown'}]);assert.equal(r.fulfillment,null);assert.equal(r.coverage,0);
 r=summarizeChecks([{status:'pass'},{status:'improve'},{status:'unknown'},{status:'na'}]);assert.equal(r.fulfillment,50);assert.equal(r.coverage,67);assert.equal(r.applicable,3);
 r=summarizeChecks([{status:'na'}]);assert.equal(r.fulfillment,null);assert.equal(r.coverage,null);assert.throws(()=>summarizeChecks([{status:'official_score'}]));
});
test('category ID cannot become category suitability or a keyword absence penalty',()=>{
 const {snapshot:s,observation:o}=sample();assert.equal(item(checkSeo(s,o),'category_fit').status,'unknown');
 s.product.name='테스트목공';assert.equal(item(checkSeo(s,o),'category_fit').status,'unknown');
});
test('absent attribute API key does not establish that store attributes are unregistered',()=>{
 const {snapshot:s,observation:o}=sample();const c=item(checkSeo(s,o),'attribute_fit');assert.equal(c.status,'unknown');assert.match(c.reason,/API 미제공/);
});
test('tag code is not proof of live search eligibility; prohibited brand has a review reason',()=>{
 const {snapshot:s,observation:o}=sample();assert.equal(item(checkSeo(s,o),'tags_fit').status,'unknown');
 s.product.seo.sellerTags.push({code:2,text:'테스트목공'});const c=item(checkSeo(s,o),'tags_fit');assert.equal(c.status,'improve');assert.equal(c.problem_tags[0].text,'테스트목공');
});
test('available options do not identify representative option or standard group status',()=>{
 const {snapshot:s,observation:o}=sample();assert.equal(item(checkSeo(s,o),'option_title').status,'unknown');
 s.product.options.optionCombinations=[];assert.equal(item(checkSeo(s,o),'option_title').status,'na');
});
test('empty or absent brand cannot force an invented brand registration',()=>{
 const {snapshot:s,observation:o}=sample();s.product.search_fields.brand='';assert.equal(item(checkSeo(s,o),'brand_field').status,'unknown');
 delete s.product.search_fields.brand;assert.equal(item(checkSeo(s,o),'brand_field').status,'unknown');assert.equal(item(checkSeo(s,o),'brand_repeat').status,'unknown');
});
test('brand repetition and only documented example promotions are flagged',()=>{
 const {snapshot:s,observation:o}=sample();s.product.name+=' 테스트목공 무료배송 10%할인';const r=checkSeo(s,o);
 assert.equal(item(r,'brand_repeat').status,'improve');assert.equal(item(r,'title_promo').status,'improve');
 s.product.name='특별한 상품';assert.equal(item(checkSeo(s,o),'title_promo').status,'pass');
});
test('long title does not receive invented 50-character penalty or imply official diagnostic pass',()=>{
 const {snapshot:s,observation:o}=sample();s.product.name+=' 가'.repeat(80);const r=checkSeo(s,o);
 assert.equal(item(r,'official_title_check').status,'unknown');assert.ok(!r.checks.some(c=>c.id==='length_penalty'));assert.equal(item(r,'image_quality').status,'unknown');
});
test('preview keeps missing facts fixed; generated copy cannot launder a source claim',()=>{
 const {snapshot:s,observation:o}=sample(),plan={observation:o,validation:{status:'passed'},fields:[{target:'/product/name',after:s.product.name+' 목재'}]},before=JSON.stringify(s);
 const r=checkSeoPreview(s,plan,'목재 십자가');assert.equal(item(r.before,'query_title').status,'unknown');assert.equal(item(r.after,'query_title').status,'unknown');assert.equal(JSON.stringify(s),before);
});
test('counterfactual text change affects the same criteria, never ranking or evidence coverage',()=>{
 const {snapshot:s,observation:o}=sample(),plan={observation:o,validation:{status:'passed'},fields:[{target:'/product/name',after:s.product.name+' 월넛'}]};
 const r=checkSeoPreview(s,plan,'월넛 차걸이 십자가');assert.equal(r.before.summary.fulfillment,75);assert.equal(r.after.summary.fulfillment,100);assert.equal(r.after.summary.coverage,40);assert.equal(r.after.query_analysis.rank,null);
 plan.validation.status='blocked';assert.equal(checkSeoPreview(s,plan,'월넛').after,null);
});
test('invalid query inputs cannot trigger broad or external requests',()=>{
 for(const q of ['',null,'a'.repeat(81),'x\ny'])assert.throws(()=>cleanQuery(q));assert.equal(cleanQuery(' 룸미러   십자가 '),'룸미러 십자가');
});
