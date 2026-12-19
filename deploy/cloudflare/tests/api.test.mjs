import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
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
      bind: (...values) => db.stmt(sql, values),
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
// Fully synthetic material fixture; no local product export or images required.
const syntheticMaterial={product_ref:'P003',product_id:'1003',name:'합성 원목 소품',observed_at:'2026-10-01T00:00:00Z',
 parsed:{text:'소재: 원목',blocks:[{type:'text',text:'소재: 원목'}],html_character_count:6,source_html_sha256:null},
 images:[{image_id:'SYNTH-IMAGE',image_sha256:'a'.repeat(64),source_url:'https://example.com/synthetic-detail.png',preview_url:'/synthetic-detail.png',role:'detail',availability:'available'}],
 source_product:{name:'합성 원목 소품',binding:{originProductNo:'1003'},origin_product:{salePrice:'10000'},observed_at:'2026-10-01T00:00:00Z'}};
function syntheticReview(body,reviews){
 const a=body.generationConfig.responseFormat.text.schema.properties.analysis_checks;
 if(!a)return {reviews};
 reviews=reviews.map(r=>({...r,findings:r.findings.map(f=>({...f,violation:f.violation||'execution'}))}));
 return {reviews,analysis_checks:a.items.properties.claim_id.enum.map(claim_id=>({claim_id,grounded:true,reason:'합성 모델 응답 계약 검증',source_refs:a.items.properties.source_refs.items.enum.slice(0,1)}))};
}
function env() {
  return {
    DB: new DB(),
    ASSETS: {
      fetch: async (url) => {
        if(new URL(url).pathname.endsWith("/material-products.json"))return Response.json({source_mode:"synthetic",items:[{product_ref:"P003",product_id:"1003",name:syntheticMaterial.name,detail_image_count:1}]});
        if(new URL(url).pathname.endsWith("/product-P003.json"))return Response.json(syntheticMaterial);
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
test("cloud routes generate, reject altered claims, persist and inspect DB", async () => {
  const e = env(),
    call = client(e),
    context = (
      await call("/products/1001/context", {
        seller_conditions: { goal: "납기 유지", additional_weekly_capacity: 0 },
      })
    ).value;
  assert.ok(context.context_id);
  assert.equal((await call("/output/preview", { context })).status, 200);
  const response = await call("/generations", { context });
  assert.equal(response.status, 200);
  const record = response.value;
  assert.equal(record.status, "completed");
  assert.deepEqual(
    (await call("/generations/" + record.generation_id)).value,
    record,
  );
  const attempts = (
      await call("/generations/" + record.generation_id + "/attempts")
    ).value.items,
    raw = JSON.parse(attempts[0].raw_output);
  raw.result.observations[0].numeric_claims[0].value = "999";
  assert.equal(
    (
      await call("/output/validate", {
        context,
        raw_output: JSON.stringify(raw),
      })
    ).value.validation.status,
    "failed",
  );
  const collision = structuredClone(context);
  collision.product.name = "다른 상품";
  assert.equal(
    (await call("/output/preview", { context: collision })).status,
    409,
  );
  const schemaResponse = await call("/output/database-schema");
  assert.equal(schemaResponse.status, 200);
  const schemaTables = schemaResponse.value.databases.flatMap((d) => d.tables);
  const expectedTables = e.DB.c.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name != 'd1_migrations' ORDER BY name",
  ).all().map((row) => row.name);
  assert.deepEqual(schemaTables.map((table) => table.name).sort(), expectedTables);
  for (const name of ["contexts", "human_baseline_links", "ad_comparisons", "ad_comparison_variants"]) {
    const table = schemaTables.find((item) => item.name === name);
    assert.ok(table, `Missing migrated table: ${name}`);
    assert.deepEqual(
      table.columns.map((column) => column.name),
      e.DB.c.prepare(`PRAGMA table_info("${name}")`).all().map((column) => column.name),
    );
  }
  assert.ok(
    schemaTables.find((table) => table.name === "ad_comparison_variants")
      .foreign_keys.some((key) => key.target_table === "ad_comparisons"),
  );
  assert.equal(
    (await call("/products/1001/observations?from=2026-09-01&to=2026-09-07"))
      .value.order_daily.length,
    7,
  );
});
test("OCR submission, manual review and artifact versions are atomic", async () => {
  const e = env(),
    call = client(e),
    detail = (await call("/materials/products/P003")).value,
    selected = detail.images[0].image_id;
  const job = (
    await call("/materials/products/P003/prepare", { image_ids: [selected] })
  ).value;
  assert.ok(job.job_id);
  assert.equal(
    (
      await call("/materials/jobs/" + job.job_id + "/images", {
        image_id: "wrong",
        status: "completed",
        lines: [],
      })
    ).status,
    422,
  );
  const input = {
    image_id: selected,
    status: "completed",
    width: 100,
    height: 100,
    lines: [{ text: "가로 20cm 원목", confidence: 0.95, box: [0, 0, 90, 20] }],
  };
  const done = (await call("/materials/jobs/" + job.job_id + "/images", input))
    .value;
  assert.equal(done.status, "completed");
  assert.equal(done.images[0].recognition_source, "browser_submitted");
  assert.equal(
    (await call("/materials/jobs/" + job.job_id + "/images", input)).status,
    200,
  );
  const dim = done.fields.find((f) => f.key === "dimensions");
  assert.ok(dim.review_required);
  const confirmed = (
    await call("/materials/jobs/" + job.job_id + "/review", {
      field: "dimensions",
      decision: "confirm",
      candidate_ids: [dim.candidates[0].candidate_id],
    })
  ).value;
  assert.notEqual(confirmed.canonical.artifact_id, done.canonical.artifact_id);
  assert.equal(
    e.DB.c.prepare("SELECT COUNT(*) AS n FROM product_fact_artifacts").get().n,
    2,
  );
  assert.deepEqual(
    (await call("/materials/jobs/" + job.job_id)).value,
    confirmed,
  );
});

test("browser image and review factory defaults do not cause server errors", async () => {
  const call = client(env()),
    detail = (await call("/materials/products/P003")).value,
    selected = detail.images[0].image_id;
  const job = (
    await call("/materials/products/P003/prepare", { image_ids: [selected] })
  ).value;
  const response = await call("/materials/jobs/" + job.job_id + "/images", {
    image_id: selected,
    status: "completed",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.value.images[0].lines, []);
  const excluded = await call("/materials/jobs/" + job.job_id + "/review", {
    field: "material",
    decision: "exclude",
  });
  assert.equal(excluded.status, 200);
  assert.deepEqual(excluded.value.reviews.material.candidate_ids, []);
});

test("a stale concurrent review cannot insert an orphan fact version", async () => {
  const e = env(),
    store = new Store(e.DB);
  let job = {
    job_id: "concurrent",
    product_ref: "P003",
    revision: 0,
    status: "completed",
    canonical: { artifact_id: "first" },
  };
  job = await store.saveJob(job, true);
  const stale = structuredClone(job);
  await store.saveJob({ ...job, canonical: { artifact_id: "winner" } });
  await assert.rejects(
    () => store.saveJob({ ...stale, canonical: { artifact_id: "stale" } }),
    (error) => error.status === 409,
  );
  assert.equal(
    e.DB.c
      .prepare(
        "SELECT COUNT(*) AS n FROM product_fact_artifacts WHERE id='stale'",
      )
      .get().n,
    0,
  );
  assert.equal(
    (await store.body("material_jobs", "concurrent")).canonical.artifact_id,
    "winner",
  );
});

test('Gemini numeric mismatch rewrites through harness and persists each call', async () => {
  const e = env();
  const originalAssets=e.ASSETS.fetch;e.ASSETS.fetch=async url=>{const r=await originalAssets(url);if(new URL(url).pathname!=='/analysis.json')return r;const data=await r.json();data.output_policy.quality_review.enabled=false;return Response.json(data);};
  Object.assign(e, {CMO_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-only-key'});
  const call = client(e), context = (await call('/products/1001/context', {
    seller_conditions: {goal: '납기 유지', additional_weekly_capacity: 0},
  })).value;
  const { mockReply } = await import('../core.mjs');
  const good = JSON.parse(mockReply(context)), bad = structuredClone(good);
  bad.result.observations[0].numeric_claims[0].value = '999';
  const requests = [];
  e.MODEL_FETCH = async (url, options) => {
    assert.match(url, /^https:\/\/generativelanguage.googleapis.com\/v1beta\/models\/gemini-3.1-flash-lite:generateContent$/);
    requests.push(JSON.parse(options.body));
    return Response.json({candidates: [{finishReason: 'STOP', content: {parts: [{text: JSON.stringify(requests.length === 1 ? bad : good)}]}}],
      usageMetadata: {promptTokenCount: 10, candidatesTokenCount: 20, thoughtsTokenCount: 3}, responseId: 'test-id'});
  };
  assert.equal((await call('/health')).value.llm_provider, 'gemini');
  const preview = (await call('/output/preview', {context})).value;
  assert.ok(preview.output_schema.properties.result.anyOf);
  const record = (await call('/generations', {context})).value;
  assert.equal(record.status, 'completed');
  assert.equal(record.provider, 'gemini');
  assert.equal(record.attempt_count, 2);
  assert.equal(record.usage.output_tokens, 46);
  assert.equal(requests[1].contents.at(-2).role, 'model');
  assert.match(requests[1].contents.at(-1).parts[0].text, /VALUE_MISMATCH/);
  const attempts = (await call(`/generations/${record.generation_id}/attempts`)).value.items;
  assert.deepEqual(attempts.map(a => a.status), ['failed', 'passed']);
  assert.equal(attempts[0].provider_response_id, 'test-id');
  assert.ok(!JSON.stringify(attempts).includes('test-only-key'));
  assert.deepEqual((await call(`/generations/${record.generation_id}`)).value, record);
});

test('Gemini quota and missing keys persist failures without mock fallback', async () => {
  const e = env();
  Object.assign(e, {CMO_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-only-key'});
  const call = client(e), context = (await call('/products/1001/context', {})).value;
  let calls = 0;
  e.MODEL_FETCH = async () => {calls++; return Response.json({error: {message: 'test-only-key'}}, {status: 429});};
  const record = (await call('/generations', {context})).value;
  assert.equal(record.status, 'provider_failed');
  assert.equal(record.error_code, 'MODEL_HTTP_429');
  assert.equal(record.provider_error.message, '[redacted]');
  assert.equal(record.result, null);
  assert.equal(calls, 1);
  assert.equal(record.attempt_count, 1);
  const attempts = (await call(`/generations/${record.generation_id}/attempts`)).value.items;
  assert.deepEqual(attempts[0].provider_error, record.provider_error);
  assert.ok(!JSON.stringify(attempts).includes('test-only-key'));
  delete e.GEMINI_API_KEY;
  assert.equal((await call('/health')).value.llm_ready, false);
  const missing = (await call('/generations', {context})).value;
  assert.equal(missing.error_code, 'MODEL_NOT_CONFIGURED');
  assert.equal(calls, 1);
});

test('Gemini transient retries persist separately from output rewriting', async () => {
  const e = env();
  const originalAssets=e.ASSETS.fetch;e.ASSETS.fetch=async url=>{const r=await originalAssets(url);if(new URL(url).pathname!=='/analysis.json')return r;const data=await r.json();data.output_policy.quality_review.enabled=false;return Response.json(data);};
  Object.assign(e, {CMO_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-only-key', MODEL_WAIT: async () => {}});
  const call = client(e), context = (await call('/products/1001/context', {})).value;
  const {mockReply} = await import('../core.mjs');
  let calls = 0;
  e.MODEL_FETCH = async () => {
    calls++;
    if (calls < 3) return Response.json({error: {message: 'test-only-key'}}, {status: 503});
    return Response.json({candidates: [{finishReason: 'STOP', content: {parts: [{text: mockReply(context)}]}}],
      usageMetadata: {promptTokenCount: 10, candidatesTokenCount: 20}});
  };
  const record = (await call('/generations', {context})).value;
  assert.equal(record.status, 'completed');
  assert.equal(record.attempt_count, 1);
  assert.equal(record.usage.input_tokens, 10);
  const attempts = (await call(`/generations/${record.generation_id}/attempts`)).value.items;
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].transport_retries.length, 2);
  assert.deepEqual(attempts[0].transport_retries.map(r => r.error_code), ['MODEL_HTTP_503', 'MODEL_HTTP_503']);
  assert.ok(!JSON.stringify(attempts).includes('test-only-key'));
  calls = 0;
  e.MODEL_FETCH = async () => {calls++; return new Response('', {status: 503});};
  const failed = (await call('/generations', {context})).value;
  assert.equal(failed.status, 'provider_failed');
  assert.equal(failed.error_code, 'MODEL_HTTP_503');
  assert.equal(failed.result, null);
  assert.equal(calls, 3);
  const failures = (await call(`/generations/${failed.generation_id}/attempts`)).value.items;
  assert.equal(failures[0].transport_retries.length, 2);
});

test('seller feedback links actual execution and reviewed observations to next input', async()=>{
 const e=env(),call=client(e),base=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0,advertising_budget_won:'0',promotion_active:false}})).value;
 const assets=e.ASSETS.fetch;
 e.ASSETS.fetch=async url=>new URL(url).pathname==='/mvp-contexts.json'?Response.json({'1001':base}):assets(url);
 const next=(await call('/mvp/products/1001/context',{seller_conditions:base.seller_conditions,include_past_cases:true})).value;
 assert.deepEqual(next.past_cases,[]);
 const gen=(await call('/generations',{context_id:next.context_id})).value;
 assert.equal(gen.status,'completed');
 const dbody={generation_id:gen.generation_id,proposal_id:gen.result.proposals[0].proposal_id,choice:'accept',idempotency_key:crypto.randomUUID()};
 const d=(await call('/decisions',dbody)).value;
 assert.equal((await call('/decisions',dbody)).value.id,d.id);
 assert.equal((await call('/decisions',{...dbody,reason:'충돌'})).status,409);
 assert.equal((await call('/decisions',{...dbody,proposal_id:'bad',idempotency_key:crypto.randomUUID()})).status,422);
 const reject=(await call('/decisions',{...dbody,choice:'reject',idempotency_key:crypto.randomUUID()})).value;
 assert.equal((await call('/executions',{decision_id:reject.id,state:'planned',idempotency_key:crypto.randomUUID()})).status,409);
 const ex=(await call('/executions',{decision_id:d.id,state:'planned',idempotency_key:crypto.randomUUID()})).value;
 assert.equal(ex.state,'planned');assert.equal(ex.executed_at,null);
 const ver={method:'seller_confirmation',confirmed:true,evidence:'테스트용 수동 확인',idempotency_key:crypto.randomUUID()};
 assert.equal((await call(`/executions/${ex.id}/verifications`,ver)).status,409);
 const day=new Date(Date.now()-20*86400000).toISOString().slice(0,10);
 const shift=n=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
 const apply={revision:1,executed_at:day+'T00:00:00+09:00',change_description:'테스트: 납기 설명 변경'};
 assert.equal((await call(`/executions/${ex.id}/apply`,{...apply,revision:2})).status,409);
 assert.equal((await call(`/executions/${ex.id}/apply`,{...apply,executed_at:new Date(Date.now()+86400000).toISOString()})).status,422);
 assert.equal((await call(`/executions/${ex.id}/apply`,apply)).status,200);
 assert.equal((await call(`/executions/${ex.id}/apply`,apply)).status,409);
 assert.equal((await call(`/executions/${ex.id}/verifications`,{...ver,method:'api_comparison'})).status,409);
 const perf={before_start:shift(-7),before_end:shift(-1),after_start:day,after_end:shift(6),metrics:[{key:'paid_quantity',previous:'7',recent:'1'},{key:'payment_amount',previous:'0',recent:'10'}],source:'seller_reported',evidence:'같은 범위의 테스트 가상 수치',idempotency_key:crypto.randomUUID()};
 assert.equal((await call(`/executions/${ex.id}/performance`,{...perf,after_end:shift(5)})).status,422);
 assert.equal((await call(`/executions/${ex.id}/performance`,{...perf,evidence:''})).status,422);
 assert.equal((await call(`/executions/${ex.id}/performance`,{...perf,metrics:[perf.metrics[0],perf.metrics[0]]})).status,422);
 const p=(await call(`/executions/${ex.id}/performance`,perf)).value;
 assert.equal(p.comparison.paid_quantity.change_percent,'-85.714286');assert.equal(p.comparison.payment_amount.change_percent,null);assert.equal(p.outcome_type,'observational');
 assert.equal((await call(`/executions/${ex.id}/performance`,perf)).value.id,p.id);
 const review={reviewed:true,note:'테스트: 동일한 기간 비교. 인과 효과 미확정'};
 assert.equal((await call(`/performance-reviews/${p.id}/review`,review)).status,409);
 assert.equal((await call(`/executions/${ex.id}/verifications`,ver)).status,200);
 const c=(await call(`/performance-reviews/${p.id}/review`,review)).value;
 assert.equal(c.case.execution_id,ex.id);assert.equal(c.case.context_id,next.context_id);
 assert.equal((await call(`/performance-reviews/${p.id}/review`,review)).value.id,c.id);
 assert.equal((await call(`/performance-reviews/${p.id}/review`,{reviewed:true,note:'다른 검토'})).status,409);
 const linked=(await call('/mvp/products/1001/context',{seller_conditions:base.seller_conditions,include_past_cases:true})).value;
 assert.equal(linked.past_cases.length,1);assert.equal(linked.past_cases[0].case_id,c.id);
 const preview=(await call('/output/preview',{context_id:linked.context_id})).value;
 assert.ok(JSON.stringify(preview).includes(c.id));
 assert.equal((await call('/mvp/products/1001/context',{seller_conditions:base.seller_conditions,include_past_cases:false})).value.past_cases.length,0);
 assert.equal((await call('/products/1002/cases?store_id='+base.store_id)).value.items.length,0);
 const waiting=(await call(`/executions/${ex.id}/performance`,{...perf,metrics:[],source:'waiting',idempotency_key:crypto.randomUUID()})).value;
 assert.equal(waiting.status,'waiting');assert.equal((await call(`/performance-reviews/${waiting.id}/review`,review)).status,409);
 assert.equal((await call(`/executions/${ex.id}`)).value.performance_reviews.length,2);
});

test('model fallback stores the model used and its route separately from output rewrites',async()=>{
  const e=env(),call=client(e);
  const originalAssets=e.ASSETS.fetch;e.ASSETS.fetch=async url=>{const r=await originalAssets(url);if(new URL(url).pathname!=='/analysis.json')return r;const data=await r.json();data.output_policy.quality_review.enabled=false;return Response.json(data);};
  const ctx=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
  const {mockReply}=await import('../core.mjs');
  Object.assign(e,{CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:'primary',CMO_LLM_FALLBACK_MODEL:'alternate',GEMINI_API_KEY:'test-key',MODEL_WAIT:async()=>{},MODEL_FETCH:async url=>url.includes('/primary:')?new Response('',{status:503}):Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:mockReply(ctx)}]}}]})});
  const record=(await call('/generations',{context_id:ctx.context_id})).value;
  assert.equal(record.status,'completed');assert.equal(record.model,'alternate');assert.equal(record.attempt_count,1);
  const attempts=(await call('/generations/'+record.generation_id+'/attempts')).value.items;
  assert.equal(attempts[0].model,'alternate');assert.equal(attempts[0].validation.status,'passed');
  assert.equal(attempts[0].transport_retries.at(-1).kind,'model_fallback');
  assert.equal(attempts[0].transport_retries.at(-1).from_model,'primary');
  assert.equal(attempts[0].transport_retries.at(-1).to_model,'alternate');
  assert.deepEqual((await call('/generations/'+record.generation_id)).value,record);
});

