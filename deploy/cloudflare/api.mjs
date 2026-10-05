import * as validate from "./generated/validators.mjs";
import {
  clone,
  now,
  fault,
  makeContext,
  messages,
  checkOutput,
} from "./core.mjs";
import { Store, encoded, sameContext } from "./storage.mjs";
import { modelConfig, modelReply, ModelError } from "./model.mjs";
import { cleanText, parseHTML, finalized } from "./materials-core.mjs";
const cache = new Map();
async function asset(env, name) {
  if (cache.has(name)) return cache.get(name);
  const response = await env.ASSETS.fetch("https://assets.local/" + name);
  if (response.status !== 200) fault(503, "배포 자료를 찾을 수 없음");
  const value = await response.json();
  cache.set(name, value);
  return value;
}
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
function checked(name, body) {
  if (body && typeof body === "object") {
    if (name === "ocrImage" && body.lines === undefined) body.lines = [];
    if (name === "review" && body.candidate_ids === undefined)
      body.candidate_ids = [];
  }
  if (!validate[name](body)) fault(422, "요청 규격을 확인하세요");
  return body;
}
function dateValue(value) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value || "") ||
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value
  )
    fault(422, "날짜는 YYYY-MM-DD 형식으로 입력하세요");
  return value;
}
async function resolve(body, store, persist = false) {
  checked(body.raw_output === undefined ? "generation" : "validation", body);
  if ((body.context == null) === (body.context_id == null))
    fault(422, "context 또는 context_id 중 하나를 전달하세요");
  const context =
    body.context ?? (await store.body("contexts", body.context_id));
  if (!context)
    fault(404, "Context를 먼저 생성하거나 context 본문을 전달하세요");
  const saved = await store.body("contexts", context.context_id);
  if (saved && !sameContext(saved, context))
    fault(409, "같은 Context ID에 서로 다른 자료가 전달됨");
  return persist ? store.context(context) : context;
}
async function jobGet(store, id) {
  const job = await store.body("material_jobs", id);
  if (!job) fault(404, "작업 기록을 찾을 수 없음");
  return job;
}
async function product(env, ref) {
  if (!/^P\d{3}$/.test(ref)) fault(404, "상품을 찾을 수 없음");
  const listing = await asset(env, "material-products.json");
  if (!listing.items.some((i) => i.product_ref === ref))
    fault(404, "상품을 찾을 수 없음");
  return asset(env, "product-" + ref + ".json");
}
async function schema(store, data) {
  const groups = { input: [], output: [], materials: [] },
    relationships = [];
  const tables = await store.rows(
    "SELECT name,sql FROM sqlite_master WHERE type='table' AND name IN ('contexts','generations','generation_attempts','material_jobs','product_fact_artifacts') ORDER BY name",
  );
  for (const row of tables) {
    const name = row.name,
      group =
        name === "contexts"
          ? "input"
          : ["material_jobs", "product_fact_artifacts"].includes(name)
            ? "materials"
            : "output";
    const [columns, fks, indexes, count] = await Promise.all([
      store.rows(`PRAGMA table_info("${name}")`),
      store.rows(`PRAGMA foreign_key_list("${name}")`),
      store.rows(`PRAGMA index_list("${name}")`),
      store.rows(`SELECT COUNT(*) AS n FROM "${name}"`),
    ]);
    const table = {
      table_id: group + "." + name,
      database_id: group,
      name,
      ddl: row.sql,
      row_count: count[0].n,
      columns: columns.map((c) => ({
        name: c.name,
        type: c.type,
        not_null: !!c.notnull,
        primary_key_order: c.pk,
        default: c.dflt_value,
      })),
      foreign_keys: fks.map((f) => ({
        id: f.id,
        sequence: f.seq,
        column: f.from,
        target_table: f.table,
        target_column: f.to,
        on_update: f.on_update,
        on_delete: f.on_delete,
      })),
      indexes: indexes.map((i) => ({
        name: i.name,
        unique: !!i.unique,
        origin: i.origin,
        partial: !!i.partial,
      })),
      ...(data.table_info[name] || {
        label: name,
        purpose: "상품 정보 전처리 기록",
        write_when: "OCR 결과 수신·수동 검토",
        write_mode: "D1 영구 저장",
        json_fields: [],
        json_source: "상품 정보 규격",
      }),
    };
    groups[group].push(table);
    for (const f of table.foreign_keys)
      relationships.push({
        parent_table:
          (f.target_table === "material_jobs" ? "materials" : "output") +
          "." +
          f.target_table,
        parent_column: f.target_column,
        child_table: table.table_id,
        child_column: f.column,
        kind: "foreign_key",
        cardinality: "1 : N",
        note: "D1 외래키",
      });
  }
  relationships.push({
    parent_table: "input.contexts",
    parent_column: "id",
    child_table: "output.generations",
    child_column: "context_id",
    kind: "application_reference",
    cardinality: "1 : N",
    note: "Context ID 연결",
  });
  return {
    engine: "Cloudflare D1 (SQLite)",
    inspected_at: now(),
    physical_database_count: 1,
    databases: Object.entries(groups).map(([id, tables]) => ({
      id,
      file: "cmo-workbench D1",
      tables,
    })),
    relationships,
  };
}
async function generate(body, store, data, env) {
  const config = modelConfig(env, data), usages = [];
  const context = await resolve(body, store, true),
    policy = data.output_policy,
    started = Date.now(),
    gid = "gen_" + crypto.randomUUID().replaceAll("-", "");
  let msg = messages(context, data);
  if (new TextEncoder().encode(JSON.stringify(msg)).length > 120000)
    fault(422, "출력 정책 또는 입력 자료 크기를 확인하세요");
  const usage = {
    input_tokens: null,
    output_tokens: null,
    cached_input_tokens: null,
  };
  const record = {
    schema_version: "1.1.0",
    generation_id: gid,
    context_id: context.context_id,
    store_id: context.store_id,
    product_id: context.product.product_id,
    status: "pending",
    provider: config.provider,
    model: config.model,
    prompt_version: data.prompt_version,
    output_policy_version: policy.version,
    output_policy_digest: data.output_digest,
    created_at: now(),
    updated_at: now(),
    result: null,
    validation: null,
    attempt_count: 0,
    usage,
    latency_ms: null,
    error_code: null,
  };
  await store.run(
    "INSERT INTO generations(id,context_id,body) VALUES (?,?,?)",
    gid,
    context.context_id,
    encoded(record),
  );
  for (let number = 1; number <= policy.max_rewrites + 1; number++) {
    const attempt = {
      status: "pending",
      messages: clone(msg),
      raw_output: null,
      usage: null,
      validation: null,
      latency_ms: null,
      provider_response_id: null,
      error_code: null,
      prompt_version: data.prompt_version,
      output_policy: policy,
      output_policy_digest: data.output_digest,
      output_schema: config.provider === "gemini" ? data.gemini_schema : data.schema,
      validation_schema: data.schema,
    };
    const sql =
      "INSERT INTO generation_attempts VALUES (?,?,?) ON CONFLICT(generation_id,attempt) DO UPDATE SET body=excluded.body";
    await store.run(sql, gid, number, encoded(attempt));
    const t = Date.now();
    let reply;
    try {
      reply = await modelReply(env, data, msg, context);
    } catch (error) {
      const failure = error instanceof ModelError ? error : new ModelError('MODEL_ADAPTER_ERROR');
      Object.assign(attempt, {status: 'provider_failed', error_code: failure.code,
        latency_ms: Date.now() - t, usage: failure.usage,
        raw_output: failure.raw_output, provider_response_id: failure.response_id});
      usages.push(failure.usage);
      await store.run(sql, gid, number, encoded(attempt));
      record.attempt_count = number;
      record.status = 'provider_failed';
      record.error_code = failure.code;
      break;
    }
    const raw = reply.text, checked = checkOutput(raw, context, policy);
    usages.push(reply.usage);
    Object.assign(attempt, {
      status: checked.validation.status,
      raw_output: raw,
      usage: reply.usage,
      provider_response_id: reply.response_id,
      validation: checked.validation,
      latency_ms: Date.now() - t,
    });
    await store.run(sql, gid, number, encoded(attempt));
    record.attempt_count = number;
    record.validation = checked.validation;
    if (checked.validation.status === "passed") {
      record.status = "completed";
      record.result = checked.body.result;
      break;
    }
    record.status = "validation_failed";
    msg.push(
      { role: "assistant", content: raw },
      {
        role: "user",
        content:
          "검증 실패 항목을 수정해 전체 JSON을 다시 작성하세요.\n" +
          JSON.stringify(checked.validation),
      },
    );
  }
  record.usage = Object.fromEntries(Object.keys(usage).map(key => [key,
    usages.length && usages.every(u => u[key] != null) ? usages.reduce((sum,u) => sum + u[key], 0) : null]));
  record.updated_at = now();
  record.latency_ms = Date.now() - started;
  await store.run(
    "UPDATE generations SET body=? WHERE id=?",
    encoded(record),
    gid,
  );
  return record;
}
export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url),
        path = url.pathname.split("/").filter(Boolean).map(decodeURIComponent),
        query = url.searchParams,
        db = new Store(env.DB),
        method = request.method;
      const body = method === "POST" ? await request.json() : null;
      const data = await asset(env, "analysis.json"), config = modelConfig(env, data);
      if (method === "GET" && path[0] === "health")
        return json({
          status: "ok",
          source_mode: "mock",
          snapshot_id: Object.values(data.contexts)[0].snapshot_id,
          policy_version: data.domain.version,
          llm_provider: config.provider,
          llm_model: config.model,
          llm_ready: config.ready,
          deployment: "cloudflare",
          storage_engine: "D1",
          ocr_execution: "browser",
          analysis_execution: "python_build_snapshot",
        });
      if (path[0] === "products") {
        if (path.length === 1 && method === "GET")
          return json({
            schema_version: "1.0.0",
            snapshot_id: Object.values(data.contexts)[0].snapshot_id,
            source_mode: "mock",
            items: Object.values(data.contexts).map((c) => c.product),
          });
        const pid = path[1];
        if (!data.contexts[pid]) fault(404, "상품을 찾을 수 없음");
        if (path[2] === "context" && ["GET", "POST"].includes(method)) {
          if (query.has("as_of") && query.get("as_of") !== data.as_of)
            fault(
              422,
              "현재 배포는 " + data.as_of + " 시점의 고정 분석 자료입니다",
            );
          return json(
            await db.context(
              await makeContext(
                data,
                pid,
                body ?? {},
                query.get("include_series") === "true",
              ),
            ),
          );
        }
        if (path[2] === "observations" && method === "GET") {
          const start = dateValue(query.get("from")),
            end = dateValue(query.get("to")),
            days = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
          if (days < 1 || days > 366 || end >= data.as_of)
            fault(422, "관측 기간은 수집일 이전의 366일 이내로 입력하세요");
          const source = await asset(env, "observations-" + pid + ".json"),
            orders = new Map(source.order_daily.map((r) => [r.date, r])),
            ads = new Map(source.advertising_daily.map((r) => [r.date, r])),
            order_daily = [],
            advertising_daily = [];
          for (let i = 0; i < days; i++) {
            const date = new Date(Date.parse(start) + i * 86400000)
              .toISOString()
              .slice(0, 10);
            order_daily.push(
              orders.get(date) || {
                date,
                status: "unavailable",
                initial_quantity: null,
                remaining_quantity: null,
                initial_payment_amount: null,
                remaining_payment_amount: null,
                product_order_count: null,
              },
            );
            advertising_daily.push(
              ads.get(date) || {
                date,
                status: "unavailable",
                metrics: Object.fromEntries(
                  Object.keys(source.advertising_daily[0].metrics).map((k) => [
                    k,
                    null,
                  ]),
                ),
              },
            );
          }
          return json({
            ...source,
            period: { start, end, days },
            order_daily,
            advertising_daily,
            data_quality: {
              ...source.data_quality,
              orders_missing_dates: order_daily
                .filter((r) => r.status !== "complete")
                .map((r) => r.date),
              advertising_missing_dates: advertising_daily
                .filter((r) => r.status !== "complete")
                .map((r) => r.date),
            },
          });
        }
      }
      if (path[0] === "issues" && method === "GET") {
        const limit = Number(query.get("limit") ?? 3);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100)
          fault(422, "limit 범위: 1~100");
        const items = [];
        for (const pid of Object.keys(data.contexts)) {
          const c = await makeContext(data, pid),
            score = c.analysis.signals.reduce(
              (sum, s) =>
                sum + Number(data.domain.ranking_weights[s.code] || 0),
              0,
            );
          if (score > 0) {
            const saved = await db.context(c);
            items.push({
              product_id: pid,
              product_name: c.product.name,
              score: String(score),
              signals: c.analysis.signals,
              context_id: saved.context_id,
            });
          }
        }
        items.sort(
          (a, b) =>
            Number(b.score) - Number(a.score) ||
            a.product_id.localeCompare(b.product_id),
        );
        return json({
          policy_version: data.domain.version,
          ranking_basis:
            "확인할 변화의 임시 가중치 합. 매출 예측·대응 정답 점수가 아님.",
          items: items.slice(0, limit),
        });
      }
      if (path[0] === "contexts" && method === "GET") {
        const c = await db.body("contexts", path[1]);
        if (!c) fault(404, "저장된 컨텍스트 없음");
        return json(c);
      }
      if (path[0] === "output") {
        if (path[1] === "service-schema" && method === "GET")
          return json(await asset(env, "service-erd.json"));
        if (path[1] === "database-schema" && method === "GET")
          return json(await schema(db, data));
        if (path[1] === "preview" && method === "POST") {
          const c = await resolve(body, db);
          return json({
            context_id: c.context_id,
            context: c,
            messages: messages(c, data),
            output_schema: config.provider === "gemini" ? data.gemini_schema : data.schema,
            validation_schema: data.schema,
            output_policy: data.output_policy,
            output_policy_digest: data.output_digest,
            prompt_version: data.prompt_version,
            provider: config.provider,
            model: config.model,
            llm_ready: config.ready,
          });
        }
        if (path[1] === "validate" && method === "POST") {
          const c = await resolve(body, db),
            checked = checkOutput(body.raw_output, c, data.output_policy);
          return json({
            context_id: c.context_id,
            output_policy_version: data.output_policy.version,
            output_policy_digest: data.output_digest,
            validation: checked.validation,
            persisted: false,
            result:
              checked.validation.status === "passed"
                ? checked.body.result
                : null,
          });
        }
      }
      if (path[0] === "generations") {
        if (path.length === 1 && method === "POST")
          return json(await generate(body, db, data, env));
        if (path.length === 1 && method === "GET") {
          const limit = Number(query.get("limit") ?? 20),
            offset = Number(query.get("offset") ?? 0);
          if (
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > 100 ||
            !Number.isInteger(offset) ||
            offset < 0
          )
            fault(422, "목록 범위를 확인하세요");
          const rows = await db.rows(
            "SELECT body FROM generations ORDER BY rowid DESC LIMIT ? OFFSET ?",
            limit + 1,
            offset,
          );
          return json({
            items: rows.slice(0, limit).map((r) => JSON.parse(r.body)),
            next_offset: rows.length > limit ? offset + limit : null,
          });
        }
        const record = await db.body("generations", path[1]);
        if (!record) fault(404, "생성 기록 없음");
        if (path.length === 2 && method === "GET") return json(record);
        if (path[2] === "attempts" && method === "GET")
          return json({
            generation_id: path[1],
            items: (
              await db.rows(
                "SELECT body FROM generation_attempts WHERE generation_id=? ORDER BY attempt",
                path[1],
              )
            ).map((r) => JSON.parse(r.body)),
          });
      }
      if (path[0] === "materials") {
        if (path[1] === "schema" && method === "GET")
          return json(await asset(env, "material-schema.json"));
        if (path[1] === "parse-html" && method === "POST") {
          checked("html", body);
          return json(parseHTML(body.html));
        }
        if (path[1] === "products") {
          if (path.length === 2 && method === "GET")
            return json(await asset(env, "material-products.json"));
          const p = await product(env, path[2]);
          if (path.length === 3 && method === "GET") {
            const { source_product, ...detail } = p,
              rows = await db.rows(
                "SELECT id FROM material_jobs WHERE product_ref=? ORDER BY rowid DESC LIMIT 1",
                p.product_ref,
              );
            return json({
              ...detail,
              policy: await asset(env, "material-policy.json"),
              latest_job: rows[0]?.id ?? null,
              ocr_execution: "browser",
            });
          }
          if (path[3] === "prepare" && method === "POST") {
            checked("prepare", body);
            const ids = [
              ...new Set(body.image_ids ?? p.images.map((i) => i.image_id)),
            ];
            if (
              !ids.length ||
              ids.some((id) => !p.images.some((i) => i.image_id === id))
            )
              fault(422, "해당 상품의 OCR 대상 이미지를 선택하세요");
            const rows = await db.rows(
              "SELECT body FROM material_jobs WHERE product_ref=? ORDER BY rowid DESC LIMIT 1",
              p.product_ref,
            );
            if (rows.length && JSON.parse(rows[0].body).status === "running")
              return json(JSON.parse(rows[0].body), 202);
            const job = {
              schema_version: "material-job-0.1.0",
              job_id: "mat_" + crypto.randomUUID().replaceAll("-", ""),
              product_ref: p.product_ref,
              product_id: p.product_id,
              product_name: p.name,
              created_at: now(),
              updated_at: now(),
              status: "running",
              revision: 0,
              ocr_engine: "tesseract.js-7-kor-eng-browser-v1",
              ocr_execution: "browser",
              progress: { total: ids.length, done: 0, current_image_id: null },
              policy: await asset(env, "material-policy.json"),
              parsed: p.parsed,
              images: [],
              sources: [],
              fields: [],
              reviews: {},
              review_events: [],
              canonical: null,
              error: null,
              source_product: p.source_product,
              coverage: {
                selected_image_ids: ids,
                total_detail_images: p.images.length,
              },
            };
            return json(await db.saveJob(job, true), 202);
          }
        }
        if (path[1] === "jobs") {
          const job = await jobGet(db, path[2]);
          if (path.length === 3 && method === "GET") return json(job);
          if (path[3] === "facts" && method === "GET") {
            if (!job.canonical) fault(409, "아직 상품 정보가 생성되지 않음");
            return json(job.canonical);
          }
          if (path[3] === "images" && method === "POST") {
            checked("ocrImage", body);
            if (job.images.some((i) => i.image_id === body.image_id))
              return json(job);
            if (job.status !== "running")
              fault(409, "이미 종료된 OCR 작업입니다");
            if (!job.coverage.selected_image_ids.includes(body.image_id))
              fault(422, "선택되지 않은 이미지 ID");
            const p = await product(env, job.product_ref),
              image = p.images.find((i) => i.image_id === body.image_id);
            job.images.push({
              ...image,
              ...body,
              lines:
                body.status === "completed"
                  ? body.lines
                      .map((l) => ({ ...l, text: cleanText(l.text) }))
                      .filter((l) => l.text)
                  : [],
              cached: false,
              recognition_source: "browser_submitted",
            });
            job.progress.done = job.images.length;
            job.updated_at = now();
            if (job.progress.done === job.progress.total) {
              const success = job.images.filter(
                (i) => i.status === "completed",
              ).length;
              job.status =
                success === job.images.length
                  ? "completed"
                  : success
                    ? "partial"
                    : "failed";
              if (!success)
                job.error =
                  "상세 이미지 OCR이 모두 실패했습니다. 이미지별 오류를 확인하세요.";
              await finalized(job);
            }
            return json(await db.saveJob(job));
          }
          if (path[3] === "review" && method === "POST") {
            checked("review", body);
            if (!["completed", "partial"].includes(job.status))
              fault(409, "OCR와 대조가 완료된 뒤 확인하세요");
            const field = job.fields.find((f) => f.key === body.field);
            if (
              !field ||
              body.candidate_ids.some(
                (id) => !field.candidates.some((c) => c.candidate_id === id),
              ) ||
              (body.decision === "confirm" && !body.candidate_ids.length)
            )
              fault(422, "확인할 후보를 선택하세요");
            const event = {
              ...body,
              reviewed_at: now(),
              review_source: "workbench_manual",
            };
            job.reviews[body.field] = event;
            job.review_events.push(event);
            job.updated_at = now();
            await finalized(job);
            return json(await db.saveJob(job));
          }
        }
      }
      if (path[0] === "openapi.json" && method === "GET")
        return json(await asset(env, "openapi.json"));
      if (path[0] === "docs" && method === "GET")
        return new Response(
          '<!doctype html><html lang="ko"><meta charset="utf-8"><title>CMO API</title><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css"><div id="swagger-ui"></div><script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script><script>SwaggerUIBundle({url:"/openapi.json",dom_id:"#swagger-ui"});</script></html>',
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      fault(404, "경로를 찾을 수 없음");
    } catch (error) {
      return json(
        {
          detail: error.status
            ? error.message
            : "API 처리 중 오류가 발생했습니다",
        },
        error.status || 500,
      );
    }
  },
};
