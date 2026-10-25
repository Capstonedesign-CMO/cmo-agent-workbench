import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
import {Store} from '../storage.mjs';
import api from '../api.mjs';
import {executionObservation,labDashboard,saveLabReview} from '../lab.mjs';
globalThis.crypto ||= webcrypto;
const meta={id:'sync_lab',snapshot_id:'snap_lab',store_id:'imwood',product_ids:['1'],start:'2026-08-01',end:'2026-08-31',collected_at:'2026-09-01T00:00:00Z'};
const execution={id:'exe_lab',store_id:'imwood',product_id:'1',context_id:'ctx_lab',revision:1,state:'executed',executed_at:'2026-08-15T09:00:00+09:00',change_description:'혜택 안내 수정',concurrent_changes:[],proposal:{title:'리뷰 이벤트 안내 수정'}};
const record=()=>({product:{name:'원목 선물'},observations:{order_daily:Array.from({length:31},(_,i)=>({date:'2026-08-'+String(i+1).padStart(2,'0'),status:'complete',initial_quantity:i===14?'999':i<14?'1':'2',initial_payment_amount:i===14?'999999':i<14?'0.100001':'0.200002'})),advertising_daily:[]}});
function environment(){
 const c=new DatabaseSync(':memory:');for(const name of fs.readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort())c.exec(fs.readFileSync('migrations/'+name,'utf8'));
 const binding={prepare:sql=>stmt(sql,[]),async batch(items){c.exec('BEGIN');try{const rows=[];for(const s of items)rows.push(await s.run());c.exec('COMMIT');return rows;}catch(e){c.exec('ROLLBACK');throw e;}}};
 function stmt(sql,args){return {bind:(...values)=>stmt(sql,values),all:async()=>({results:c.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(c.prepare(sql).run(...args).changes)}})};}
 c.prepare('INSERT INTO contexts VALUES (?,?)').run('ctx_lab',JSON.stringify({seller_conditions:{goal:'납기 유지'}}));
 c.prepare('INSERT INTO generations(id,context_id,body) VALUES (?,?,?)').run('gen_lab','ctx_lab','{}');
 c.prepare('INSERT INTO decisions VALUES (?,?,?,?,?,?,?)').run('dec_lab','gen_lab','p1','1','imwood','decision_key','{}');
 c.prepare('INSERT INTO executions VALUES (?,?,?,?,?,?,?)').run(execution.id,'dec_lab','1','imwood',1,'execution_key',JSON.stringify(execution));
 c.prepare('INSERT INTO collector_snapshots VALUES (?,?,?)').run(meta.id,'published',JSON.stringify(meta));
 c.prepare('INSERT INTO collector_active VALUES (?,?)').run('imwood',meta.id);
 c.prepare('INSERT INTO collector_products VALUES (?,?,?)').run(meta.id,'1',JSON.stringify({context:{product:{name:'원목 선물'}},observations:record().observations}));
 return {db:new Store(binding),c,binding};
}
test('equal periods exclude the application day, preserve decimals and do not fabricate ads',()=>{
 const o=executionObservation(execution,record(),meta,7,'2026-09-01');
 assert.deepEqual(o.period,{days:7,before_start:'2026-08-08',before_end:'2026-08-14',after_start:'2026-08-16',after_end:'2026-08-22'});
 assert.equal(o.metrics[0].previous,'7');assert.equal(o.metrics[0].recent,'14');assert.equal(o.metrics[0].change_percent,'100.000000');
 assert.equal(o.metrics[1].previous,'0.700007');assert.equal(o.metrics[1].recent,'1.400014');
 assert.equal(o.status,'ready');assert.equal(o.metrics[2].status,'unavailable');assert.equal(o.metrics[2].recent,null);
});
test('zero is observed, missing and duplicate days are unavailable',()=>{
 const r=record();r.observations.order_daily.forEach(row=>row.initial_quantity='0');
 const zero=executionObservation(execution,r,meta,7,'2026-09-01');
 assert.equal(zero.metrics[0].recent,'0');assert.equal(zero.metrics[0].change_percent,null);assert.equal(zero.low_volume,true);
 r.observations.order_daily[20].status='unavailable';
 const missing=executionObservation(execution,r,meta,7,'2026-09-01');assert.equal(missing.status,'insufficient');assert.equal(missing.metrics[0].recent,null);assert.equal(missing.metrics[0].after_coverage.complete_days,6);
 const duplicate=record();duplicate.observations.order_daily.push(duplicate.observations.order_daily[7]);
 assert.equal(executionObservation(execution,duplicate,meta,7,'2026-09-01').metrics[0].previous,null);
});
test('future periods never expose incomplete totals as final results; execution uses Korea date',()=>{
 const o=executionObservation(execution,record(),meta,7,'2026-08-20');assert.equal(o.status,'collecting');assert.equal(o.metrics[0].recent,null);assert.equal(o.next_check,'2026-08-23');
 const korea=executionObservation({...execution,executed_at:'2026-08-14T16:00:00Z'},record(),meta,7,'2026-09-01');assert.equal(korea.period.after_start,'2026-08-16');
 const planned=executionObservation({...execution,state:'planned',executed_at:null},record(),meta);assert.equal(planned.status,'planned');assert.deepEqual(planned.metrics,[]);
});
test('dashboard is read-only, separates planned and catches overlapping product changes',async()=>{
 const {db,c}=environment();
 const planned={...execution,id:'exe_planned',state:'planned',executed_at:null};
 c.prepare('INSERT INTO executions VALUES (?,?,?,?,?,?,?)').run(planned.id,'dec_lab','1','imwood',1,'planned_key',JSON.stringify(planned));
 const other={...execution,id:'exe_other',executed_at:'2026-08-18T00:00:00+09:00',proposal:{title:'가격 수정'}};
 c.prepare('INSERT INTO executions VALUES (?,?,?,?,?,?,?)').run(other.id,'dec_lab','1','imwood',1,'other_key',JSON.stringify(other));
 const result=await labDashboard(db,meta,7,'2026-09-01');assert.equal(result.summary.ready,2);assert.equal(result.summary.planned,1);
 assert.equal(result.items.find(i=>i.execution.id===execution.id).overlapping_executions[0].title,'가격 수정');
 assert.equal(c.prepare('SELECT COUNT(*) n FROM performance_reviews').get().n,0);
});
test('review persists API provenance and human conditions, retry is idempotent and case connects to input',async()=>{
 const {db,c}=environment();const body={days:7,snapshot_id:meta.snapshot_id,execution_revision:1,confirmed:true,concurrent_changes:['할인·행사'],note:'행사도 함께 했어요.',idempotency_key:'lab_review_key'};
 const saved=await saveLabReview(db,meta,execution.id,body);
 assert.equal(saved.performance_review.source,'collector_snapshot');assert.equal(saved.performance_review.comparison.paid_quantity.recent,'14');
 assert.match(saved.case.case.observation_evidence,/snap_lab/);assert.deepEqual(saved.case.case.concurrent_changes,['할인·행사']);
 const again=await saveLabReview(db,meta,execution.id,body);assert.equal(again.case.id,saved.case.id);
 assert.equal(c.prepare('SELECT COUNT(*) n FROM performance_reviews').get().n,1);
 assert.equal((await labDashboard(db,meta,7,'2026-09-01')).summary.reviewed,1);
 const e={DB:db.db,ASSETS:{fetch:async url=>{const path='.cloud-data'+new URL(url).pathname;return fs.existsSync(path)?Response.json(JSON.parse(fs.readFileSync(path,'utf8'))):new Response('',{status:404});}}};
 const cases=await api.fetch(new Request('https://test/products/1/cases?store_id=imwood'),e);assert.equal(cases.status,200);assert.equal((await cases.json()).items[0].case_id,saved.case.id);
});
test('stale snapshots, unconfirmed actions and unfinished data cannot create learned cases',async()=>{
 const {db,c}=environment();const body={days:7,snapshot_id:meta.snapshot_id,execution_revision:1,confirmed:true,concurrent_changes:['잘 모르겠어요'],note:'',idempotency_key:'lab_review_key'};
 await assert.rejects(()=>saveLabReview(db,meta,execution.id,{...body,snapshot_id:'stale'}),e=>e.status===409);
 await assert.rejects(()=>saveLabReview(db,meta,execution.id,{...body,confirmed:false}),e=>e.status===422);
 await assert.rejects(()=>saveLabReview(db,meta,execution.id,{...body,execution_revision:0}),e=>e.status===409);
 await assert.rejects(()=>saveLabReview(db,meta,execution.id,{...body,days:9}),e=>e.status===422);
 const r=record();r.observations.order_daily=[];c.prepare('UPDATE collector_products SET body=?').run(JSON.stringify({context:{product:{name:'原木'}},observations:r.observations}));
 await assert.rejects(()=>saveLabReview(db,meta,execution.id,body),e=>e.status===409);assert.equal(c.prepare('SELECT COUNT(*) n FROM cases').get().n,0);
});
test('lab route returns persisted executions and validates periods without a model call',async()=>{
 const {db}=environment(),e={DB:db.db,ASSETS:{fetch:async url=>{const path='.cloud-data'+new URL(url).pathname;return fs.existsSync(path)?Response.json(JSON.parse(fs.readFileSync(path,'utf8'))):new Response('',{status:404});}}};
 const response=await api.fetch(new Request('https://test/mvp/lab?days=7'),e);assert.equal(response.status,200);assert.equal((await response.json()).items[0].execution.id,execution.id);
 assert.equal((await api.fetch(new Request('https://test/mvp/lab?days=8'),e)).status,422);
});
test('UI escapes seller text and displays an honest empty state',()=>{
 const ctx=vm.createContext({window:{},state:{screen:'other'},liveCatalog:{items:[]},esc:s=>String(s).replace(/</g,'&lt;'),icon:()=>'',fmt:String,render:()=>{},liveApi:async()=>({days:7,items:[],summary:{planned:0,observing:0,ready:0,reviewed:0}})});
 vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/lab.js','utf8'),ctx);
 const lab=ctx.window.CMOExperimentLab;assert.match(lab.render(),/첫 시도를 기다리고 있어요/);
 ctx.liveApi=async()=>({days:7,items:[{execution:{...execution,proposal:{title:'<script>bad</script>'},change_description:'<script>bad</script>'},product_name:'상품',observation:executionObservation({...execution,state:'planned',executed_at:null},null,null),cases:[],reviews:[],overlapping_executions:[],verification:null}],summary:{planned:1,observing:0,ready:0,reviewed:0}});
 return lab.load().then(()=>{const html=lab.render();assert.match(html,/&lt;script>/);assert.doesNotMatch(html,/<script>/);});
});
