import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { archiveCollectorRecord } from '../collector-archive.mjs';
import api from "../api.mjs";
import { Store } from "../storage.mjs";
globalThis.crypto ||= webcrypto;
class DB {
  constructor() {
    this.c = new DatabaseSync(":memory:");
    for(const file of fs.readdirSync("migrations").filter(f=>f.endsWith(".sql")).sort())this.c.exec(fs.readFileSync("migrations/"+file,"utf8"));
  }
  prepare(sql) {
    return this.stmt(sql, []);
  }
  stmt(sql, args) {
    const db = this;
    return {
      sql,
      args,
      bind: (...values) => db.stmt(sql, values.map(value=>value instanceof ArrayBuffer ? new Uint8Array(value) : value)),
      first: async () => db.c.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: db.c.prepare(sql).all(...args) }),
      run: async () => ({
        meta: { changes: Number(db.c.prepare(sql).run(...args).changes) },
      }),
    };
  }
  async batch(items) {
    this.c.exec("BEGIN");
    try {
      const result = [];
      for (const s of items) result.push(await s.run());
      this.c.exec("COMMIT");
      return result;
    } catch (e) {
      this.c.exec("ROLLBACK");
      throw e;
    }
  }
}
function env() {
  return {
    DB: new DB(),
    ASSETS: {
      fetch: async (url) => {
        const file = path.join(".cloud-data", new URL(url).pathname);
        return fs.existsSync(file)
          ? new Response(fs.readFileSync(file), {
              headers: { "Content-Type": "application/json" },
            })
          : new Response("", { status: 404 });
      },
    },
  };
}
function client(e) {
  return async (p, body) => {
    const r = await api.fetch(
      new Request(
        "https://test.example" + p,
        body === undefined
          ? {}
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            },
      ),
      e,
    );
    const value = await r.json();
    return { status: r.status, value };
  };
}