test('shared domain edits change ranking and new context, preserve archives, and reject stale writes',async()=>{
  const e=env(),call=client(e),old=(await call('/products/1001/context')).value;
  const baseline=(await call('/domain/settings')).value;
  assert.equal(baseline.revision,0);
  const next=structuredClone(baseline.settings);
  next.minimum_previous_quantity=1000;next.quantity_decline_percent=-100;next.ranking_weights.NOT_ON_SALE=20;
  const body={settings:next,expected_revision:0,author:'domain teammate',change_note:'점검 기준 실험'};
  const preview=await call('/domain/preview',body);
  assert.equal(preview.status,200);
  assert.equal((await call('/domain/settings')).value.revision,0);
  assert.ok(preview.value.input_before.signals.some(s=>s.code==='ORDER_QUANTITY_DOWN'));
  assert.ok(!preview.value.input_after.signals.some(s=>s.code==='ORDER_QUANTITY_DOWN'));
  assert.ok(preview.value.input_after.signals.some(s=>s.code==='LOW_BASELINE_QUANTITY'));
  assert.ok(!preview.value.input_after.missing_information.some(s=>s.key==='advertising_budget_won'));
  assert.equal((await call('/domain/settings',body)).status,200);
  const updated=(await call('/products/1001/context')).value;
  assert.equal(updated.policy_version,'workbench-r1');assert.notEqual(updated.context_id,old.context_id);
  assert.deepEqual(updated.analysis.orders,old.analysis.orders);
  assert.deepEqual((await call('/contexts/'+old.context_id)).value,old);
  assert.deepEqual(updated.analysis.signals,preview.value.input_after.signals);
  assert.equal((await call('/issues')).value.items[0].product_id,'1003');
  const mvp=(await call('/mvp/catalog')).value;
  assert.equal(mvp.policy_version,'workbench-r1');
  for(const row of mvp.items){
    const response=await call('/mvp/products/'+row.product_id+'/context',{seller_conditions:{},operation_events:[]});
    assert.equal(response.status,200,JSON.stringify(response.value));
    const c=response.value;
    assert.deepEqual(row.signals,c.analysis.signals);
    assert.equal(row.score,c.analysis.signals.reduce((s,r)=>s+Number(next.ranking_weights[r.code]||0),0));
  }
  assert.equal((await call('/domain/settings',body)).status,409);
  assert.deepEqual((await call('/domain/history')).value.items.map(r=>r.revision),[1,0]);
  assert.equal((await call('/domain/settings',{...body,settings:baseline.settings,expected_revision:1,change_note:'기본값 복원'})).status,200);
  assert.deepEqual((await call('/products/1001/context')).value.analysis.signals,old.analysis.signals);
});

