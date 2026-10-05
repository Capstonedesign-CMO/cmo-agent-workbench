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
    this.c.exec(fs.readFileSync("migrations/0001_workbench.sql", "utf8"));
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
  assert.equal(
    (await call("/output/database-schema")).value.databases.flatMap(
      (d) => d.tables,
    ).length,
    5,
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
  assert.equal(record.result, null);
  assert.equal(calls, 1);
  assert.equal(record.attempt_count, 1);
  const attempts = (await call(`/generations/${record.generation_id}/attempts`)).value.items;
  assert.ok(!JSON.stringify(attempts).includes('test-only-key'));
  delete e.GEMINI_API_KEY;
  assert.equal((await call('/health')).value.llm_ready, false);
  const missing = (await call('/generations', {context})).value;
  assert.equal(missing.error_code, 'MODEL_NOT_CONFIGURED');
  assert.equal(calls, 1);
});