function bundle(){
 const base=JSON.parse(fs.readFileSync('.cloud-data/analysis.json')).contexts['1001'];
 base.store_id='imwood';base.source_mode='capture';base.past_cases=[];base.operation_events=[];
 const all=JSON.parse(fs.readFileSync('.cloud-data/observations-1001.json'));
 const start=base.periods.previous.start,end=base.periods.recent.end;
 const days=(Date.parse(end)-Date.parse(start))/86400000+1;
 all.source_mode='capture';all.period={start,end,days};
 all.order_daily=all.order_daily.filter(r=>r.date>=start&&r.date<=end);
 all.advertising_daily=all.advertising_daily.filter(r=>r.date>=start&&r.date<=end);
 const source=JSON.parse(fs.readFileSync('.cloud-data/marketing-sources.json'))['1001'];
 source.daily=source.daily.filter(r=>r.date>=start&&r.date<=end);
 const meta={id:'sync_'+'a'.repeat(24),store_id:'imwood',snapshot_id:base.snapshot_id,collected_at:base.data_quality.last_collected_at,as_of:new Date(Date.parse(end)+86400000).toISOString().slice(0,10),start,end,product_ids:['1001']};
 return {meta,record:{context:base,marketing_source:source,observations:all}};
}
test('collector publishes only a complete immutable capture and preserves old generation records',async()=>{
 const e=env(),call=client(e),{meta,record}=bundle();
 const before=(await call('/products/1001/context',{})).value;
 const generated=(await call('/generations',{context:before})).value;
 assert.equal((await call('/collector/snapshots',meta)).status,200);
 assert.equal((await call(`/collector/snapshots/${meta.id}/commit`,{})).status,409);
 const fallback=(await call('/mvp/catalog')).value;
 if(fallback.source_mode)assert.equal(fallback.source_mode,'file_report');
 else {assert.equal(fallback.items.length,0);assert.ok(fallback.unavailable_reason);}
 const result=await call(`/collector/snapshots/${meta.id}/products/1001`,record);
 assert.equal(result.status,200,JSON.stringify(result.value));
 assert.equal((await call(`/collector/snapshots/${meta.id}/commit`,{})).status,200);
 const catalog=await call('/mvp/catalog');assert.equal(catalog.status,200,JSON.stringify(catalog.value));
 assert.equal(catalog.value.source_mode,'capture');assert.equal(catalog.value.items.length,1);
 assert.equal(catalog.value.items[0].metrics.paid_quantity.recent,record.context.analysis.orders.initial_quantity.recent);
 const ctx=await call('/mvp/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}});
 assert.equal(ctx.status,200,JSON.stringify(ctx.value));assert.equal(ctx.value.source_mode,'capture');assert.equal(ctx.value.seller_conditions.goal,'납기 유지');
 assert.equal(ctx.value.snapshot_id,meta.snapshot_id);assert.notEqual(ctx.value.context_id,before.context_id);
 assert.equal(ctx.value.analysis.store_planning.product_count,1);
 assert(ctx.value.evidence.some(e=>e.evidence_id==='E_STORE_CATALOG'));
 const plan=(await call('/store/planning')).value;
 plan.settings.profile.objective='focus';plan.settings.profile.focus_product_ids=['1001'];
 const saved=await call('/store/planning',{settings:plan.settings,expected_revision:0,author:'팀원',change_note:'주력 상품 확인'});
 assert.equal(saved.status,200,JSON.stringify(saved.value));assert.equal(saved.value.revision,1);
 assert.equal((await call('/store/mappings')).value.revision,1);
 const next=await call('/mvp/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}});
 assert.equal(next.value.analysis.store_planning.profile.objective,'focus');
 assert.equal(next.value.analysis.store_planning.selected_product.focus,true);
 assert.notEqual(next.value.context_id,ctx.value.context_id);
 assert.equal((await call('/contexts/'+ctx.value.context_id)).value.analysis.store_planning.revision,0);
 assert.deepEqual((await call('/generations/'+generated.generation_id)).value,generated);
 const obs=await call('/products/1001/observations?from='+meta.start+'&to='+meta.end);
 assert.equal(obs.status,200);assert.equal(obs.value.source_mode,'capture');
 assert.equal((await call(`/collector/snapshots/${meta.id}/products/1001`,record)).status,200);
 const changed=structuredClone(record);changed.context.product.name='changed';
 assert.equal((await call(`/collector/snapshots/${meta.id}/products/1001`,changed)).status,409);
});
test('collector rejects mixed snapshot/product IDs, invalid numerical input, stale commit and raw fields',async()=>{
 const call=client(env()),{meta,record}=bundle();await call('/collector/snapshots',meta);
 for(const change of [r=>r.context.snapshot_id='snap_'+'b'.repeat(24),r=>r.observations.product_id='99',r=>r.raw_orders=[],r=>r.marketing_source.daily[0].values.initial_quantity='not-a-number']){
  const bad=structuredClone(record);change(bad);
  assert.equal((await call(`/collector/snapshots/${meta.id}/products/1001`,bad)).status,422);
 }
 await call(`/collector/snapshots/${meta.id}/products/1001`,record);await call(`/collector/snapshots/${meta.id}/commit`,{});
 const older={...meta,id:'sync_'+'b'.repeat(24),collected_at:'2020-01-01T00:00:00Z'};
 await call('/collector/snapshots',older);await call(`/collector/snapshots/${older.id}/products/1001`,record);
 assert.equal((await call(`/collector/snapshots/${older.id}/commit`,{})).status,409);
 assert.equal((await call('/collector/status')).value.active.id,meta.id);
});

test('an existing Context fetches its own source after the collection is archived',async()=>{
 const e=env(),call=client(e),{meta,record}=bundle();
 e.COLLECTOR_ARCHIVE=new DB();
 e.COLLECTOR_ARCHIVE.c.exec(fs.readFileSync('collector-archive.sql','utf8'));
 await call('/collector/snapshots',meta);
 await call(`/collector/snapshots/${meta.id}/products/1001`,record);
 await call(`/collector/snapshots/${meta.id}/commit`,{});
 const context=await call('/mvp/products/1001/context',{seller_conditions:{}});
 assert.equal(context.status,200);
 const query='/harness/source?context_id='+context.value.context_id;
 const before=await call(query);
 assert.equal(before.status,200);
 for(let offset=1;offset<=2;offset++){
   const id='sync_'+String(offset).repeat(24),snapshot_id='snap_'+String(offset).repeat(24);
   const next={...meta,id,snapshot_id,collected_at:new Date(Date.parse(meta.collected_at)+offset*86400000).toISOString()};
   const nextProduct=structuredClone(record);
   nextProduct.context.snapshot_id=snapshot_id;nextProduct.observations.snapshot_id=snapshot_id;
   assert.equal((await call('/collector/snapshots',next)).status,200);
   assert.equal((await call(`/collector/snapshots/${id}/products/1001`,nextProduct)).status,200);
   assert.equal((await call(`/collector/snapshots/${id}/commit`,{})).status,200);
 }
 assert.equal((await archiveCollectorRecord(e.DB,e.COLLECTOR_ARCHIVE)).status,'archived_product');
 assert.deepEqual(await call(query),before);
 assert.equal(e.DB.c.prepare('SELECT COUNT(*) n FROM collector_products').get().n,2);
});

test('automatic shopping links accept only bounded product identity metadata',async()=>{
 const {meta}=bundle();
 const ad={ad_id:'nad-1',adgroup_id:'grp-1',type:'SHOPPING_PRODUCT_AD',status:'ELIGIBLE',name:'상품',candidate_product_ids:['1001'],landing_urls:['https://smartstore.naver.com/shop/products/2001'],product_link:{ad_id:'nad-1',product_id:'1001',valid_from:meta.start,valid_to:meta.end,verification:'verified',evidence:'상품 번호와 URL 일치'}};
 assert.equal((await client(env())('/collector/snapshots',{...meta,ad_inventory:[ad]})).status,200);
 for(const mutate of [a=>a.product_link.product_id='999',a=>a.product_link.ad_id='other',a=>a.product_link.valid_from='2026-02-30',a=>a.product_link.secret='private',a=>a.landing_urls=['https://user:pass@example.com'],a=>a.landing_urls=['https://smartstore.naver.com/shop/products/2001?token=private']]){
  const bad=structuredClone(ad);mutate(bad);
  assert.equal((await client(env())('/collector/snapshots',{...meta,ad_inventory:[bad]})).status,422);
 }
});

test('extended source details and benefits survive collector validation, storage and generation input',async()=>{
 const call=client(env()),{meta,record}=bundle();
 record.context.product.customer_benefits={reviewPointPolicy:{textReviewPoint:1000}};
 record.context.product.delivery_info={deliveryType:'DELIVERY'};
 record.context.analysis.source_details={schema_version:'cmo.source-details.v1',product_id:'1001',
   diagnostics:{order_inflow:{status:'partial',counts:{inflowPath:{values:{NAVER_SHOPPING:2}}}},
     keyword_performance:{status:'available',records:[{source_ref:'keywords.json',value:{rows:[{keyword:'원목',bidAmt:100}]}}]},
     customer_inquiries:{status:'available',records:[{value:{rows:[{question:'설치 위치는?'}]}}]}}};
 await call('/collector/snapshots',meta);
 const saved=await call(`/collector/snapshots/${meta.id}/products/1001`,record);
 assert.equal(saved.status,200,JSON.stringify(saved.value));
 assert.equal((await call(`/collector/snapshots/${meta.id}/commit`,{})).status,200);
 const ctx=(await call('/mvp/products/1001/context',{}));
 assert.equal(ctx.status,200,JSON.stringify(ctx.value));
 assert.deepEqual(ctx.value.product.customer_benefits,record.context.product.customer_benefits);
 assert.deepEqual(ctx.value.product.delivery_info,record.context.product.delivery_info);
 assert.deepEqual(ctx.value.analysis.source_details,record.context.analysis.source_details);
 const generated=await call('/generations',{context:ctx.value});
 assert.equal(generated.status,200,JSON.stringify(generated.value));
});