test('domain edits reject invalid ranges and arbitrary formulas',async()=>{
  const call=client(env()),base=(await call('/domain/settings')).value;
  for(const patch of [{quantity_decline_percent:1},{max_past_cases:1.5},{minimum_previous_quantity:-1},{large_order_share_percent:101},{formula:'eval(1)'},{ranking_weights:{...base.settings.ranking_weights,NOT_ON_SALE:-1}}])assert.equal((await call('/domain/settings',{settings:{...base.settings,...patch},expected_revision:0,change_note:'invalid'})).status,422);
  assert.equal((await call('/domain/settings',{settings:base.settings,expected_revision:0,change_note:''})).status,422);
  assert.equal((await call('/domain/settings')).value.revision,0);
});

test('shared metric formulas, periods and seller questions persist and feed a new Context',async()=>{
 const call=client(env()),base=(await call('/domain/settings')).value,old=(await call('/products/1001/context')).value,s=structuredClone(base.settings);
 s.comparison_days=14;s.short_days=3;s.marketing_plan.metrics.aov.numerator='ad_revenue';s.marketing_plan.metrics.orders.decline_percent=0;s.marketing_plan.metrics.orders.weight=9;s.marketing_plan.questions.inventory_status.required=true;s.marketing_plan.questions.inventory_status.label='확인한 재고 상태';
 const body={settings:s,expected_revision:0,change_note:'지표 계산·기간·운영 질문 변경'};
 const pre=await call('/domain/preview',body);assert.equal(pre.status,200);assert.equal(pre.value.input_after.marketing.periods.recent_short.days,3);assert.equal((await call('/domain/settings')).value.revision,0);
 assert.equal((await call('/domain/settings',body)).status,200);assert.deepEqual((await call('/domain/settings')).value.settings,s);
 const response=await call('/products/1001/context',{seller_conditions:{marketing_goal:'profit',inventory_status:'low',available_actions:['detail']}});assert.equal(response.status,200);const c=response.value;
 assert.equal(c.analysis.marketing.metrics.aov.formula.numerator,'ad_revenue');assert.equal(c.analysis.marketing.periods.recent.days,14);assert.equal(c.seller_conditions.goal,'이익 극대화');assert.ok(!c.missing_information.some(r=>r.key==='inventory_status'));assert.ok(c.input_harness.unavailable_actions.includes('광고비 증액·즉시 수요 확대'));
 const issues=(await call('/issues')).value.items,r=issues.find(r=>r.product_id==='1001');assert.equal(Number(r.score),c.analysis.signals.reduce((sum,z)=>sum+Number(s.ranking_weights[z.code]||0)+(z.code.startsWith('MARKETING_ORDERS_')?9:0),0));
 assert.deepEqual((await call('/contexts/'+old.context_id)).value,old);
 assert.equal((await call('/products/1001/context',{seller_conditions:{inventory_status:'invented'}})).status,422);
 assert.equal((await call('/products/1001/context',{marketing_data:{source_ref:'invalid',daily:[{date:'2026-10-02',values:{visitors:'100'}}]}})).status,422);
});

