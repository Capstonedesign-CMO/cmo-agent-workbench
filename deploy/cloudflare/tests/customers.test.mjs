import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
import {Store} from '../storage.mjs';
import {validCustomerMetadata,ingestCustomerBatch,customerCommitCheck,summarizePurchases,customerSummary,addCustomerContext} from '../customers.mjs';
import {syncRoute} from '../collector-sync.mjs';
import {checkOutput,messages} from '../core.mjs';
import {generation} from '../generated/validators.mjs';
globalThis.crypto||=webcrypto;
class DB{
 constructor(){this.c=new DatabaseSync(':memory:');for(const f of fs.readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort())this.c.exec(fs.readFileSync('migrations/'+f,'utf8'));}
 prepare(sql){return this.stmt(sql,[]);}
 stmt(sql,args){if(args.length>100)throw Error('D1 binding limit');return {bind:(...v)=>this.stmt(sql,v),all:async()=>({results:this.c.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(this.c.prepare(sql).run(...args).changes)}})};}
 async batch(items){this.c.exec('BEGIN');try{const r=[];for(const i of items)r.push(await i.run());this.c.exec('COMMIT');return r;}catch(e){this.c.exec('ROLLBACK');throw e;}}
}
const ref=(prefix,n)=>prefix+'_'+String(n).padStart(64,'0');
const row=(n=1,customer=1,order=1,product='1001')=>({line_ref:ref('line',n),customer_ref:ref('cust',customer),order_ref:ref('ord',order),link_status:'linked',product_id:product,payment_date:'2026-10-01',initial_quantity:'2',remaining_quantity:'1',initial_payment_amount:'9007199254740993',remaining_payment_amount:'50'});
const meta=(count=3)=>({id:'sync_'+'a'.repeat(24),snapshot_id:'snap_'+'a'.repeat(24),store_id:'imwood',product_ids:['1001','1002'],start:'2026-10-01',end:'2026-10-02',as_of:'2026-10-03',collected_at:'2026-10-03T00:00:00Z',customer_linkage:{version:'customer-purchases-1.0.0',key_version:'v1',source_field:'ordererNo',row_count:count,batch_count:Math.ceil(count/250),coverage_days:['2026-10-01','2026-10-02']}});
async function setup(count=3){const s=new Store(new DB());const m=meta(count);await syncRoute(s,['collector','snapshots'],'POST',m);return {s,m:{...m,status:'uploading'}};}
test('customers are deduplicated across lines, repeated checkouts and products; amounts stay exact',()=>{
 const rows=[row(1),row(2,1,1,'1002'),row(3,1,2),row(4,2,3)],d=summarizePurchases(rows,meta(4),null,true);
 assert.equal(d.customer_count,2);assert.equal(d.checkout_count,3);assert.equal(d.repeat_customer_count,1);
 assert.equal(d.initial_payment_amount,'36028797018963972');assert.equal(d.remaining_payment_amount,'200');
 assert.equal(d.profiles[0].product_count,2);assert.equal(d.groups[0].customer_count,1);assert.equal(d.groups[1].checkout_count,2);
 assert.equal(d.metrics.customer_count.recent,'2');assert.equal(d.metrics.customer_count.unit,'명');
 const selected=summarizePurchases(rows,meta(4),'1002',true);assert.equal(selected.customer_count,1);assert.equal(selected.repeat_customer_count,0);
});
test('missing customer linkage and incomplete coverage never become new customers or missing monetary zero',()=>{
 const r=row(2);r.customer_ref=null;r.link_status='missing_number';const a=row(1);a.remaining_payment_amount=null;
 const m=meta(2);m.customer_linkage.coverage_days=['2026-10-01'];const d=summarizePurchases([a,r],m);
 assert.equal(d.status,'partial');assert.equal(d.customer_count,1);assert.equal(d.coverage.unlinked_product_order_rows,1);assert.equal(d.remaining_payment_amount,null);
 assert.equal(summarizePurchases([],null).status,'not_collected');assert.equal(summarizePurchases([],meta(0)).customer_count,0);
});
test('strict import rejects identity fields, duplicated rows, masked references and partial upload commit',async()=>{
 const {s,m}=await setup(1);
 for(const r of [{...row(),ordererNo:'1234567'},{...row(),customer_ref:'customer***'},{...row(),remaining_quantity:'3'},{...row(),payment_date:'2026-09-30'}])await assert.rejects(()=>ingestCustomerBatch(s,m,'0',{rows:[r]}));
 await assert.rejects(()=>customerCommitCheck(s,m));
 await ingestCustomerBatch(s,m,'0',{rows:[row()]});await customerCommitCheck(s,m);
 await ingestCustomerBatch(s,m,'0',{rows:[row()]});assert.equal((await s.rows('SELECT COUNT(*) AS n FROM customer_purchases'))[0].n,1);
 await assert.rejects(()=>ingestCustomerBatch(s,m,'0',{rows:[row(2)]}));
 assert.equal(validCustomerMetadata({...m.customer_linkage,raw_customer_number:'123'},m),false);
});
test('API-derived aggregates enter Context but individual customer and order references never enter prompt',async()=>{
 const {s,m}=await setup(3);await ingestCustomerBatch(s,m,'0',{rows:[row(1),row(2,1,2),row(3,2,3)]});
 const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json','utf8')),ctx=data.contexts['1001'];
 ctx.snapshot_id=m.snapshot_id;await s.run('INSERT INTO collector_products(snapshot_id,product_id,body) VALUES (?,?,?)',m.id,'1001',JSON.stringify({context:ctx}));
 const enriched=await addCustomerContext(s,m,{context:ctx},data),c=enriched.contexts['1001'];
 assert.equal(c.analysis.customer_purchase.customer_count,2);assert.equal(c.analysis.customer_purchase.repeat_customer_count,1);
 assert.ok(c.evidence.some(e=>e.evidence_id==='E_CUSTOMER_PURCHASES'));
 assert.equal(generation({context:c}),true,JSON.stringify(generation.errors));
 assert.equal(JSON.stringify(c.analysis.customer_purchase).includes('cust_'),false);assert.equal(/(?:cust|ord|line)_[a-f0-9]{64}/.test(JSON.stringify(messages(c,data))),false);
 const d=await customerSummary(s,m,null,true);assert.equal(d.profiles.length,2);
 const answer={result:{type:'proposals',observations:[{observation_id:'o1',statement:'구매자 집계를 확인했습니다.',context_refs:['/analysis/customer_purchase/metrics/customer_count'],evidence_refs:['E_CUSTOMER_PURCHASES'],numeric_claims:[{metric_ref:'/analysis/customer_purchase/metrics/customer_count',field:'recent',value:'2',unit:'명'}]}],hypotheses:[],proposals:[],limitations:[]}};
 // Use an existing valid proposal response, replacing only its observations.
 const sample=JSON.parse(fs.readFileSync('../../contracts/output-v1.1/examples/decision-llm.json','utf8'));sample.result.observations=answer.result.observations;
 assert.equal(checkOutput(JSON.stringify(sample),c,data.output_policy).validation.issues.some(x=>x.code==='VALUE_MISMATCH'),false);
 sample.result.observations[0].numeric_claims[0].value='3';assert.ok(checkOutput(JSON.stringify(sample),c,data.output_policy).validation.issues.some(x=>x.code==='VALUE_MISMATCH'));
});
test('conflicting customer references on one checkout block snapshot publication',async()=>{
 const {s,m}=await setup(2);await ingestCustomerBatch(s,m,'0',{rows:[row(1,1,1),row(2,2,1)]});await assert.rejects(()=>customerCommitCheck(s,m));
});

