import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {checkOutput,messages,promptBudget} from '../core.mjs';
import {knownAdMappingChecks,canReadOnlyAdReview,canDraftCopy,copyOpportunities} from '../decision-readiness.mjs';
const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json'));
const ctx=structuredClone(Object.values(data.contexts)[0]);
ctx.product.name='첫영성체 유아세례 선물 평화십자가 목각인형';
ctx.product.sale_status='SALE';ctx.product.detail_text='첫영성체와 유아세례의 기쁜 날, 목각인형을 선물하세요.';
ctx.product.seo={pageTitle:'심상무 작가의 스토리가 있는 특별한 K 십자가 이야기'};
ctx.seller_conditions.goal=null;ctx.seller_conditions.available_actions=null;
const policy=structuredClone(data.output_policy);policy.require_execution_plan=true;
const proposal=()=>({proposal_id:'p1',action_code:'UPDATE_PRODUCT_DESCRIPTION',priority:'medium',title:'검색 제목에 실제 선물 용도와 상품 형태 표시',reason:'검색 제목에는 원문의 첫영성체·유아세례 용도와 목각인형 형태가 빠져 있어 선택 장면을 전달하는 편집 시험입니다.',context_refs:['/product/name','/product/detail_text','/product/seo/pageTitle'],evidence_refs:ctx.product.evidence_refs,hypothesis_refs:[],steps:['현재 검색 페이지 제목을 제안 문구로 바꿉니다.'],intended_outcome:'상품의 선물 용도와 형태를 제목에서 전달',parameters:{price_won:null,budget_change_won:null},execution_plan:{mode:'change',target:'검색 설정의 페이지 제목 ‘'+ctx.product.seo.pageTitle+'’',context_refs:['/product/seo/pageTitle','/product/name','/product/detail_text'],current_text_ref:'/product/seo/pageTitle',current_text:ctx.product.seo.pageTitle,replacement_text:'첫영성체·유아세례 선물 | 평화십자가 목각인형',checks_before_execution:['가격·혜택·판매 옵션은 바꾸지 않습니다.'],completion_check:'검색 페이지 제목에 실제 선물 용도와 목각인형 형태가 표시됩니다.',record_fields:['적용 날짜','실제 수정 문구'],follow_up_metric_refs:['/analysis/orders/initial_quantity']}});
const result=p=>JSON.stringify({result:{type:'proposals',observations:[{observation_id:'o1',statement:'원문에는 선물 용도가 있지만 검색 제목에는 해당 용도가 빠져 있습니다.',context_refs:['/product/name','/product/detail_text','/product/seo/pageTitle'],evidence_refs:ctx.product.evidence_refs,numeric_claims:[]}],hypotheses:[],proposals:[p],limitations:['목표 미정 상태에서 원문에 근거한 편집 초안입니다.']}});
const hold=requests=>({type:'hold',reason_code:'INSUFFICIENT_DATA',message:'확인 필요',context_refs:['/seller_conditions'],required_information:requests});
test('verified ad mapping is not a seller task; actual missing search terms can remain a task',()=>{
 const c=structuredClone(ctx);c.analysis.store_planning={weekly_task_request:{kind:'ad_review',action_code:'REVIEW_AD_SETTINGS'}};c.analysis.advertising.status='partial';c.analysis.advertising.metrics.cost.recent='100';c.analysis.advertising.items=[{product_id:c.product.product_id,verification:'verified'}];
 const p={action_code:'REVIEW_AD_SETTINGS',steps:['채널상품번호가 선택 상품과 일치하는지 확인합니다.'],execution_plan:{checks_before_execution:['검색어 보고서에서 상품 용도와 무관한 검색어를 확인합니다.']}};
 const issues=[];knownAdMappingChecks({type:'proposals',proposals:[p]},c,(...x)=>issues.push(x));assert.equal(issues.length,1);
 p.steps=['이미 검증된 매핑은 유지하고 검색어 보고서를 확인합니다.'];issues.length=0;knownAdMappingChecks({type:'proposals',proposals:[p]},c,(...x)=>issues.push(x));assert.equal(issues.length,0);
 c.analysis.advertising.items[0].verification='unverified';p.steps=['채널상품번호가 선택 상품과 일치하는지 확인합니다.'];knownAdMappingChecks({type:'proposals',proposals:[p]},c,(...x)=>issues.push(x));assert.equal(issues.length,0);
});
test('goal-only hold is rejected when a source-bound draft exists',()=>{assert.equal(copyOpportunities(ctx).length,1);assert.equal(ctx.seller_conditions.goal,null);assert.equal(checkOutput(JSON.stringify({result:hold(['이번 주 상품 운영 목표를 확인해 주세요.'])}),ctx,policy).validation.status,'failed');});
test('null goal allows only source-bound copy; financial actions still require goal',()=>{const p=proposal();assert.equal(canDraftCopy(ctx,p),true);assert.deepEqual(checkOutput(result(p),ctx,policy).validation.issues,[]);for(const action of ['ADJUST_PRICE','ADJUST_AD_BUDGET']){p.action_code=action;assert.equal(canDraftCopy(ctx,p),false);assert.ok(checkOutput(result(p),ctx,policy).validation.issues.some(i=>/미확보: goal/.test(i.message)));}assert.equal(ctx.seller_conditions.goal,null);});
test('permission denial and missing source never authorize a draft',()=>{const c=structuredClone(ctx);c.seller_conditions.available_actions=[];assert.equal(canDraftCopy(c,proposal()),false);c.seller_conditions.available_actions=null;c.product.seo.pageTitle='';assert.equal(canDraftCopy(c),false);});
test('actual missing budget remains a question, not an invented condition',()=>{const c=structuredClone(ctx);c.seller_conditions.advertising_budget_won=null;assert.equal(checkOutput(JSON.stringify({result:hold(['추가 광고 예산은 얼마인가요?'])}),c,policy).validation.status,'passed');});
test('known answers and computed values cannot create a questionless hold',()=>{const c=structuredClone(ctx);c.seller_conditions.goal='안내 표현 정리';assert.equal(checkOutput(JSON.stringify({result:hold(['목표를 알려주세요','변화율을 집계하세요'])}),c,policy).validation.status,'failed');});
test('prompt includes opportunities and stays within budget',()=>{const msg=messages(ctx,data);assert.match(msg[0].content,/copy_opportunities/);assert.doesNotMatch(msg[0].content,/goal이 null이면 목표를 임의로 정하지 말고 result.type=hold/);assert.equal(promptBudget(msg,ctx).within_limit,true);});
test('unknown-goal weekly candidate may yield a bounded independent copy draft; confirmed goals still bind task',()=>{
 const c=structuredClone(ctx);c.analysis.store_planning={weekly_task_request:{action_code:'REVIEW_AD_SETTINGS',follow_up_metrics:[{context_ref:'/analysis/advertising/metrics/cost'}]}};
 assert.deepEqual(checkOutput(result(proposal()),c,policy).validation.issues,[]);
 c.seller_conditions.goal='광고 점검';assert.ok(checkOutput(result(proposal()),c,{...policy,interpretation_mode:'bounded'}).validation.issues.some(i=>i.code==='CONDITION_CONFLICT'));
});
test('one metric-count defect does not generate errors for null and hold branches',()=>{
 const p=proposal();p.execution_plan.follow_up_metric_refs=Array(4).fill('/analysis/orders/initial_quantity');
 const check=checkOutput(result(p),ctx,policy);
 assert.equal(check.validation.issues.length,1);assert.match(check.validation.issues[0].message,/최대 3개.*현재 4개/);assert.equal(check.body,null);
 const c=JSON.parse(result(proposal()));delete c.result.observations;
 assert.ok(checkOutput(JSON.stringify(c),ctx,policy).validation.issues.some(i=>/observations/.test(i.message)));
});
test('provider schema retains the same enforced array bound as the output harness',()=>{
 const walk=n=>{if(n?.properties?.follow_up_metric_refs)return n.properties.follow_up_metric_refs;for(const v of Object.values(n||{})){if(v&&typeof v==='object'){const out=walk(v);if(out)return out;}}};
 assert.equal(walk(data.gemini_schema).maxItems,3);
});

test('unknown goal permits only selected read-only ad inspection; budget changes stay blocked',()=>{
 const c=structuredClone(ctx);c.analysis.store_planning={weekly_task_request:{kind:'ad_review',action_code:'REVIEW_AD_SETTINGS',follow_up_metrics:[{context_ref:'/analysis/orders/initial_quantity'}]}};c.analysis.advertising.status='complete';c.analysis.advertising.metrics.cost.recent='1000';const p=proposal();p.action_code='REVIEW_AD_SETTINGS';p.execution_plan.mode='check';p.execution_plan.current_text_ref=null;p.execution_plan.current_text=null;p.execution_plan.replacement_text=null;assert.equal(canReadOnlyAdReview(c,p),true);assert.ok(!checkOutput(result(p),c,policy).validation.issues.some(i=>/미확보: goal/.test(i.message)));
 p.parameters.budget_change_won='100';assert.equal(canReadOnlyAdReview(c,p),false);assert.ok(checkOutput(result(p),c,policy).validation.issues.some(i=>/미확보: goal/.test(i.message)));
 p.parameters.budget_change_won=null;c.analysis.store_planning.weekly_task_request.kind='other';assert.equal(canReadOnlyAdReview(c,p),false);
});
