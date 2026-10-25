import test from 'node:test';
import assert from 'node:assert/strict';
import {purchaseAssociations,checkAssociationClaims} from '../purchase-associations.mjs';
const row=(n,order,product,customer=order)=>({line_ref:'line_'+n,order_ref:'ord_'+order,customer_ref:'cust_'+customer,link_status:'linked',product_id:product,initial_quantity:'1',remaining_quantity:'1',initial_payment_amount:'9007199254740993',remaining_payment_amount:'9007199254740993'});
const meta={snapshot_id:'snap_test',start:'2026-10-01',end:'2026-10-01',customer_linkage:{coverage_days:['2026-10-01']}};
const example=()=>[row(1,1,'A'),row(2,1,'B'),row(3,1,'A'),row(4,2,'A'),row(5,3,'B'),row(6,4,'C')];
test('basket denominator uses the whole store, deduplicates options, and direction changes confidence',()=>{
 const a=purchaseAssociations(example(),meta,'A'),b=purchaseAssociations(example(),meta,'B');
 assert.equal(a.metrics.eligible_orders.recent,'4');assert.equal(a.pairs[0].metrics.pair_orders.recent,'1');
 assert.equal(a.pairs[0].metrics.observed_conditional_percent.recent,'50.000000');assert.equal(a.pairs[0].metrics.companion_baseline_percent.recent,'50.000000');assert.equal(a.pairs[0].metrics.lift.recent,'1.000000');
 const more=[...example(),row(7,5,'B')];assert.equal(purchaseAssociations(more,meta,'A').pairs[0].metrics.observed_conditional_percent.recent,'50.000000');assert.equal(purchaseAssociations(more,meta,'B').pairs[0].metrics.observed_conditional_percent.recent,'33.333333');assert.equal(b.pairs[0].assessment,'insufficient_sample');
 assert.equal(/"(?:cust|ord|line)_/.test(JSON.stringify(a)),false);
});
test('a free, returned, incomplete, or unlinked line excludes its entire basket',()=>{
 for(const change of [{initial_payment_amount:'0',remaining_payment_amount:'0'},{remaining_quantity:'0'},{remaining_payment_amount:null},{link_status:'missing_number',customer_ref:null}]){
  const rows=example();Object.assign(rows[1],change);const a=purchaseAssociations(rows,meta,'A');assert.equal(a.status,'no_pairs');assert.equal(a.metrics.eligible_orders.recent,'3');assert.equal(a.metrics.excluded_orders.recent,'1');
 }
});
test('independent customer count prevents repeat checkouts from meeting the exploration threshold',()=>{
 const rows=[];for(let i=1;i<=5;i++){rows.push(row(i*2,i,'A',1));if(i<=3)rows.push(row(i*2+1,i,'B',1));}
 assert.equal(purchaseAssociations(rows,meta,'A').pairs[0].assessment,'insufficient_sample');
 rows.push(row(99,6,'C',6));rows.forEach(r=>r.customer_ref=r.order_ref.replace('ord','cust'));assert.equal(purchaseAssociations(rows,meta,'A').pairs[0].assessment,'experiment_candidate');
 assert.equal(purchaseAssociations([],meta).status,'no_eligible_orders');
});
test('output guard blocks future probabilities, inaccessible ranking and budget changes from association evidence',()=>{
 const ctx={analysis:{customer_purchase:{associations:{}}}},issues=[],issue=(...i)=>issues.push(i);
 checkAssociationClaims({observations:[{statement:'향후 구매 확률을 높입니다.'}],proposals:[{action_code:'ADJUST_PRICE',context_refs:['/analysis/customer_purchase/associations/pairs/0'],execution_plan:null}]},ctx,issue);assert.equal(issues.length,2);
 checkAssociationClaims({proposals:[{reason:'네이버 유사도 높은 고객별 우선 노출을 적용합니다.'}]},ctx,issue);assert.equal(issues.length,3);
 const ok=[];checkAssociationClaims({proposals:[{action_code:'OBSERVE_ORDERS',reason:'함께 소개하는 실험 후보로 검토합니다.',context_refs:['/analysis/customer_purchase/associations/pairs/0']}]},ctx,(...i)=>ok.push(i));assert.equal(ok.length,0);checkAssociationClaims({limitations:['향후 구매 확률을 뜻하지 않습니다.']},ctx,(...i)=>ok.push(i));assert.equal(ok.length,0);
});

test('current pair confirmations and product availability determine introduction readiness',async()=>{
 const {associationDecision}=await import('../purchase-associations.mjs'),rows=[];
 for(let i=1;i<=5;i++){rows.push(row(i*2,i,'A'));if(i<=3)rows.push(row(i*2+1,i,'B'));}rows.push(row(99,6,'C'));
 const a=purchaseAssociations(rows,meta,'A');for(const p of a.pairs){p.anchor_product.facts={sale_status:'SALE'};p.companion_product.facts={sale_status:'SALE'};}
 const state={seller_conditions:{fulfillment_capacity:'enough'},association_answers:[{snapshot_id:meta.snapshot_id,pair_key:'A:B',can_introduce:'yes',independent_purchase:'yes',answered_at:'2026-10-01T12:00:00Z'}]};
 assert.equal(associationDecision(a,state).pairs[0].decision_support.status,'intro_test_ready');
 assert.equal(associationDecision(a,{...state,association_answers:[{...state.association_answers[0],snapshot_id:'old'}]}).pairs[0].decision_support.status,'confirm_first');
 assert.equal(associationDecision(a,{...state,seller_conditions:{fulfillment_capacity:'at_limit'}}).pairs[0].decision_support.status,'confirm_first');
 assert.equal(associationDecision(a,{...state,association_answers:[{...state.association_answers[0],independent_purchase:'no'}]}).pairs[0].decision_support.status,'do_not_introduce');
 const low=structuredClone(a);low.pairs[0].assessment='insufficient_sample';assert.equal(associationDecision(low,state).pairs[0].decision_support.status,'intro_pilot_ready');
 a.pairs[0].companion_product.facts.sale_status='OUTOFSTOCK';assert.equal(associationDecision(a,state).pairs[0].decision_support.status,'do_not_introduce');assert.equal(a.pairs[0].seller_confirmation,undefined);
});
test('relation changes require pair evidence, readiness and denominator tracking; checks remain available',()=>{
 const path='/analysis/customer_purchase/associations/pairs/0',ctx={analysis:{customer_purchase:{associations:{pairs:[{decision_support:{status:'explore_only'}}]}}},seller_conditions:{fulfillment_capacity:'enough',available_actions:['detail']}};
 const p={action_code:'UPDATE_PRODUCT_DESCRIPTION',context_refs:[path],evidence_refs:['E_PURCHASE_ASSOCIATIONS'],execution_plan:{mode:'change',context_refs:[path],follow_up_metric_refs:[path+'/metrics/anchor_orders',path+'/metrics/pair_orders']}};
 const run=()=>{const issues=[];checkAssociationClaims({proposals:[p]},ctx,(...i)=>issues.push(i));return issues;};assert.equal(run()[0][0],'CONDITION_CONFLICT');
 ctx.analysis.customer_purchase.associations.pairs[0].decision_support.status='intro_test_ready';assert.equal(run().length,0);p.execution_plan.follow_up_metric_refs.pop();assert.equal(run().at(-1)[0],'MISSING_CONDITION');
 p.execution_plan.mode='check';assert.equal(run().length,0);p.evidence_refs=[];assert.equal(run().at(-1)[0],'UNKNOWN_REFERENCE');
});

test('confirmed introductions reject recalculation and vague checks, require exact insertion copy',async()=>{
 const {associationDecision}=await import('../purchase-associations.mjs');
 const associations=purchaseAssociations(example(),meta,'A',{A:'성지꽂이',B:'평화십자가'});
 const pair=associations.pairs[0];pair.anchor_product.facts={sale_status:'SALE'};pair.companion_product.facts={sale_status:'SALE'};
 const state={seller_conditions:{fulfillment_capacity:'enough',available_actions:['detail']},association_answers:[{snapshot_id:meta.snapshot_id,pair_key:'A:B',can_introduce:'yes',independent_purchase:'yes'}]};
 const ready=associationDecision(associations,state);
 assert.equal(ready.pairs[0].decision_support.status,'intro_pilot_ready');
 assert.deepEqual(ready.pairs[0].decision_support.pending_seller_information,[]);
 assert.equal(ready.pairs[0].assessment,'insufficient_sample');
 const ctx={product:{detail_text:'성지를 정성스럽게 보관합니다.'},seller_conditions:state.seller_conditions,analysis:{customer_purchase:{associations:ready}}};
 const ref='/analysis/customer_purchase/associations/pairs/0';
 const p={action_code:'OBSERVE_ORDERS',context_refs:[ref],evidence_refs:['E_PURCHASE_ASSOCIATIONS'],steps:['현재 동시 구매 주문 건수를 확인합니다.'],execution_plan:{mode:'check',context_refs:[ref],checks_before_execution:['판매 가능 여부를 확인합니다.']}};
 const result={proposals:[p],limitations:['사례가 적어 효과가 검증되지 않은 소규모 소개 시험입니다.']};
 const run=()=>{const issues=[];checkAssociationClaims(result,ctx,(...i)=>issues.push(i));return issues;};
 assert.equal(run().filter(i=>i[0]==='WEAK_JUSTIFICATION').length,3);
 p.steps=['상품 설명에 함께 살펴볼 상품 문구를 추가합니다.'];p.action_code='UPDATE_PRODUCT_DESCRIPTION';
 p.execution_plan={mode:'change',target:"상세 설명 → '성지를 정성스럽게 보관합니다.' 문단 바로 아래",context_refs:[ref,'/product/detail_text'],current_text_ref:'/product/detail_text',current_text:ctx.product.detail_text,replacement_text:ctx.product.detail_text+'\n\n[함께 살펴볼 상품]\n평화십자가도 함께 살펴보세요.',follow_up_metric_refs:[ref+'/metrics/anchor_orders',ref+'/metrics/pair_orders']};
 assert.deepEqual(run(),[]);
 p.execution_plan.target='상품 상세페이지';assert.ok(run().some(i=>i[0]==='MISSING_CONDITION'));p.execution_plan.target="상세 설명 → '성지를 정성스럽게 보관합니다.' 문단 바로 아래";
 p.execution_plan.replacement_text='평화십자가도 살펴보세요.';assert.ok(run().some(i=>i[0]==='FACT_LOSS'));
 p.execution_plan.replacement_text=ctx.product.detail_text+'\n인기 조합 평화십자가도 함께 살펴보세요.';assert.ok(run().some(i=>i[0]==='UNSUPPORTED_FACT'));
 p.execution_plan.replacement_text=ctx.product.detail_text+'\n다른 상품도 함께 살펴보세요.';assert.ok(run().some(i=>i[0]==='MISSING_CONDITION'));
 result.limitations=[];assert.ok(run().some(i=>i[3]==='/result/limitations'||i[1]==='/result/limitations'));
 // The unknown branch requests only information not present in the data.
 const unconfirmed=associationDecision(associations,{});assert.ok(unconfirmed.pairs[0].decision_support.pending_seller_information.every(r=>!r.includes('/metrics/')));
 ctx.analysis.customer_purchase.associations=unconfirmed;p.action_code='OBSERVE_ORDERS';p.execution_plan={mode:'check',checks_before_execution:[]};p.steps=['실행 이후 동시 구매 주문 건수를 다음 수집 자료로 비교합니다.'];assert.deepEqual(run(),[]);
});

test('hold requests cannot ask for already-computed pair counts, but unknown seller conditions are valid',()=>{
 const ctx={analysis:{customer_purchase:{associations:{pairs:[{decision_support:{workflow_version:'association-intro-2',status:'confirm_first'}}]}}}};
 const issues=[];
 checkAssociationClaims({type:'hold',required_information:['동시 구매 주문 수를 알려주세요.']},ctx,(...i)=>issues.push(i));assert.equal(issues[0][0],'WEAK_JUSTIFICATION');
 const ok=[];checkAssociationClaims({type:'hold',required_information:['두 상품이 증정품이 아닌 독립 선택 구매였는지 알려주세요.']},ctx,(...i)=>ok.push(i));assert.deepEqual(ok,[]);
});

test('seller-confirmed conditions are not requested again while another condition is unknown',()=>{
 const ref='/analysis/customer_purchase/associations/pairs/0';
 const ctx={analysis:{customer_purchase:{associations:{pairs:[{seller_confirmation:{independent_purchase:'yes',can_introduce:'unknown'},decision_support:{workflow_version:'association-intro-2',status:'confirm_first'}}]}}}};
 const run=info=>{const issues=[];checkAssociationClaims({type:'hold',context_refs:[ref],required_information:[info]},ctx,(...i)=>issues.push(i));return issues;};
 assert.equal(run('두 상품은 증정품이 아닌 독립 구매인가요?')[0][0],'WEAK_JUSTIFICATION');
 assert.deepEqual(run('두 상품의 판매 가능 여부를 알려주세요.'),[]);
});

test('introduced literal companion is checked even when model omits every association ref',()=>{
 const name='평화십자가 미니',ref='/analysis/customer_purchase/associations/pairs/0';
 const ctx={analysis:{customer_purchase:{associations:{pairs:[{companion_product:{name},decision_support:{status:'confirm_first'}}]}}},seller_conditions:{fulfillment_capacity:'enough',available_actions:['detail']}};
 const plan={mode:'change',context_refs:[],current_text:'원문입니다.',replacement_text:'원문입니다.\n'+name+'도 함께 살펴보세요.',follow_up_metric_refs:[]};
 const p={action_code:'UPDATE_PRODUCT_DESCRIPTION',context_refs:['/product/detail_text'],evidence_refs:[],execution_plan:plan};
 const issues=[];checkAssociationClaims({proposals:[p]},ctx,(...i)=>issues.push(i));
 assert.ok(issues.some(i=>i[0]==='CONDITION_CONFLICT'));assert.ok(issues.some(i=>i[2].includes(ref)));
 // A companion already present in unchanged source is not a newly introduced recommendation.
 plan.current_text=name+' 설명입니다.';plan.replacement_text=plan.current_text+' 안내를 정리했습니다.';
 const unchanged=[];checkAssociationClaims({proposals:[p]},ctx,(...i)=>unchanged.push(i));assert.deepEqual(unchanged,[]);
});

test('verified literal name numbers are not a blanket exception for a new benefit',async()=>{
 const {copyChecks}=await import('../copy-checks.mjs');
 const name='입체십자가 5종',ctx={product:{detail_text:'원문입니다.'},analysis:{customer_purchase:{associations:{pairs:[{companion_product:{name}}]}}}};
 const plan={mode:'change',current_text_ref:'/product/detail_text',current_text:'원문입니다.',replacement_text:'원문입니다.\n'+name+'도 살펴보세요.'};
 const run=()=>{const issues=[];copyChecks(plan,ctx,{},'/plan',(...i)=>issues.push(i));return issues;};assert.deepEqual(run(),[]);
 plan.replacement_text+='\n5개 무료 증정';assert.ok(run().some(i=>i[0]==='UNSUPPORTED_FACT'));
});
