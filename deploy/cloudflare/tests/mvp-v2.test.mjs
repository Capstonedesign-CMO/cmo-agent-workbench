import test from 'node:test';import assert from 'node:assert/strict';
import {windowTotal,detectCases,buildMvpV2} from '../mvp-v2.mjs';
import {ACTION_CATALOG} from '../generated/action-catalog-v05.mjs';
const end='2026-10-27',day=(n)=>new Date(Date.parse(end+'T00:00:00Z')-n*86400000).toISOString().slice(0,10);
const orderRows=()=>Array.from({length:180},(_,i)=>({date:day(179-i),status:'complete',initial_quantity:'1'}));
const product=(id='P1')=>({product_id:id,name:'원목 십자가',sale_status:'SALE',collected_at:'2026-10-28T00:00:00Z',detail_text:'확인된 상품 안내. '.repeat(60),seo:{sellerTags:Array.from({length:10},(_,i)=>i)}});
const catalog=(p)=>({store_id:'test',name:'테스트',snapshot_id:'SNAP',product_snapshot_at:'2026-10-28',sales_period_end:end,items:p.map(x=>({product_id:x.product_id,name:x.name,sale_status:x.sale_status,metrics:{paid_quantity:{previous:'28',recent:'28'},payment_amount:{recent:'28000'}}}))});
const ads=(id,zero=true)=>({status:'available',items:[{product_id:id,verification:'verified',valid_from:day(179),valid_to:end}],daily:Array.from({length:28},(_,i)=>({date:day(27-i),status:'complete',metrics:{cost:'1000',clicks:'5',impressions:'1000',purchase_conversions:zero?'0':'1',purchase_revenue:zero?'0':'10000'}}))});
test('catalog is the received Case v0.5 / inherited 50 Action source',()=>{assert.equal(ACTION_CATALOG.version,'0.5');assert.equal(ACTION_CATALOG.action_catalog_version,'0.3+local-seo-review.1');assert.equal(ACTION_CATALOG.actions.length,50);assert.equal(ACTION_CATALOG.case_catalog.cases.length,51);});
test('missing and duplicate dates never become zero sales',()=>{let rows=orderRows();assert.equal(windowTotal(rows,end,14,r=>r?.initial_quantity),14);assert.equal(windowTotal(rows.slice(0,-1),end,14,r=>r?.initial_quantity),null);assert.equal(windowTotal([...rows,rows.at(-1)],end,14,r=>r?.initial_quantity),null);});
test('missing recent data cannot produce false sales drop',()=>{const p=product(),r={product:p,order_daily:orderRows().slice(0,-1)};const d=detectCases(r,catalog([p]));assert.ok(d.cases.some(x=>x.id==='I03'));assert.ok(!d.cases.some(x=>['A01','A03','A06'].includes(x.id)));});
test('E01 requires verified product/date coverage and full 14 days',()=>{const p=product(),r={product:p,order_daily:orderRows(),advertising:ads(p.product_id)};const found=x=>detectCases(x,catalog([p])).cases.some(c=>c.id==='E01');assert.ok(found(r));assert.equal(found({...r,advertising:{...r.advertising,items:[{...r.advertising.items[0],product_id:'OTHER'}]}}),false);assert.equal(found({...r,advertising:{...r.advertising,daily:r.advertising.daily.slice(0,-1)}}),false);});
test('stopped dormant products do not displace active ad issues',()=>{const a=product('ACTIVE'),z={...product('DORMANT'),sale_status:'OUTOFSTOCK'},records=[{product:a,order_daily:orderRows(),advertising:ads(a.product_id)},{product:z,order_daily:orderRows().map(x=>({...x,initial_quantity:'0'})),advertising:{status:'unavailable'}}];const v=buildMvpV2(catalog([a,z]),records);assert.deepEqual(v.top3.map(x=>x.product_id),['ACTIVE']);});
test('store order decline includes stopped products outside recommendations and excludes incomplete periods',()=>{
 const active=product('ACTIVE');
 const stopped={...product('STOPPED'),name:'품절 상품',sale_status:'OUTOFSTOCK'};
 const incomplete=product('INCOMPLETE');
 const records=[
  {product:active,order_daily:orderRows(),advertising:ads(active.product_id)},
  {product:stopped,order_daily:orderRows().map((row,index)=>index>=152?{...row,initial_quantity:'0'}:row)},
  {product:incomplete,order_daily:orderRows().slice(0,-1)},
 ];
 const overview=buildMvpV2(catalog([active,stopped,incomplete]),records);
 assert.ok(!overview.top3.some(p=>p.product_id===stopped.product_id));
 assert.deepEqual(overview.store_summary.orders_28d,{previous:56,recent:28,covered_products:2});
 assert.equal(overview.store_summary.order_change.lost_orders,28);
 assert.equal(overview.store_summary.order_change.declining_products,1);
 assert.equal(overview.store_summary.order_change.biggest_declines[0].name,stopped.name);
});
test('candidates are catalog-bound previews, never pretend live Jev selection',()=>{const p=product(),r={product:p,order_daily:orderRows(),advertising:ads(p.product_id)},v=buildMvpV2(catalog([p]),[r]);assert.ok(v.top3[0].actions.length>=3&&v.top3[0].actions.length<=4);for(const a of v.top3[0].actions){assert.ok(ACTION_CATALOG.actions.some(x=>x.id===a.id));assert.ok(a.case_ids.every(id=>v.top3[0].cases.some(c=>c.id===id)));assert.equal(a.execution_authority,'preview_only');assert.ok(a.evidence_refs.length);assert.ok(a.follow_up.description);if(a.family!=='OB')assert.ok(a.conditions.length);}assert.equal(v.top3[0].selector.model_called,false);});
test('forecast reference uses only preceding data, not target-window observations',()=>{const p=product();const rows=orderRows().map(x=>({...x,initial_quantity:x.date>day(14)?'0':'2'}));const d=detectCases({product:p,order_daily:rows},catalog([p]));assert.equal(d.baseline.expected,28);assert.equal(d.baseline.actual,0);assert.ok(d.baseline.training_end<d.baseline.test_start);});
test('captured empty tags differ from missing tags',()=>{const p=product(),base={product:p,order_daily:orderRows()};let d=detectCases({...base,product:{...p,seo:{}}},catalog([p]));assert.ok(!d.cases.some(x=>x.id==='G03'));d=detectCases({...base,product:{...p,seo:{sellerTags:[]}}},catalog([p]));assert.ok(!d.cases.some(x=>x.id==='G03'));assert.equal(d.seo.tags_status,'unassessed_semantics_and_dictionary');});

