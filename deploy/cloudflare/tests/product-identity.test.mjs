import test from 'node:test';
import assert from 'node:assert/strict';
import {identityChecks,productIdentity,materialEvidence,revalidateStoredIdentity,PRODUCT_IDENTITY_GUIDANCE} from '../product-identity.mjs';
import {COPY_DRAFT_GUIDANCE} from '../decision-readiness.mjs';
import {Feedback} from '../lifecycle.mjs';
const context=()=>({product:{product_id:'mirror',name:'룸미러 차걸이 나무십자가 차량용십자가',detail_text:'차량용 룸미러 차걸이십자가. 월넛 소재. 리뷰 이벤트 열쇠고리 키링 증정.'},analysis:{}});
const proposal=()=>({proposal_id:'p1',title:'룸미러 차걸이 용도 표시',reason:'선택 상품의 원문을 근거로 편집합니다.',steps:['검색 제목을 수정합니다.'],execution_plan:{mode:'change',current_text_ref:'/product/seo/pageTitle',current_text:'작가의 십자가 이야기',replacement_text:'차량용 룸미러 차걸이 나무십자가',checks_before_execution:['현재 제목을 확인합니다.'],completion_check:'룸미러 차걸이 제목이 표시됩니다.'}});
const check=(p,c=context())=>{const issues=[];identityChecks({type:'proposals',proposals:[p]},c,(...v)=>issues.push(v));return issues;};
test('wrong form is blocked in replacement and execution prose, not just the final title',()=>{
 for(const field of ['replacement_text','completion_check']){const p=proposal();p.execution_plan[field]='차량용 룸미러 목각인형 십자가';assert.ok(check(p).some(i=>i[0]==='UNSUPPORTED_FACT'&&i[1].endsWith(field)));}
 const p=proposal();p.steps=['원문에 목각인형 사실이 있는지 확인합니다.'];assert.ok(check(p).some(i=>i[1].endsWith('/steps/0')));
 assert.deepEqual(check(proposal()),[]);
});
test('actual doll stays allowed but a gift or companion cannot change primary SEO identity',()=>{
 const p=proposal(),c=context();c.product.name='평화십자가 목각인형';c.product.detail_text='평화십자가 목각인형';p.title='목각인형 제목';p.execution_plan.replacement_text='평화십자가 목각인형';p.execution_plan.completion_check='목각인형 제목';assert.deepEqual(check(p,c),[]);
 const gift=proposal();gift.execution_plan.replacement_text='차량용 열쇠고리 키링 십자가';assert.ok(check(gift).length);
 const pair=context();pair.analysis.customer_purchase={associations:{pairs:[{companion_product:{name:'첫영성체 평화십자가 목각인형'}}]}};
 const intro=proposal();intro.execution_plan.current_text_ref='/product/detail_text';intro.execution_plan.replacement_text='룸미러 차걸이 나무십자가\n함께 볼 상품: 첫영성체 평화십자가 목각인형';assert.deepEqual(check(intro,pair),[]);
 intro.execution_plan.current_text_ref='/product/seo/pageTitle';assert.ok(check(intro,pair).length);
});
test('common instructions never inject a specific product form; identity facts use selected product only',()=>{
 assert.doesNotMatch(COPY_DRAFT_GUIDANCE+PRODUCT_IDENTITY_GUIDANCE,/목각인형/);
 const c=context();c.analysis.other_product={name:'독서대 목각인형'};
 assert.equal(productIdentity(c).product_id,'mirror');assert.ok(!productIdentity(c).primary_forms.includes('목각인형'));
 const p=proposal();p.title='독서대 소개';assert.ok(check(p,c).length);
});
test('historical passed record becomes nonselectable view without rewriting its audit result',()=>{
 const p=proposal();p.execution_plan.replacement_text='차량용 목각인형 십자가';const record={status:'completed',result:{type:'proposals',proposals:[p]},validation:{status:'passed',issues:[]}};
 const view=revalidateStoredIdentity(record,context());assert.equal(view.status,'validation_failed');assert.equal(view.result,null);assert.equal(record.status,'completed');assert.equal(record.validation.status,'passed');
});
test('accept cannot bypass current identity guard using a previously passed generation',async()=>{
 const p=proposal();p.execution_plan.replacement_text='차량용 목각인형 십자가';let writes=0;
 const db={body:async table=>table==='generations'?{generation_id:'g1',context_id:'c1',status:'completed',result:{type:'proposals',proposals:[p]}}:context(),rows:async()=>[{payload_json:JSON.stringify(p)}],run:async()=>{writes++;}};
 await assert.rejects(new Feedback(db).decision({generation_id:'g1',proposal_id:'p1',choice:'accept',reason:'',idempotency_key:'identity-test'}),/상품 원문과 일치하지/);assert.equal(writes,0);
});
test('explicit material outweighs conflicting SEO and common brand copy in a replacement',()=>{
 const c={product:{name:'첫영성체 십자가 열쇠고리 키링',detail_text:'나무 공방 아임우드의 목공예 작품\n소재: LDPE, 열쇠고리\n가방에 달 수 있습니다.',seo:{metaDescription:'원목십자가 차량용십자가'}}};
 const p=proposal();p.title='키링 제목';p.steps=[];p.execution_plan.completion_check='키링 제목 확인';p.execution_plan.replacement_text='첫영성체 원목 십자가 키링';
 assert.ok(check(p,c).some(i=>i[0]==='UNSUPPORTED_FACT'&&i[2].includes('원목')));
 p.execution_plan.replacement_text='첫영성체 LDPE 십자가 키링';assert.deepEqual(check(p,c),[]);
 assert.deepEqual(materialEvidence(c).excerpts,['소재: LDPE, 열쇠고리']);
});
test('material sections allow actual detail-only material and exclude following shipping notes',()=>{
 const c={product:{name:'수제 티테이블',detail_text:'재료\n느티나무, 월넛\n원목 100%\n월~금 배송 안내'}};
 assert.deepEqual(materialEvidence(c).excerpts,['재료\n느티나무, 월넛\n원목 100%']);
 const p=proposal();p.title='티테이블 제목';p.steps=[];p.execution_plan.completion_check='티테이블 확인';p.execution_plan.replacement_text='월넛 원목 티테이블';assert.deepEqual(check(p,c),[]);
 p.execution_plan.replacement_text='오크 원목 티테이블';assert.ok(check(p,c).some(i=>i[2].includes('오크')));
});
