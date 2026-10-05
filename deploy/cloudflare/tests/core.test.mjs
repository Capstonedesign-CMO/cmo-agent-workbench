import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { webcrypto } from "node:crypto";
import {
  makeContext,
  mockReply,
  checkOutput,
  decimal,
  compareDecimal,
} from "../core.mjs";
import { finalized, parseHTML } from "../materials-core.mjs";
globalThis.crypto ||= webcrypto;
const data = JSON.parse(fs.readFileSync(".cloud-data/analysis.json", "utf8"));
test("build-time Python metrics and context identities remain unchanged", async () => {
  for (const pid of Object.keys(data.contexts)) {
    const ctx = await makeContext(data, pid, {}, true);
    assert.equal(ctx.context_id, data.contexts[pid].context_id);
    assert.deepEqual(ctx.analysis, data.contexts[pid].analysis);
  }
});
test("mock responses pass; modified numeric claims, ids and prose fail", async () => {
  const ctx = await makeContext(data, "1001", {
    seller_conditions: { goal: "납기 유지", additional_weekly_capacity: 0 },
  });
  const raw = mockReply(ctx);
  assert.equal(
    checkOutput(raw, ctx, data.output_policy).validation.status,
    "passed",
  );
  const mutate = (change, expected) => {
    const result = JSON.parse(raw);
    change(result.result);
    assert.ok(
      checkOutput(
        JSON.stringify(result),
        ctx,
        data.output_policy,
      ).validation.issues.some((i) => i.code === expected),
    );
  };
  mutate(
    (r) => (r.observations[0].numeric_claims[0].value = "999"),
    "VALUE_MISMATCH",
  );
  mutate(
    (r) => (r.observations[0].evidence_refs = ["wrong"]),
    "UNKNOWN_REFERENCE",
  );
  mutate((r) => (r.proposals[0].title = "배송 3일"), "UNBOUND_NUMBER");
  mutate(
    (r) => (r.proposals[0].hypothesis_refs = ["unknown"]),
    "SCHEMA_INVALID",
  );
  mutate((r) => {
    r.proposals[0].action_code = "ADJUST_AD_BUDGET";
    r.proposals[0].parameters.budget_change_won = "100";
  }, "MISSING_CONDITION");
  const accepted = await makeContext(data, "1001", {
    seller_conditions: {
      goal: "주문 회복",
      advertising_budget_won: "100000",
      additional_weekly_capacity: 0,
    },
  });
  const r = JSON.parse(mockReply(accepted));
  r.result.proposals[0].action_code = "ADJUST_AD_BUDGET";
  r.result.proposals[0].parameters.budget_change_won = "100";
  assert.ok(
    checkOutput(
      JSON.stringify(r),
      accepted,
      data.output_policy,
    ).validation.issues.some((i) => i.code === "CONDITION_CONFLICT"),
  );
});
test("precise decimals do not become rounded numbers", () => {
  assert.equal(decimal("28.000000"), decimal("28"));
  assert.equal(compareDecimal("9007199254740993", "9007199254740992"), 1);
  assert.equal(compareDecimal("-0.01", "0"), -1);
  assert.equal(compareDecimal("1e1000", "1e999"), 1);
  assert.throws(() => decimal("NaN"));
});
test("material extraction needs confirmation and preserves mismatch evidence", async () => {
  const p = JSON.parse(
    fs.readFileSync(".cloud-data/material-policy.json", "utf8"),
  );
  const parsed = parseHTML(
    '<p>가로 20cm</p><script><div>가로 999cm</div></script><img src="https://example.com/a.png"><p>높이 4cm</p><iframe>배송 9일</iframe>',
  );
  assert.ok(!parsed.text.includes("999"));
  assert.ok(!parsed.text.includes("9일"));
  assert.deepEqual(
    parsed.blocks.map((b) => b.type),
    ["text", "image", "text"],
  );
  const job = {
    policy: p,
    reviews: {},
    parsed,
    images: [
      {
        image_id: "i",
        image_sha256: "a".repeat(64),
        source_url: "https://example.com/a.png",
        status: "completed",
        lines: [
          { text: "가로 200mm", confidence: 0.95, box: [0, 0, 20, 20] },
          { text: "높이 5cm", confidence: 0.9, box: [0, 20, 20, 40] },
        ],
      },
    ],
    source_product: {
      name: "트레이",
      binding: { originProductNo: 123 },
      origin_product: { salePrice: 1000 },
    },
    coverage: { selected_image_ids: ["i"], total_detail_images: 1 },
    ocr_engine: "tesseract",
  };
  await finalized(job);
  const field = job.fields.find((f) => f.key === "dimensions");
  assert.equal(field.comparison_status, "cross_source_difference");
  assert.deepEqual(field.matching_values, ["가로:200mm"]);
  assert.ok(job.canonical.pending_review_fields.includes("dimensions"));
  assert.ok(!job.canonical.facts.some((f) => f.key === "dimensions"));
  const old = job.canonical.artifact_id;
  job.reviews.dimensions = {
    decision: "confirm",
    candidate_ids: [field.candidates[0].candidate_id],
  };
  await finalized(job);
  assert.notEqual(job.canonical.artifact_id, old);
  assert.equal(
    job.canonical.facts.find((f) => f.key === "dimensions").status,
    "review_confirmed",
  );
});

test("optional Python contract defaults are restored before semantic checks", async () => {
  const ctx = await makeContext(data, "1001", {
    seller_conditions: { goal: "납기 유지", additional_weekly_capacity: 0 },
  });
  const raw = JSON.parse(mockReply(ctx));
  delete raw.result.observations[0].numeric_claims;
  delete raw.result.proposals[0].parameters;
  const result = checkOutput(JSON.stringify(raw), ctx, data.output_policy);
  assert.equal(result.validation.status, "passed");
  assert.deepEqual(result.body.result.observations[0].numeric_claims, []);
  assert.deepEqual(result.body.result.proposals[0].parameters, {
    budget_change_won: null,
    price_won: null,
  });
  raw.result.proposals[0].parameters = null;
  assert.equal(
    checkOutput(JSON.stringify(raw), ctx, data.output_policy).validation.status,
    "failed",
  );
});
