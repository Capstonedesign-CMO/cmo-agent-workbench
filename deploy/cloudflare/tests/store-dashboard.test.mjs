import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../storage.mjs';
import {dashboardFacts,storeDashboard} from '../store-dashboard.mjs';
const recent={start:'2026-10-02',end:'2026-10-03',days:2},previous={start:'2026-09-30',end:'2026-10-01',days:2};
const product=(id,a,b,q=1)=>({product_id:id,product_ref:'N'+id,name:'상품 '+id,metrics:{payment_amount:{previous:a,recent:b,status:'complete'},paid_quantity:{previous:'1',recent:q,status:'complete'}}});
const catalog=items=>({items,recent,previous,collection_start:'2026-10-02',sales_period_end:'2026-10-03'});
test('concentration uses entire catalog; zero baseline preserves absolute contribution',()=>{
 const d=dashboardFacts(catalog([product('1','0','50'),product('2','100','30'),product('3','20','20'),product('4','0','10',0)]));
 assert.equal(d.sales.recent,110);assert.equal(d.sales.previous,120);assert.equal(d.sales.difference,-10);
 assert.equal(d.sales.active_products,3);assert.equal(d.sales.zero_products,1);
 assert.equal(d.sales.top3_share_percent,100/110*100);assert.equal(d.products[0].difference,50);
 assert.equal(dashboardFacts(catalog([product('1','0','50')])).sales.change_percent,null);
});
test('missing products and dates remain gaps, not zeros or misleading shares',()=>{
 const c=catalog([product('1','10','15'),product('2',null,null,null)]);
 const records=[{product_id:'1',order_daily:[{date:'2026-10-02',status:'complete',initial_quantity:'1',initial_payment_amount:'15'}]},
 {product_id:'2',order_daily:[{date:'2026-10-02',status:'partial',initial_quantity:null,initial_payment_amount:null}]}];
 const d=dashboardFacts(c,records);assert.equal(d.sales.recent,null);assert.equal(d.sales.top3_share_percent,null);assert.equal(d.sales.active_products,null);
 assert.equal(d.sales.amount_coverage,1);assert.equal(d.daily[0].quantity,null);assert.equal(d.daily[1].amount,null);
 records[1].order_daily[0]={date:'2026-10-02',status:'complete',initial_quantity:'0',initial_payment_amount:'0'};
 assert.equal(dashboardFacts(c,records).daily[0].amount,15);
});
test('shared ads are labelled without duplicated totals; period mismatches remain missing',()=>{
 const link={ad_id:'same-ad',verification:'verified',valid_from:recent.start,valid_to:recent.end};
 const records=['1','2'].map(product_id=>({product_id,periods:{recent},advertising:{items:[link],metrics:{cost:{recent:'100'},clicks:{recent:'0'}}}}));
 let d=dashboardFacts(catalog(records.map(r=>product(r.product_id,'1','1'))),records);
 assert.ok(d.ads.every(a=>a.shared_ad));assert.equal(d.ads[0].metrics.cost,100);assert.equal(d.ads[0].metrics.clicks,0);assert.equal(d.ad_total,undefined);
 records[0].periods.recent=previous;d=dashboardFacts(catalog([product('1','1','1')]),[records[0]]);assert.equal(d.ads[0].metrics.cost,null);
});
test('buyer DTO only contains aggregates, without order/customer refs, profiles or source excerpts',()=>{
 const c={status:'complete',period:recent,customer_count:10,repeat_customer_count:2,checkout_count:12,profiles:[{customer_ref:'secret',order_ref:'secret'}],key_version:'private',source_field:'ordererNo',
 associations:{pairs:[{anchor_product:{product_id:'1',name:'A',facts:{detail_text_excerpt:'private'}},companion_product:{product_id:'2',name:'B'},metrics:{pair_orders:{recent:'3'}},assessment:'insufficient_sample'}]}};
 const d=dashboardFacts(catalog([product('1','1','1')]),[],c);
 assert.equal(d.customers.repeat_percent,20);assert.doesNotMatch(JSON.stringify(d),/secret|private|customer_ref|order_ref|profiles|source_field/);
});
test('read-only SQL projection integrates committed snapshot observations',async()=>{
 const sql=new DatabaseSync(':memory:');for(const f of fs.readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort())sql.exec(fs.readFileSync('migrations/'+f,'utf8'));
 const binding={prepare:q=>({bind:(...args)=>({all:async()=>({results:sql.prepare(q).all(...args)})})})};
 const db=new Store(binding),meta={id:'snapshot',product_ids:['1'],start:recent.start,end:recent.end,snapshot_id:'snap_test',store_id:'imwood',collected_at:'2026-10-04T00:00:00Z'};
 sql.prepare("INSERT INTO collector_snapshots VALUES (?,'published',?)").run(meta.id,JSON.stringify(meta));
 sql.prepare('INSERT INTO collector_products VALUES (?,?,?)').run('snapshot','1',JSON.stringify({context:{product:{product_id:'1',name:'실제 상품'},snapshot_id:meta.snapshot_id,store_id:'imwood',periods:{recent},analysis:{advertising:{items:[]}}},observations:{order_daily:[{date:recent.start,status:'complete',initial_quantity:'2',initial_payment_amount:'20'}]}}));
 const d=await storeDashboard(db,meta,catalog([product('1','10','20','2')]));
 assert.equal(d.status,'ready');assert.equal(d.daily[0].quantity,2);assert.equal(d.customers.status,'not_collected');assert.equal((await storeDashboard(db,null,null)).status,'unavailable');
});
test('dashboard escapes names, retains zero clicks and has metric/direction controls',async()=>{
 const p=product('1','0','10');p.name='<script>alert(1)</script>';
 const window={},sandbox=vm.createContext({window,storeLoading:()=>'<p>loading</p>',liveApi:async path=>path==='/tracking'?{limit:100,channels:[{channel:'blog',posts:1,clicks:0}]}:{status:'ready',...dashboardFacts(catalog([p]))},state:{screen:'dashboard'},render:()=>{}});
 vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/dashboard.js','utf8'),sandbox);
 await window.CMODashboard.load();const html=window.CMODashboard.render();
 assert.match(html,/data-dash-metric="quantity"/);assert.match(html,/data-dash-driver="up"/);assert.match(html,/0회 클릭/);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);
});