test('harness settings are versioned, editable, applied to new output and manually testable',async()=>{
 const e=env(),call=client(e);
 const active=(await call('/harness/settings')).value;assert.equal(active.revision,0);assert.ok(active.fixed_checks.length);
 const settings=structuredClone(active.settings);settings.output_policy.max_rewrites=0;settings.additional_instructions='판매자 목표와 변경 필요성을 제안 이유에 설명합니다.';
 const saved=await call('/harness/settings',{settings,expected_revision:0,author:'팀원',change_note:'변경 필요성 기준 추가'});
 assert.equal(saved.status,200);assert.equal(saved.value.revision,1);
 assert.equal((await call('/harness/settings',{settings,expected_revision:0,change_note:'충돌'})).status,409);
 assert.equal((await call('/harness/history')).value.items.length,2);
 const context=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
 const {mockReply}=await import('../core.mjs'),raw_output=mockReply(context);
 const t=(await call('/harness/test',{context,raw_output})).value;
 assert.equal(t.validation.status,'passed');assert.equal(t.quality_review,null);
 assert.equal((await call('/harness/tests')).value.items.length,1);
 const preview=(await call('/output/preview',{context})).value;
 assert.equal(preview.output_policy.max_rewrites,0);assert.equal(preview.output_policy.version,'harness-r1');
 assert.ok(JSON.stringify(preview.messages).includes(settings.additional_instructions));
});

