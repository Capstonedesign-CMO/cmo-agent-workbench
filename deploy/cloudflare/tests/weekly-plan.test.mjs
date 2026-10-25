import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {buildWeeklyPlan,taskContext,weekStart,weeklyPlan} from '../weekly-plan.mjs';
import {makeContext,mockReply,checkOutput,messages} from '../core.mjs';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../storage.mjs';
const metric=(a,b)=>({previous:String(a),recent:String(b),change_percent:String((b-a)/a*100),status:'complete',unit:'개'});
const item=(id,amount=100)=>({product_id:id,product_ref:'N'+id,name:'세례 선물 '+id,image_url:null,sale_status:'SALE',metrics:{paid_quantity:metric(10,8),payment_amount:metric(amount,amount)},selection:{low_baseline:false,large_order:false,focus:false}});
const product=id=>({product_id:id,detail_text:'원목으로 만든 상품입니다.\n\n세례 선물로 사용하는 상품입니다.',advertising:{status:'unavailable'}});
const catalog=items=>({store_id:'imwood',snapshot_id:'snap_1',items,policy_version:'domain-1',planning:{revision:2,settings:{profile:{objective:'revenue'},selection:{minimum_previous_quantity:5}}}});
test('all products compared, one task per product, at most three; recent revenue is tie breaker',()=>{
 const c=catalog([item('1',10),item('2',400),item('3',200),item('4',300)]),sources={products:['1','2','3','4'].map(product)},before=JSON.stringify(sources);
 const p=buildWeeklyPlan(c,sources,'2026-10-12');
 assert.equal(p.compared_products,4);assert.deepEqual(p.tasks.map(t=>t.product_id),['2','4']);assert.equal(new Set(p.tasks.map(t=>t.product_id)).size,2);
 assert.equal(p.tasks[0].kind,'detail_intro');assert.equal(p.tasks[0].draft,'원목으로 만든 상품입니다.\n\n세례 선물로 사용하는 상품입니다.');assert.equal(JSON.stringify(sources),before);
 assert.equal(p.week.start,'2026-10-12');assert.equal(weekStart('2026-10-18'),'2026-10-12');
});
test('planned, awaiting observation and this-week rejected products cannot be new recommendations',()=>{
 const c=catalog(['1','2','3','4'].map(x=>item(x)));
 const p=buildWeeklyPlan(c,{products:['1','2','3','4'].map(product),executions:[{id:'e1',product_id:'1',state:'planned',proposal:{title:'기존 작업'}},{id:'e2',product_id:'2',state:'executed',executed_at:'2026-10-09T03:00:00Z',proposal:{title:'변경'}}],decisions:[{product_id:'3',choice:'reject',created_at:'2026-10-12T00:00:00Z'}]},'2026-10-12');
 assert.deepEqual(p.tasks.map(t=>t.product_id),['4']);assert.equal(p.pending[1].next_check,'2026-10-17');assert.equal(p.skipped.in_progress,3);
 const due=buildWeeklyPlan(c,{executions:[{id:'e2',product_id:'2',state:'executed',executed_at:'2026-10-01T03:00:00Z',proposal:{title:'변경'}}]},'2026-10-12');assert.equal(due.pending[0].status,'review_due');
});
test('missing, zero/sparse order baselines and large orders do not become decline tasks',()=>{
 const items=['1','2','3'].map(x=>item(x));items[0].metrics.paid_quantity=metric(1,0);items[0].selection.low_baseline=true;items[1].selection.large_order=true;items[2].metrics.paid_quantity={previous:null,recent:null,status:'unavailable'};
 const p=buildWeeklyPlan(catalog(items),{products:items.map(x=>({product_id:x.product_id,detail_text:'원목 상품입니다.'}))},'2026-10-12');assert.equal(p.tasks.length,0);
});
test('HTML line wrapping keeps complete source sentences; an unfinished gift fragment is never a draft',()=>{
 const c=catalog([item('1')]),source={product_id:'1',detail_text:'목공방\n작가의 접이식 독서대를 소개합니다.\n특별한 세례 선물을 하고 싶다면\n작가의 작품을 추천합니다.'};
 const plan=buildWeeklyPlan(c,{products:[source]},'2026-10-12'),task=plan.tasks[0];
 assert.equal(task.source_text,'목공방\n작가의 접이식 독서대를 소개합니다.');
 assert.equal(task.source_fact,'특별한 세례 선물을 하고 싶다면\n작가의 작품을 추천합니다.');
 source.detail_text='목공방\n작가의 접이식 독서대를 소개합니다.\n특별한 세례 선물을 하고 싶다면';
 assert.ok(buildWeeklyPlan(c,{products:[source]},'2026-10-12').tasks.every(t=>t.kind!=='detail_intro'));
});
test('weekly prompt omits unrelated pair text but preserves selected pair beyond the normal three-pair window',async()=>{
 const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json')),ctx=await makeContext(data,'1001',{});
 ctx.analysis.customer_purchase={associations:{coverage_status:'partial',total_pair_count:4,metrics:{eligible_orders:{recent:'98',unit:'건',status:'complete'}},pairs:Array.from({length:4},(_,i)=>({pair_key:String(i),companion_product:{name:'상품 '+i,detail_text:'원문'.repeat(1000)}}))}};
 ctx.analysis.store_planning={weekly_task_request:{kind:'sales_review'}};
 data.output_policy.interpretation_mode='bounded';
 const before=JSON.stringify(ctx),sent=()=>JSON.parse(messages(ctx,data)[1].content.split('\n')[1]);
 assert.deepEqual(sent().analysis.customer_purchase.associations.pairs,[]);
 assert.equal(sent().analysis.customer_purchase.associations.coverage_status,'partial');
 assert.equal(sent().analysis.customer_purchase.associations.metrics.eligible_orders.recent,'98');
 assert.match(sent().analysis.customer_purchase.associations.prompt_scope,/없다는 뜻이 아닙니다/);
 assert.equal(JSON.stringify(ctx),before);
 ctx.analysis.store_planning.weekly_task_request={kind:'pair_intro',relationship:{pair_key:'3'}};
 assert.deepEqual(sent().analysis.customer_purchase.associations.pairs.map(p=>p.pair_key),['3']);
});
test('known forbidden changes, off-sale products and unsupported source claims are excluded',()=>{
 const c=catalog([item('1'),item('2'),item('3')]);c.items[1].sale_status='OUTOFSTOCK';
 const p=buildWeeklyPlan(c,{products:[product('1'),product('2'),{product_id:'3',detail_text:'원목으로 만든 상품입니다.'}],states:[{product_id:'1',seller_conditions:{available_actions:[]}}]},'2026-10-12');
 assert.equal(p.tasks.length,1);assert.equal(p.tasks[0].product_id,'3');assert.equal(p.tasks[0].kind,'sales_review');assert.equal(p.tasks[0].draft,undefined);assert.equal(p.skipped.not_on_sale,1);
});
test('zero conversions is observed ad review, unavailable conversions never become zero',()=>{
 const c=catalog([item('1'),item('2')]);const products=['1','2'].map(id=>({product_id:id,advertising:{status:'partial',metrics:{cost:{status:'partial',recent:'1000'},purchase_conversions:{status:'partial',recent:id==='1'?'0':null}}}}));
 const p=buildWeeklyPlan(c,{products},'2026-10-12');assert.equal(p.tasks.length,1);assert.equal(p.tasks[0].action_code,'REVIEW_AD_SETTINGS');assert.match(p.tasks[0].limitations[0],/중단.*확정하지/);
});
test('selected task becomes immutable saved Context input; stale task IDs are rejected',()=>{
 const plan=buildWeeklyPlan(catalog([item('1')]),{products:[product('1')]},'2026-10-12');const data={contexts:{'1':{analysis:{store_planning:{profile:{objective:'revenue'}}}}}};
 const out=taskContext(data,plan,plan.tasks[0].task_id);assert.equal(out.contexts['1'].analysis.store_planning.weekly_task_request.compared_products,1);assert.equal(data.contexts['1'].analysis.store_planning.weekly_task_request,undefined);assert.throws(()=>taskContext(data,plan,'old'),/갱신/);
});
test('seller view escapes source, labels drafts, exposes metrics and next check without auto calling model',()=>{
 const window={},ctx=vm.createContext({window,icon:()=>'',state:{screen:'other'},liveApi:async()=>plan,render:()=>{}});
 const plan=buildWeeklyPlan(catalog([item('1')]),{products:[product('1')]},'2026-10-12');plan.tasks[0].reason='<img onerror=x>';plan.tasks[0].draft='HIDDEN_CONTENT_DRAFT';vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/weekly-plan.js','utf8'),ctx);
 return window.CMOWeekly.load().then(()=>{const html=window.CMOWeekly.render();assert.match(html,/&lt;img/);assert.doesNotMatch(html,/<img onerror|HIDDEN_CONTENT_DRAFT/);assert.match(html,/실행안 검토 전/);assert.match(html,/적용 후 8일째/);assert.match(html,/실행안 검토/);});
});
test('output harness blocks unrelated action and missing follow-up; selected task survives prompt serialization',async()=>{
 const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json'));
 const ctx=await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}});
 const raw=JSON.parse(mockReply(ctx));
 ctx.analysis.store_planning={weekly_task_request:{task_id:'test',action_code:'UPDATE_PRODUCT_DESCRIPTION',follow_up_metrics:[{context_ref:'/analysis/orders/initial_quantity'}]}};
 data.output_policy.interpretation_mode='bounded';
 const check=checkOutput(JSON.stringify(raw),ctx,data.output_policy);
 assert.ok(check.validation.issues.some(i=>i.code==='CONDITION_CONFLICT'&&/이번 주/.test(i.message)));
 raw.result.proposals[0].execution_plan.follow_up_metric_refs=[];
 assert.ok(checkOutput(JSON.stringify(raw),ctx,data.output_policy).validation.issues.some(i=>i.path.endsWith('follow_up_metric_refs')));
 assert.equal(JSON.parse(messages(ctx,data)[1].content.split('\n')[1]).analysis.store_planning.weekly_task_request.task_id,'test');
});
test('weekly plan reads actual migration columns and stays read-only across catalog + execution joins',async()=>{
 const sql=new DatabaseSync(':memory:');for(const n of fs.readdirSync('migrations').filter(n=>n.endsWith('.sql')).sort())sql.exec(fs.readFileSync('migrations/'+n,'utf8'));
 const db=new Store({prepare:q=>({bind:(...args)=>({all:async()=>({results:sql.prepare(q).all(...args)})}),all:async()=>({results:sql.prepare(q).all()})})});
 const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json')),c=structuredClone(data.contexts['1001']);
 c.product.detail_text=product('1001').detail_text;c.product.name='세례 선물';c.product.sale_status='SALE';
 const meta={id:'s1',snapshot_id:c.snapshot_id,product_ids:['1001'],store_id:'imwood',start:c.periods.previous.start,end:c.periods.recent.end,collected_at:'2026-10-12T00:00:00Z'};
 sql.prepare('INSERT INTO collector_snapshots VALUES (?,?,?)').run(meta.id,'published',JSON.stringify(meta));
 sql.prepare('INSERT INTO collector_products VALUES (?,?,?)').run(meta.id,'1001',JSON.stringify({context:c,marketing_source:data.marketing_sources['1001'],observations:{order_daily:[]}}));
 const before=sql.prepare('SELECT total_changes() AS n').get().n;
 const plan=await weeklyPlan(db,meta,data,{policy:data.domain,policy_digest:'digest'});
 assert.equal(plan.compared_products,1);assert.equal(plan.tasks.length,1);assert.equal(sql.prepare('SELECT total_changes() AS n').get().n,before);sql.close();
});
