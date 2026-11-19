import test from 'node:test';import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {decisionContext,qualifyAction,ACTION_REQUIREMENTS,DETAIL_LIMIT} from '../mvp-v2-context.mjs';
import {ACTION_CATALOG} from '../generated/action-catalog-v05.mjs';
import {readV2Records,buildMvpV2} from '../mvp-v2.mjs';
import {comparisonInput,modelRequest,fingerprint} from '../mvp-v2-compare.mjs';
const cat={snapshot_id:'snapshot',sales_period_end:'2026-10-27',product_snapshot_at:'2026-10-28'};
const record=()=>({product:{product_id:'ONE',name:'룸미러 십자가',sale_status:'SALE',price:'10000',stock_quantity:'0',detail_text:'원문'.repeat(400)+' 월넛·참죽 옵션',detail_text_status:'available',options:{optionCombinations:[{optionName1:'월넛',stockQuantity:0,price:0,usable:false}]},seo:{sellerTags:[]}},seller_conditions:{goal:'광고 효율 개선',ad_budget_flexibility:'none',promotion_active:false,inventory_quantity:0,advertising_budget_won:'0',notes:'excluded-private-note',customer_email:'excluded-private-email'},advertising:{status:'partial',items:[{product_id:'ONE',verification:'verified',valid_from:'2026-09-10',valid_to:cat.sales_period_end}]},orders:{initial_quantity:{previous:2,recent:1},remaining_quantity:{previous:2,recent:0}}});
const detected=()=>({cases:[],periods:{7:{before:2,recent:1},14:{before:2,recent:1},28:{before:2,recent:1}},advertising:{recent:{cost:12123,purchase_conversions:0},previous:null}});
const action=id=>({...ACTION_CATALOG.actions.find(a=>a.id===id),conditions:[],steps:['현재 설정을 변경'],execution_authority:'preview_only'});
test('all 50 catalog actions have explicit requirements resolved by the context',()=>{
 const c=decisionContext(record(),detected(),cat);
 assert.deepEqual(Object.keys(ACTION_REQUIREMENTS).sort(),ACTION_CATALOG.actions.map(a=>a.id).sort());
 for(const a of ACTION_CATALOG.actions){assert.ok(ACTION_REQUIREMENTS[a.id].length);for(const id of ACTION_REQUIREMENTS[a.id])assert.ok(c.facts[id],a.id+':'+id);}
});
test('full collected detail, options and known seller values survive; zero and false are observed',()=>{
 const c=decisionContext(record(),detected(),cat);
 assert.match(c.product.detail.text,/월넛·참죽/);assert.ok(c.product.detail.sent_characters>301);assert.equal(c.product.detail.truncated,false);
 assert.equal(c.product.options.combinations[0].usable,false);assert.equal(c.product.registered_stock,0);
 for(const id of ['inventory','promotion','seller.advertising_budget_won'])assert.equal(c.facts[id].status,'observed');
 assert.equal(c.facts.promotion.value,false);assert.equal(c.facts.inventory.value,0);
 assert.ok(!JSON.stringify(c).includes('excluded-private'));
});
test('detail truncation and upstream missing status cannot masquerade as complete product coverage',()=>{
 const r=record();r.product.detail_text='가'.repeat(DETAIL_LIMIT+10);const c=decisionContext(r,detected(),cat);
 assert.equal(c.product.detail.sent_characters,DETAIL_LIMIT);assert.equal(c.product.detail.truncated,true);assert.equal(c.facts.detail.status,'partial');
 r.product.detail_text='짧은 발췌';r.product.detail_text_original_length=20000;assert.equal(decisionContext(r,detected(),cat).product.detail.truncated,true);
 r.product.detail_text=null;r.product.detail_text_status='missing';const absent=decisionContext(r,detected(),cat);assert.equal(absent.facts.detail.status,'unknown');
 assert.equal(absent.facts.images.status,'not_collected');
});
test('keyword and review actions become specific data checks; ad totals and link dates never stand in for missing detail',()=>{
 const c=decisionContext(record(),detected(),cat);
 for(const id of ['AD05','AD07','PR05']){const a=qualifyAction(action(id),c);assert.equal(a.task_kind,'data_check');assert.equal(a.readiness.status,'needs_data');assert.ok(a.steps.every(s=>s.includes('확인 →')));assert.ok(!a.steps.includes('현재 설정을 변경'));}
 assert.equal(c.facts.ad_age.value,null);assert.equal(c.facts.query_metrics.value,null);assert.equal(c.ad_link.items[0].valid_from,'2026-09-10');
 const ad=c.facts.ad_recent;assert.equal(ad.value.purchase_conversions,0);assert.deepEqual(ad.period,{start:'2026-10-14',end:'2026-10-27',days:14});
});
test('seller restrictions are enforced in code, independently of any model score',()=>{
 const r=record(),c=decisionContext(r,detected(),cat);assert.equal(qualifyAction(action('AD01'),c).readiness.status,'blocked');
 r.seller_conditions.available_actions=[];const restricted=decisionContext(r,detected(),cat);assert.equal(qualifyAction(action('CT02'),restricted).task_kind,'blocked');
 assert.equal(qualifyAction(action('OB01'),restricted).task_kind,'action_review');
});
test('additional source availability is product/snapshot bound and cannot imply a missing adapter has facts',()=>{
 const r=record();r.product.customer_benefits={reviewPointPolicy:{textReviewPoint:0},customerEmail:'excluded-private'};
 r.source_details={schema_version:'cmo.source-details.v1',product_id:'ONE',snapshot_id:cat.snapshot_id,period:{start:'2026-10-01',end:'2026-10-27'},diagnostics:{search_terms:{status:'available',reason:null,records:[{private_order_id:'excluded-private'}]},ad_current_settings:{status:'available',adgroups:[{dailyBudget:0,useDailyBudget:false,private:'excluded-private'}]}}};
 let c=decisionContext(r,detected(),cat);assert.equal(Object.keys(c.source_availability).length,19);assert.equal(c.source_availability.search_terms.reason,null);assert.equal(c.facts.query_metrics.status,'unknown');assert.equal(c.facts.query_metrics.reason,'captured_but_decision_adapter_not_connected');assert.equal(c.facts.ad_budget_state.status,'partial');assert.equal(c.facts.ad_budget_state.value.adgroups[0].dailyBudget,0);assert.equal(c.facts.review_benefits.value.textReviewPoint,0);assert.ok(!JSON.stringify(c).includes('excluded-private'));
 r.source_details.product_id='OTHER';c=decisionContext(r,detected(),cat);assert.equal(c.source_availability.search_terms.status,'unavailable');assert.equal(c.facts.ad_budget_state.value,null);
});
test('actual SQLite projection preserves later text and seller conditions before building identical model inputs',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE collector_products(product_id TEXT,snapshot_id TEXT,body TEXT); CREATE TABLE product_seller_state(product_id TEXT,body TEXT)');
 const r=record();r.product.name='룸미러 룸미러 십자가';const orders={initial_quantity:{previous:28,recent:28,evidence_refs:['test']},remaining_quantity:{previous:28,recent:27},initial_payment_amount:{previous:280000,recent:280000}};
 const daily=Array.from({length:180},(_,i)=>({date:new Date(Date.parse(cat.sales_period_end+'T00:00:00Z')-i*86400000).toISOString().slice(0,10),status:'complete',initial_quantity:1}));
 const body={context:{product:r.product,analysis:{orders,advertising:r.advertising},periods:{previous:{start:'2026-09-02',end:'2026-09-29'},recent:{start:'2026-09-30',end:'2026-10-27'}}},observations:{order_daily:daily}};
 db.prepare('INSERT INTO collector_products VALUES(?,?,?)').run('ONE','snapshot',JSON.stringify(body));db.prepare('INSERT INTO product_seller_state VALUES(?,?)').run('ONE',JSON.stringify({seller_conditions:r.seller_conditions}));
 const records=await readV2Records({rows:async(sql,...args)=>db.prepare(sql).all(...args)},{id:'snapshot'});
 assert.equal(records[0].product.detail_text,r.product.detail_text);assert.equal(records[0].product.options.optionCombinations[0].usable,false);assert.equal(records[0].orders.remaining_quantity.recent,27);
 const built=buildMvpV2({...cat,items:[{product_id:'ONE',name:r.product.name,sale_status:'SALE',metrics:{paid_quantity:orders.initial_quantity}}]},records,{today:'2026-10-28'}),p=built.top3[0];
 assert.ok(p);assert.equal(p.comparison_context.seller_conditions.ad_budget_flexibility,'none');
 const input=comparisonInput(p);assert.deepEqual(modelRequest('jev',input).state,JSON.parse(modelRequest('gpt',input).input[1].content));
 assert.ok(input.missing_information.every(x=>x.id&&x.status));assert.ok(!JSON.stringify(input).includes('excluded-private'));
 const before=await fingerprint(p,'jev'),changed=structuredClone(p);changed.comparison_context.seller_conditions.goal='목표 변경';assert.notEqual(before,await fingerprint(changed,'jev'));
 assert.ok(p.comparison_candidates.every(a=>a.readiness.status!=='blocked'));
 db.close();
});