test('v2 internal endpoint rejects unsigned, expired and tampered tickets before DB read',async()=>{
 const {issueV2Ticket,validV2Ticket}=await import('../mvp-v2-auth.mjs');const {default:worker}=await import('../mvp-v2-worker.mjs');
 const secret='test-only-private-v2-key-with-32-characters',ticket=await issueV2Ticket(secret);
 assert.equal(await validV2Ticket(ticket,secret),true);assert.equal(await validV2Ticket(ticket+'tamper',secret),false);assert.equal(await validV2Ticket(await issueV2Ticket(secret,Math.floor(Date.now()/1000)-61),secret),false);
 const env={MVP_V2_SERVICE_KEY:secret,DB:{prepare(){throw Error('UNAUTHORIZED_DB_READ');}}};
 assert.equal((await worker.fetch(new Request('https://private/mvp-v2/overview'),env)).status,401);
 assert.equal((await worker.fetch(new Request('https://private/mvp-v2/overview',{headers:{'X-CMO-V2-Ticket':'invalid'}}),env)).status,401);
});

test('sales stopping does not imply a sale-status pause or a new advertising account',()=>{
 const p=product(),rows=orderRows().map(x=>({...x,initial_quantity:x.date>day(14)?'0':'1'}));const v=buildMvpV2(catalog([p]),[{product:p,order_daily:rows,advertising:ads(p.product_id)}]);
 assert.ok(v.top3[0].cases.some(x=>x.id==='A06'));assert.ok(v.top3[0].actions.every(a=>!['OP04','AD15','AD13'].includes(a.id)));
});