test('inconsistent payment days on one checkout block publication',async()=>{
 const {s,m}=await setup(2);const second=row(2,1,1);second.payment_date='2026-10-02';await ingestCustomerBatch(s,m,'0',{rows:[row(1),second]});await assert.rejects(()=>customerCommitCheck(s,m));
});

test('full 250-row customer batch stays below D1 parameter and invocation limits',async()=>{
 const {s,m}=await setup(250),rows=Array.from({length:250},(_,i)=>row(i+1,i+1,i+1));const original=s.db.batch.bind(s.db);s.db.batch=async statements=>{assert.equal(statements.length,2);return original(statements);};
 await ingestCustomerBatch(s,m,'0',{rows});await customerCommitCheck(s,m);assert.equal((await s.rows('SELECT COUNT(*) AS n FROM customer_purchases'))[0].n,250);await ingestCustomerBatch(s,m,'0',{rows});
});

test('selected Context retains all-store basket denominator and grounded association numeric claims',async()=>{
 const {s,m}=await setup(4);const paid=r=>({...r,remaining_quantity:r.initial_quantity,remaining_payment_amount:r.initial_payment_amount});
 await ingestCustomerBatch(s,m,'0',{rows:[paid(row(1,1,1)),paid(row(2,1,1,'1002')),paid(row(3,2,2)),paid(row(4,3,3,'1002'))]});
 const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json','utf8')),ctx=data.contexts['1001'];
 const enriched=await addCustomerContext(s,m,{context:ctx},data),c=enriched.contexts['1001'],a=c.analysis.customer_purchase.associations;
 assert.equal(a.metrics.eligible_orders.recent,'3');assert.equal(a.pairs[0].metrics.lift.recent,'0.750000');
 assert.equal(generation({context:c}),true,JSON.stringify(generation.errors));
 assert.ok(c.evidence.some(e=>e.evidence_id==='E_PURCHASE_ASSOCIATIONS'));
 const sample=JSON.parse(fs.readFileSync('../../contracts/output-v1.1/examples/decision-llm.json','utf8'));
 sample.result.observations=[{observation_id:'o1',statement:'함께 구매한 이력을 확인했습니다.',context_refs:['/analysis/customer_purchase/associations/pairs/0'],evidence_refs:['E_PURCHASE_ASSOCIATIONS'],numeric_claims:[{metric_ref:'/analysis/customer_purchase/associations/pairs/0/metrics/lift',field:'recent',value:'0.750000',unit:'배'}]}];
 assert.equal(checkOutput(JSON.stringify(sample),c,data.output_policy).validation.issues.some(x=>x.code==='VALUE_MISMATCH'),false);
 sample.result.observations[0].numeric_claims[0].value='2.000000';assert.ok(checkOutput(JSON.stringify(sample),c,data.output_policy).validation.issues.some(x=>x.code==='VALUE_MISMATCH'));
 const prompt=messages(c,enriched);assert.equal(/(?:cust|ord|line)_[a-f0-9]{64}/.test(JSON.stringify(prompt)),false);assert.equal(JSON.parse(prompt[0].content.split('\n적용 지침:\n')[1]).available_context_refs.paths.analysis.customer_purchase.associations.pairs['0'].metrics.lift,true);assert.equal(c.analysis.customer_purchase.associations.pairs.length,1);
});