test('real proposal generation invokes separate quality review, persists it and combines usage',async()=>{
 const e=env(),call=client(e);Object.assign(e,{CMO_LLM_PROVIDER:'gemini',GEMINI_API_KEY:'test-key'});
 const context=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
 const {mockReply}=await import('../core.mjs');let calls=0;
 e.MODEL_FETCH=async(url,opt)=>{calls++;const b=JSON.parse(opt.body),judge=!!b.generationConfig.responseFormat.text.schema.properties.reviews;
 const text=judge?JSON.stringify(syntheticReview(b,[{proposal_id:'p1',preservation:5,grounding:5,necessity:4,actionability:4,fact_checks:[],findings:[]}])):mockReply(context);
 return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text}]}}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:20}});};
 const record=(await call('/generations',{context})).value;
 assert.equal(record.status,'completed');assert.equal(calls,2);assert.equal(record.usage.input_tokens,20);
 const attempt=(await call('/generations/'+record.generation_id+'/attempts')).value.items[0];
 assert.equal(attempt.quality_review.status,'passed');assert.equal(attempt.quality_review.reviews[0].necessity,4);
 assert.equal(attempt.quality_review.messages.length,2);assert.ok(!JSON.stringify(attempt).includes('test-key'));
});

test('unjustified copy review or broken judge never produce a usable proposal',async()=>{
 const e=env(),call=client(e);Object.assign(e,{CMO_LLM_PROVIDER:'gemini',GEMINI_API_KEY:'test-key'});
 const h=(await call('/harness/settings')).value;h.settings.output_policy.max_rewrites=0;
 await call('/harness/settings',{settings:h.settings,expected_revision:0,change_note:'검토 실패 보류 테스트'});
 const context=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
 const {mockReply}=await import('../core.mjs');let invalid=false;
 e.MODEL_FETCH=async(url,opt)=>{const b=JSON.parse(opt.body),judge=!!b.generationConfig.responseFormat.text.schema.properties.reviews;
 const text=judge?JSON.stringify(syntheticReview(b,[{proposal_id:'p1',preservation:5,grounding:5,necessity:2,actionability:4,fact_checks:[],findings:invalid?[]:[{dimension:'necessity',reason:'현재 자료에서 작업 이유를 확인하지 못했습니다.',source_excerpt:'',output_excerpt:''}]}])):mockReply(context);
 return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]});};
 const record=(await call('/generations',{context})).value;
 assert.equal(record.status,'validation_failed');assert.equal(record.result,null);assert.equal(record.validation.issues[0].code,'WEAK_JUSTIFICATION');
 invalid=true;const broken=(await call('/generations',{context})).value;
 assert.equal(broken.status,'validation_failed');assert.equal(broken.validation.issues[0].code,'QUALITY_REVIEW_UNAVAILABLE');
});
test('harness lab replays the generation pipeline in isolation and validates drafts without global saves', async()=>{
 const e=env(),call=client(e),c=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
 const h=(await call('/harness/settings')).value,d=(await call('/domain/settings')).value;
 const body={context:c,mode:'preview',variant:'draft',settings:h.settings,expected_revision:h.revision,input_settings:d.settings,input_revision:d.revision};
 body.settings.additional_instructions='실험 전용 지침';
 const preview=await call('/harness/experiment',body);assert.equal(preview.status,200);assert.ok(preview.value.messages[0].content.includes('실험 전용 지침'));
 assert.equal((await call('/harness/settings')).value.settings.additional_instructions,'');
 assert.equal((await call('/harness/experiment',{...body,mode:'generate'})).status,422);
 const generated=await call('/harness/experiment',{...body,mode:'generate',allow_model_call:true});assert.equal(generated.status,200);assert.equal(generated.value.status,'completed');
 assert.equal(generated.value.attempts.length,1);assert.equal((await call('/generations')).value.items.length,0);
 assert.equal((await call('/harness/tests')).value.items[0].id,generated.value.id);
 assert.equal((await call('/decisions')).value.items.length,0);
 assert.ok((await call('/harness/prompts')).value.quality_system_instructions.includes('preservation'));
});
test('development requests persist separately and can be archived without deleting the row',async()=>{
 const e=env(),call=client(e),r=await call('/harness/requests',{node:'copy',label:'원문 사실 보존',source:'copy-checks.mjs',request:'필요한 누락 사례를 더 검사'});
 assert.equal(r.status,200);assert.equal((await call('/harness/requests')).value.items.length,1);assert.equal((await call('/harness/tests')).value.items.length,0);
 assert.equal((await call('/harness/requests/'+r.value.id+'/archive',{})).status,200);assert.equal((await call('/harness/requests')).value.items.length,0);
 assert.equal(e.DB.c.prepare('SELECT count(*) as n FROM harness_check_runs').get().n,1);
 assert.equal((await call('/harness/requests',{node:'invented',label:'x',source:'x',request:'x'})).status,422);
});

