import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {FORECAST_METHOD,FORECAST_SCHEMA,validatedForecast} from '../mvp-v2-forecast.mjs';
import {detectCases,buildMvpV2} from '../mvp-v2.mjs';
import {comparisonInput,modelRequest,fingerprint} from '../mvp-v2-compare.mjs';
const day=n=>new Date(Date.parse('2026-10-28T00:00:00Z')+n*86400000).toISOString().slice(0,10);
function fixture(){
 const record={product:{product_id:'ONE',name:'원목 십자가',sale_status:'SALE',collected_at:'2026-10-29',detail_text:'상품 상세 '.repeat(80)},order_daily:Array.from({length:180},(_,i)=>({date:day(i-179),status:'complete',initial_quantity:1}))};
 const catalog={snapshot_id:'snap-test',sales_period_end:day(0),product_snapshot_at:'2026-10-29',items:[{product_id:'ONE',name:record.product.name,sale_status:'SALE',metrics:{paid_quantity:{previous:28,recent:28}}}]};
 const window=(start,actual)=>{const points=Array.from({length:14},(_,i)=>({date:day(start+i),prediction:1,lower:.5,upper:1.5,...(actual?{actual:1}:{})}));return {training_start:day(-179),training_end:day(start-1),start:day(start),end:day(start+13),points,expected_total:14,...(actual?{actual_total:14}:{})};};
 record.prophet_forecast={schema:FORECAST_SCHEMA,method:FORECAST_METHOD,snapshot_id:catalog.snapshot_id,product_id:'ONE',source_end:day(0),generated_at:'2026-10-29T00:00:00Z',status:'ready',settings:{weekly_seasonality:1,yearly_seasonality:false,daily_seasonality:false,seasonality_prior_scale:1,interval_width:.8,uncertainty_samples:200},source_series:record.order_daily.map(r=>[r.date,r.initial_quantity]),retrospective:window(-13,true),future:window(1,false)};
 return {record,catalog};
}
test('Prophet windows use pre-period training and separate future predictions',()=>{const {record,catalog}=fixture(),f=validatedForecast(record,catalog);assert.equal(f.status,'ready');assert.equal(f.retrospective.training_end,day(-14));assert.equal(f.future.training_end,day(0));assert.ok(f.retrospective.training_end<f.retrospective.start);assert.ok(f.future.training_end<f.future.start);assert.equal(f.future.points.length,14);});
test('reject another snapshot/product, changed orders, leaky training and invalid intervals',()=>{
 for(const change of [r=>r.prophet_forecast.snapshot_id='other',r=>r.prophet_forecast.product_id='OTHER',r=>r.order_daily.at(-1).initial_quantity=4,r=>r.prophet_forecast.retrospective.training_end=day(0),r=>r.prophet_forecast.future.points[0].lower=4,r=>r.prophet_forecast.settings.weekly_seasonality=3,r=>r.order_daily.push({...r.order_daily[0]}),r=>r.prophet_forecast.retrospective.actual_total=99]){
  const {record,catalog}=fixture();change(record);assert.equal(validatedForecast(record,catalog).status,'unavailable');
 }
});
test('missing forecast falls back without deleting deterministic sales or advertising cases',()=>{const {record,catalog}=fixture();delete record.prophet_forecast;for(const r of record.order_daily)if(r.date>day(-14))r.initial_quantity=0;const d=detectCases(record,catalog);assert.equal(d.forecast.status,'unavailable');assert.ok(d.cases.some(c=>c.id==='A06'));assert.ok(!d.cases.some(c=>c.id.startsWith('H')));assert.equal(d.baseline.expected,14);});
test('H01/H02 compare actual daily observations with day-specific intervals, not summed interval bounds',()=>{
 const {record,catalog}=fixture();record.prophet_forecast.retrospective.points[0].lower=1.2;record.prophet_forecast.retrospective.points[0].upper=2;
 record.prophet_forecast.retrospective.points[1].lower=0;record.prophet_forecast.retrospective.points[1].upper=.7;
 const d=detectCases(record,catalog);assert.deepEqual(d.forecast.below_dates,[day(-13)]);assert.deepEqual(d.forecast.above_dates,[day(-12)]);assert.ok(d.cases.some(x=>x.id==='H01'));assert.ok(d.cases.some(x=>x.id==='H02'));assert.ok(!d.cases.some(x=>['H03','H04'].includes(x.id)));
 const p=buildMvpV2(catalog,[record]).top3[0];assert.equal(p.forecast.method,FORECAST_METHOD);assert.ok(p.comparison_candidates.some(x=>x.case_ids.includes('H01')||x.case_ids.includes('H02')));assert.ok(p.comparison_candidates.every(x=>x.execution_authority==='preview_only'));
});
test('both model requests receive the same validated Prophet facts; changed predictions invalidate cache',async()=>{
 const {record,catalog}=fixture();record.prophet_forecast.retrospective.points[0].lower=1.2;record.prophet_forecast.retrospective.points[0].upper=2;
 const p=buildMvpV2(catalog,[record]).top3[0],input=comparisonInput(p);
 assert.equal(input.facts.sales_forecast.status,'observed');assert.equal(input.forecast_reference.method,FORECAST_METHOD);
 assert.deepEqual(modelRequest('jev',input).state,JSON.parse(modelRequest('gpt',input).input[1].content));
 const before=await fingerprint(p,'jev'),changed=structuredClone(p);changed.forecast.future.expected_total=22;assert.notEqual(before,await fingerprint(changed,'jev'));
});
test('SQLite snapshot -> forecast table -> overview -> Action input works without invoking models',async()=>{
 const {record,catalog}=fixture(),sql=new DatabaseSync(':memory:');
 record.prophet_forecast.retrospective.points[0].lower=1.2;record.prophet_forecast.retrospective.points[0].upper=2;
 sql.exec('CREATE TABLE collector_active(store_id TEXT,snapshot_id TEXT);CREATE TABLE collector_snapshots(id TEXT,body TEXT);CREATE TABLE collector_products(snapshot_id TEXT,product_id TEXT,body TEXT);CREATE TABLE product_seller_state(product_id TEXT,body TEXT);CREATE TABLE mvp_v2_forecasts(snapshot_id TEXT,method TEXT,body TEXT);');
 const meta={id:'sync-test',snapshot_id:catalog.snapshot_id,start:day(-179),end:day(0),collected_at:'2026-10-29'};
 sql.prepare('INSERT INTO collector_active VALUES(?,?)').run('imwood',meta.id);sql.prepare('INSERT INTO collector_snapshots VALUES(?,?)').run(meta.id,JSON.stringify(meta));
 const payload={context:{product:record.product,periods:{},analysis:{orders:{initial_quantity:{previous:28,recent:28}}}},observations:{order_daily:record.order_daily}};
 sql.prepare('INSERT INTO collector_products VALUES(?,?,?)').run(meta.id,'ONE',JSON.stringify(payload));sql.prepare('INSERT INTO mvp_v2_forecasts VALUES(?,?,?)').run(catalog.snapshot_id,FORECAST_METHOD,JSON.stringify({schema:FORECAST_SCHEMA,status:'ready',snapshot_id:catalog.snapshot_id,source_end:day(0),records:[record.prophet_forecast]}));
 const {overviewFromDb}=await import('../mvp-v2-worker.mjs');
 const binding={prepare:query=>({bind:(...args)=>({all:async()=>({results:sql.prepare(query).all(...args)})})})};
 const result=await overviewFromDb(binding);assert.equal(result.top3[0].forecast.status,'ready');assert.equal(comparisonInput(result.top3[0]).forecast_reference.method,FORECAST_METHOD);sql.close();
});