test('companion facts and seller confirmations enter product Context without customer identifiers',async()=>{
 const {s,m}=await setup(4),paid=r=>({...r,remaining_quantity:r.initial_quantity,remaining_payment_amount:r.initial_payment_amount});
 await ingestCustomerBatch(s,m,'0',{rows:[paid(row(1,1,1)),paid(row(2,1,1,'1002')),paid(row(3,2,2)),paid(row(4,3,3,'1002'))]});
 const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json','utf8')),ctx=data.contexts['1001'];
 for(const pid of m.product_ids)await s.run('INSERT INTO collector_products VALUES (?,?,?)',m.id,pid,JSON.stringify({context:{product:{product_id:pid,name:pid==='1002'?'함께 산 상품':'선택 상품',sale_status:pid==='1002'?'OUTOFSTOCK':'SALE',detail_text:'확보한 설명',collected_at:m.collected_at}}}));
 const state={seller_conditions:{fulfillment_capacity:'enough'},association_answers:[{snapshot_id:m.snapshot_id,pair_key:'1001:1002',can_introduce:'yes',independent_purchase:'yes',answered_at:m.collected_at}]};await s.run('INSERT INTO product_seller_state VALUES (?,?,?)','1001',1,JSON.stringify(state));
 const c=(await addCustomerContext(s,m,{context:ctx},data)).contexts['1001'],p=c.analysis.customer_purchase.associations.pairs[0];
 assert.equal(p.companion_product.name,'함께 산 상품');assert.equal(p.companion_product.facts.sale_status,'OUTOFSTOCK');assert.equal(p.companion_product.facts.detail_text_excerpt,'확보한 설명');assert.equal(p.decision_support.status,'do_not_introduce');assert.equal(p.seller_confirmation.independent_purchase,'yes');
 const prompt=JSON.stringify(messages(c,data));assert.ok(prompt.includes('OUTOFSTOCK'));assert.ok(prompt.includes('1001:1002'));assert.equal(/(?:cust|ord|line)_[a-f0-9]{64}/.test(prompt),false);assert.equal(generation({context:c}),true,JSON.stringify(generation.errors));
});