test('archived context defaults do not collide with its ID during isolated generation',async()=>{
 const e=env(),call=client(e),c=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
 delete c.seller_conditions.available_actions;
 e.DB.c.prepare('UPDATE contexts SET body=? WHERE id=?').run(JSON.stringify(c),c.context_id);
 const h=(await call('/harness/settings')).value,d=(await call('/domain/settings')).value;
 const result=await call('/harness/experiment',{context_id:c.context_id,mode:'generate',variant:'baseline',settings:h.settings,expected_revision:h.revision,input_settings:d.settings,input_revision:d.revision,allow_model_call:true});
 assert.equal(result.status,200);assert.equal(result.value.status,'completed');assert.equal(result.value.code_validation.status,'passed');
 assert.equal((await call('/generations')).value.items.length,0);
});

test('schema inspection uses five read queries and preserves every table column, key and count',async()=>{
  const e=env();let calls=0;const prepare=e.DB.prepare.bind(e.DB);
  e.DB.prepare=(sql)=>{calls++;return prepare(sql);};
  const response=await client(e)('/output/database-schema');
  assert.equal(response.status,200);
  assert.equal(calls,5);
  const tables=response.value.databases.flatMap(d=>d.tables);
  const actual=e.DB.c.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name != 'd1_migrations' ORDER BY name").all();
  assert.deepEqual(tables.map(t=>t.name).sort(),actual.map(t=>t.name));
  for(const t of tables){
    const name=t.name.replaceAll('"','""');
    assert.equal(t.row_count,e.DB.c.prepare(`SELECT COUNT(*) n FROM "${name}"`).get().n);
    assert.deepEqual(t.columns.map(c=>[c.name,c.type,c.primary_key_order]),e.DB.c.prepare(`PRAGMA table_info("${name}")`).all().map(c=>[c.name,c.type,c.pk]));
    assert.deepEqual(t.foreign_keys.map(f=>[f.id,f.sequence,f.column,f.target_table,f.target_column]),e.DB.c.prepare(`PRAGMA foreign_key_list("${name}")`).all().map(f=>[f.id,f.seq,f.from,f.table,f.to]));
    assert.deepEqual(t.indexes.map(i=>[i.name,i.unique]),e.DB.c.prepare(`PRAGMA index_list("${name}")`).all().map(i=>[i.name,!!i.unique]));
  }
});

