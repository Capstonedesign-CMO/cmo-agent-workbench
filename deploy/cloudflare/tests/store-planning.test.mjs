import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import {defaults,validatePlanning,planCatalog,currentPlanning,savePlanning,planningContext} from '../store-planning.mjs';
import {Store} from '../storage.mjs';
const metric=(a,b)=>({previous:String(a),recent:String(b),change_percent:a?'0':null,status:'complete',unit:'개'});
const item=(id,a,b,code='ORDER_QUANTITY_DOWN',status='SALE')=>({product_id:id,name:id,sale_status:status,score:3,signals:[{code}],signal_weights:{[code]:3},metrics:{paid_quantity:metric(a,b),payment_amount:metric(a*100,b*120)}});
const catalog=items=>({snapshot_id:'snap_a',items,previous:{start:'2026-08-12',end:'2026-09-08',days:28},recent:{start:'2026-09-09',end:'2026-10-06',days:28},product_snapshot_at:'2026-10-07T04:00:00Z'});
const planning=()=>({revision:0,settings:defaults()});
test('sparse sales and unavailable goods do not drive growth ranking; seller focus is explicit',()=>{
 const p=planning(),rows=[item('1',1,0),item('2',10,4),item('3',0,0,'NOT_ON_SALE','OUTOFSTOCK')];
 const c=planCatalog(catalog(rows),{},p);
 assert.equal(c.items.find(p=>p.product_id==='1').score,0);
 assert.equal(c.items.find(p=>p.product_id==='3').selection.eligible,false);
 assert.equal(c.items[0].product_id,'2');
 p.settings.profile.focus_product_ids=['1'];const selected=planCatalog(catalog(rows),{},p);
 assert.equal(selected.items.find(p=>p.product_id==='1').score,3);
 assert.equal(selected.items.find(p=>p.product_id==='1').selection.focus,true);
});
test('large-order decline is a separate check and can be enabled by a teammate',()=>{
 const row=item('1',20,0);row.signals.push({code:'LARGE_ORDER_INFLUENCE'});row.signal_weights.LARGE_ORDER_INFLUENCE=1;
 const p=planning();assert.equal(planCatalog(catalog([row]),{},p).items[0].score,0);
 p.settings.selection.suppress_large_order_decline=false;
 assert.equal(planCatalog(catalog([row]),{},p).items[0].score,3);
});
test('store totals stay exact, incomplete values stay unknown, and quantity/amount can diverge',()=>{
 const row=item('1',10,9);row.metrics.payment_amount=metric(100,120);
 const c=planCatalog(catalog([row]),{},planning());
 assert.equal(c.store_overview.metrics.quantity.change_percent,'-10');
 assert.equal(c.store_overview.metrics.amount.change_percent,'20');
 assert(c.store_overview.flags.some(f=>f.code==='QUANTITY_DOWN_AMOUNT_UP'));
 row.metrics.paid_quantity.status='partial';
 assert.equal(planCatalog(catalog([row]),{},planning()).store_overview.metrics.quantity.recent,null);
 const a=item('1',1,1),b=item('2',1,1);a.metrics.payment_amount=metric('0.1','0.2');b.metrics.payment_amount=metric('0.2','0.3');
 assert.equal(planCatalog(catalog([a,b]),{},planning()).store_overview.metrics.amount.previous,'0.3');
});
test('verified mapping intervals cannot overlap, unknown products and invalid dates are rejected',()=>{
 const v=defaults(),l={ad_id:'nad-1',product_id:'1',valid_from:'2026-09-01',valid_to:'2026-10-06',verification:'verified',evidence:'관리자에서 적용 기간 확인'};
 v.ad_product_links=[l];assert.equal(validatePlanning(v,['1']).ad_product_links.length,1);
 v.ad_product_links.push({...l,valid_from:'2026-10-01'});assert.throws(()=>validatePlanning(v,['1']),/겹칩니다/);
 v.ad_product_links=[{...l,product_id:'2'}];assert.throws(()=>validatePlanning(v,['1']));
 v.ad_product_links=[{...l,valid_from:'2026-02-30'}];assert.throws(()=>validatePlanning(v,['1']));
});
test('saved settings persist with revision conflicts; new Context contains store evidence without mutating source',async()=>{
 const c=new DatabaseSync(':memory:');c.exec(fs.readFileSync('migrations/0005_store_planning.sql','utf8'));
 const db=new Store({prepare(sql){const stmt=args=>({bind(...a){return stmt(a)},async all(){return {results:c.prepare(sql).all(...args)}},async run(){return {meta:{changes:Number(c.prepare(sql).run(...args).changes)}}}});return stmt([])},async batch(items){c.exec('BEGIN');try{const r=[];for(const s of items)r.push(await s.run());c.exec('COMMIT');return r}catch(e){c.exec('ROLLBACK');throw e}}});
 const req={expected_revision:0,author:'팀원',change_note:'상품 역할 확인',settings:defaults()};req.settings.profile.focus_product_ids=['1'];
 await savePlanning(db,req,['1']);assert.equal((await currentPlanning(db)).revision,1);await assert.rejects(()=>savePlanning(db,req,['1']),/최신/);
 const base={contexts:{'1':{analysis:{},evidence:[]}}},cat=planCatalog(catalog([item('1',1,0)]),{},await currentPlanning(db));
 const out=planningContext(base,cat,'1');assert.equal(out.contexts['1'].analysis.store_planning.revision,1);assert.equal(out.contexts['1'].evidence[0].evidence_id,'E_STORE_CATALOG');assert.equal(base.contexts['1'].evidence.length,0);
});

test('identity linkage is distinct from available comparison metrics',()=>{
 const ctx={'1':{analysis:{advertising:{status:'unavailable',items:[{verification:'current_only'}]}}}};
 const c=planCatalog(catalog([item('1',1,0)]),ctx,planning());
 assert.equal(c.store_overview.products_with_ad_links,1);
 assert.equal(c.store_overview.products_with_ad_data,0);
 assert(!c.store_overview.flags.some(f=>f.code==='AD_MAPPING_REQUIRED'));
 assert(c.store_overview.flags.some(f=>f.code==='AD_STATS_INCOMPLETE'));
});