test('GPT preview exposes actual transport schema and preserves original validation schema',async()=>{
 const e=env();Object.assign(e,{CMO_LLM_PROVIDER:'openai',CMO_LLM_MODEL:'gpt-5-mini',OPENAI_API_KEY:'test'});
 const call=client(e),context=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
 const p=(await call('/output/preview',{context})).value;assert.equal(p.provider,'openai');assert.equal(p.output_schema.additionalProperties,false);
 assert.equal(p.output_schema.$defs.DecisionProposal.properties.proposal_id.pattern,undefined);assert.ok(p.validation_schema.$defs.DecisionProposal.properties.proposal_id.pattern);
});

test('progress starts before model completion, duplicates share one run, validated result is reused',async()=>{
 const e=env(),assets=e.ASSETS.fetch;e.ASSETS.fetch=async url=>{const r=await assets(url);if(new URL(url).pathname!=='/analysis.json')return r;const d=await r.json();d.output_policy.quality_review.enabled=false;return Response.json(d);};
 const stmt=e.DB.stmt.bind(e.DB);e.DB.stmt=(sql,args)=>{const s=stmt(sql,args);if(sql.startsWith('INSERT OR IGNORE INTO generations')){const run=s.run;s.run=async()=>{const r=await run();if(r.meta.changes>0)r.meta.changes=3;return r;};}return s;};
 Object.assign(e,{CMO_LLM_PROVIDER:'openai',CMO_LLM_MODEL:'gpt-5-mini',OPENAI_API_KEY:'test-only'});const call=client(e),context=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
 const {mockReply}=await import('../core.mjs');let release,calls=0;const gate=new Promise(r=>release=r);
 e.MODEL_FETCH=async()=>{calls++;await gate;return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:mockReply(context)}]}],usage:{input_tokens:10,output_tokens:10}});};
 const request=()=>new Request('https://test.example/generations?stream=1',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({context_id:context.context_id})});
 const response=await api.fetch(request(),e);assert.match(response.headers.get('Content-Type'),/ndjson/);const reader=response.body.getReader(),decoder=new TextDecoder();
 assert.equal(JSON.parse(decoder.decode((await reader.read()).value)).type,'connected');let start;while(!start){const chunk=decoder.decode((await reader.read()).value);for(const line of chunk.trim().split('\n')){const event=JSON.parse(line);if(event.type==='started')start=event.record;}}
 assert.equal(start.status,'pending');const duplicate=await api.fetch(request(),e);const shared=(await duplicate.text()).trim().split('\n').map(JSON.parse).find(x=>x.type==='result').record;assert.equal(shared.generation_id,start.generation_id);assert.equal(shared.status,'pending');
 release();let final;while(true){const {value,done}=await reader.read();if(done)break;for(const line of decoder.decode(value).trim().split('\n')){const event=JSON.parse(line);if(event.type==='result')final=event.record;}}
 assert.equal(final.status,'completed');assert.equal(calls,1);const cached=await api.fetch(request(),e);const reused=(await cached.text()).trim().split('\n').map(JSON.parse).find(x=>x.type==='result').record;assert.equal(reused.generation_id,final.generation_id);assert.equal(calls,1);assert.equal(reused.reused,true);
});

test('reading interrupted pending runs settles stale state but preserves recent work',async()=>{
 const e=env(),call=client(e),context=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
 const g=(await call('/generations',{context_id:context.context_id})).value;
 for(const age of [30000,181000]){
  const pending={...g,status:'pending',updated_at:new Date(Date.now()-age).toISOString(),result:null};
  e.DB.c.prepare('UPDATE generations SET body=? WHERE id=?').run(JSON.stringify(pending),g.generation_id);
  const saved=(await call('/generations/'+g.generation_id)).value;
  assert.equal(saved.status,age>180000?'provider_failed':'pending');
  if(age>180000){assert.equal(saved.error_code,'GENERATION_INTERRUPTED');assert.equal(saved.progress,null);}
 }
});

test('an unexpected progress write failure is persisted as interrupted instead of pending forever',async()=>{
 const e=env(),call=client(e),context=(await call('/products/1001/context',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}})).value;
 const stmt=e.DB.stmt.bind(e.DB);let injected=false;
 e.DB.stmt=(sql,args)=>{const s=stmt(sql,args);if(!injected&&args.length&&sql==='UPDATE generations SET body=? WHERE id=?'&&JSON.parse(args[0]).progress){injected=true;s.run=async()=>{throw Error('temporary write failure');};}return s;};
 const response=await api.fetch(new Request('https://test.example/generations?stream=1',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({context_id:context.context_id})}),e);
 const events=(await response.text()).trim().split('\n').map(JSON.parse),final=events.find(x=>x.type==='result').record;
 assert.equal(final.status,'provider_failed');assert.equal(final.error_code,'GENERATION_INTERRUPTED');assert.equal((await call('/generations/'+final.generation_id)).value.status,'provider_failed');
});
