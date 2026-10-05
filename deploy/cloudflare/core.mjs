import { decision, contextRequest } from "./generated/validators.mjs";
export const clone = (value) => structuredClone(value);
export const now = () => new Date().toISOString();
export function fault(status, detail) {
  throw Object.assign(Error(detail), { status });
}
export function pythonJSON(v) {
  if (Array.isArray(v)) return "[" + v.map(pythonJSON).join(", ") + "]";
  if (v !== null && typeof v === "object")
    return (
      "{" +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ": " + pythonJSON(v[k]))
        .join(", ") +
      "}"
    );
  return JSON.stringify(v);
}
export async function hash(value, length = 64) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      typeof value === "string" ? value : pythonJSON(value),
    ),
  );
  return [...new Uint8Array(bytes)]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, length);
}
export function pointer(d, path) {
  if (!path.startsWith("/")) throw Error();
  for (const p of path.slice(1).split("/")) {
    const k = p.replaceAll("~1", "/").replaceAll("~0", "~");
    if (
      !d ||
      typeof d !== "object" ||
      !Object.hasOwn(d, k) ||
      (Array.isArray(d) && !/^(0|[1-9][0-9]*)$/.test(k))
    )
      throw Error();
    d = d[k];
  }
  return d;
}
export function decimal(v) {
  if (v == null || typeof v === "boolean") throw Error();
  const m = String(v)
    .trim()
    .match(/^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/);
  if (!m || !(m[2] || m[3])) throw Error();
  let scale = Number(m[4] || 0) - (m[3] || "").length;
  if (!Number.isSafeInteger(scale) || Math.abs(scale) > 10000) throw Error();
  let digits = ((m[2] || "") + (m[3] || "")).replace(/^0+/, "") || "0";
  if (digits === "0") return "0";
  while (digits.endsWith("0")) {
    digits = digits.slice(0, -1);
    scale++;
  }
  return (m[1] === "-" ? "-" : "") + digits + "e" + scale;
}
export function compareDecimal(a, b) {
  const parse = (n) => {
    const v = decimal(n);
    if (v === "0") return { negative: false, digits: "0", scale: 0 };
    const [d, s] = v.split("e");
    return {
      negative: d[0] === "-",
      digits: d.replace("-", ""),
      scale: Number(s),
    };
  };
  const x = parse(a),
    y = parse(b);
  if (x.negative !== y.negative) return x.negative ? -1 : 1;
  const sign = x.negative ? -1 : 1;
  if (x.digits === "0" || y.digits === "0")
    return (x.digits === y.digits ? 0 : x.digits === "0" ? -1 : 1) * sign;
  const lx = x.digits.length + x.scale,
    ly = y.digits.length + y.scale;
  if (lx !== ly) return (lx > ly ? 1 : -1) * sign;
  const size = Math.max(x.digits.length, y.digits.length),
    dx = x.digits.padEnd(size, "0"),
    dy = y.digits.padEnd(size, "0");
  return (dx === dy ? 0 : dx > dy ? 1 : -1) * sign;
}
export function checkOutput(raw, ctx, policy) {
  const issues = [];
  const issue = (code, path, message) => issues.push({ code, path, message });
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    issue("SCHEMA_INVALID", "/", "invalid JSON");
    return { body: null, validation: { status: "failed", issues } };
  }
  if (!decision(body)) {
    for (const e of (decision.errors || []).slice(0, 10))
      issue("SCHEMA_INVALID", e.instancePath || "/", "invalid " + e.keyword);
    return { body: null, validation: { status: "failed", issues } };
  }
  const r = body.result;
  if (r.type === "proposals") {
    // Pydantic default_factory values are omitted from JSON Schema defaults.
    for (const o of r.observations)
      if (o.numeric_claims === undefined) o.numeric_claims = [];
    for (const p of r.proposals)
      if (p.parameters === undefined)
        p.parameters = { budget_change_won: null, price_won: null };
    for (const [rows, key] of [
      [r.observations, "observation_id"],
      [r.hypotheses, "hypothesis_id"],
      [r.proposals, "proposal_id"],
    ])
      if (new Set(rows.map((x) => x[key])).size !== rows.length)
        issue("SCHEMA_INVALID", "/result", "duplicate " + key);
    const ids = new Set(r.hypotheses.map((x) => x.hypothesis_id));
    if (r.proposals.some((p) => p.hypothesis_refs.some((h) => !ids.has(h))))
      issue("SCHEMA_INVALID", "/result", "unknown hypothesis reference");
  }
  const evidence = new Set(ctx.evidence.map((e) => e.evidence_id));
  function visit(node, path = "/result") {
    if (Array.isArray(node)) {
      node.forEach((n, i) => visit(n, path + "/" + i));
      return;
    }
    if (node && typeof node === "object") {
      (node.context_refs || []).forEach((p, i) => {
        try {
          pointer(ctx, p);
        } catch {
          issue(
            "UNKNOWN_REFERENCE",
            path + "/context_refs/" + i,
            "현재 Context에 없는 연결값",
          );
        }
      });
      (node.evidence_refs || []).forEach((ref, i) => {
        if (!evidence.has(ref))
          issue(
            "UNKNOWN_REFERENCE",
            path + "/evidence_refs/" + i,
            "현재 Context에 없는 근거 ID",
          );
      });
      for (const [k, v] of Object.entries(node)) visit(v, path + "/" + k);
    }
  }
  visit(r);
  if (r.type === "proposals") {
    r.observations.forEach((o, i) =>
      o.numeric_claims.forEach((c, j) => {
        const path = `/result/observations/${i}/numeric_claims/${j}`;
        try {
          const m = pointer(ctx, c.metric_ref),
            expected = m[c.field];
          if (
            expected == null ||
            decimal(expected) !== decimal(c.value) ||
            (c.field === "change_percent" ? "%" : m.unit) !== c.unit
          )
            issue("VALUE_MISMATCH", path, "수치 또는 단위가 Context와 다름");
          if (!o.context_refs.includes(c.metric_ref))
            issue(
              "UNKNOWN_REFERENCE",
              path,
              "수치의 지표를 observation.context_refs에도 연결해야 함",
            );
          if (
            (m.evidence_refs || []).some(
              (ref) => !o.evidence_refs.includes(ref),
            )
          )
            issue(
              "UNKNOWN_REFERENCE",
              path,
              "수치의 근거 ID가 observation.evidence_refs에 누락됨",
            );
          c.value = String(c.value);
        } catch {
          issue("UNKNOWN_REFERENCE", path, "계산 지표가 아닌 수치 연결값");
        }
      }),
    );
    r.proposals.forEach((p, i) => {
      const path = "/result/proposals/" + i,
        rule = policy.actions[p.action_code],
        c = ctx.seller_conditions;
      if (!rule) {
        issue("UNSUPPORTED_ACTION", path, "출력 정책에서 허용하지 않은 행동");
        return;
      }
      for (const key of rule.required_conditions)
        if (c[key] == null)
          issue("MISSING_CONDITION", path, "대응에 필요한 조건 미확보: " + key);
      if (
        rule.requires_ad_data &&
        ctx.analysis.advertising.status === "unavailable"
      )
        issue("CONDITION_CONFLICT", path, "상품과 연결된 광고 자료가 없음");
      const b = p.parameters.budget_change_won,
        price = p.parameters.price_won;
      try {
        if (b != null) decimal(b);
        if (price != null && compareDecimal(price, 0) < 0)
          issue("SCHEMA_INVALID", path, "price must be non-negative");
        if (p.action_code === "ADJUST_AD_BUDGET") {
          if (b == null || decimal(b) === "0")
            issue("MISSING_CONDITION", path, "광고비 변경액이 필요함");
          else if (compareDecimal(b, 0) > 0) {
            if (
              c.advertising_budget_won == null ||
              c.additional_weekly_capacity == null
            )
              issue(
                "MISSING_CONDITION",
                path,
                "증액 전 추가 예산과 공급 여력 확인 필요",
              );
            else if (
              compareDecimal(b, c.advertising_budget_won) > 0 ||
              c.additional_weekly_capacity <= 0
            )
              issue(
                "CONDITION_CONFLICT",
                path,
                "증액이 추가 예산 또는 공급 여력과 충돌",
              );
          }
        } else if (b != null)
          issue(
            "CONDITION_CONFLICT",
            path,
            "광고비 변경액과 행동 코드가 맞지 않음",
          );
        if (p.action_code === "ADJUST_PRICE" && price == null)
          issue("MISSING_CONDITION", path, "가격 변경안에 변경 가격이 필요함");
        else if (p.action_code !== "ADJUST_PRICE" && price != null)
          issue(
            "CONDITION_CONFLICT",
            path,
            "변경 가격과 행동 코드가 맞지 않음",
          );
        for (const k of ["budget_change_won", "price_won"])
          if (p.parameters[k] != null)
            p.parameters[k] = String(p.parameters[k]);
      } catch {
        issue("SCHEMA_INVALID", path, "invalid decimal");
      }
    });
  }
  const prose = new Set([
    "statement",
    "verification_needed",
    "title",
    "reason",
    "steps",
    "intended_outcome",
    "limitations",
    "message",
    "required_information",
  ]);
  function check(node, path = "/result", isProse = false) {
    if (Array.isArray(node))
      node.forEach((v, i) => check(v, path + "/" + i, isProse));
    else if (node && typeof node === "object")
      for (const [k, v] of Object.entries(node))
        check(v, path + "/" + k, prose.has(k));
    else if (isProse && typeof node === "string" && /[0-9]/.test(node))
      issue(
        "UNBOUND_NUMBER",
        path,
        "자유 문장에 숫자를 쓰지 않고 numeric_claims 또는 parameters로 전달",
      );
  }
  check(r);
  return {
    body,
    validation: { status: issues.length ? "failed" : "passed", issues },
  };
}
export async function makeContext(
  data,
  pid,
  request = {},
  includeSeries = false,
) {
  if (request.seller_conditions === undefined) request.seller_conditions = {};
  if (request.operation_events === undefined) request.operation_events = [];
  if (!contextRequest(request))
    fault(422, "판매자 조건·운영 기록의 규격을 확인하세요");
  const base = data.contexts[pid];
  if (!base) fault(404, "상품을 찾을 수 없음");
  const ctx = clone(base),
    domain = data.domain,
    c = request.seller_conditions;
  if (c.advertising_budget_won != null) {
    if (compareDecimal(c.advertising_budget_won, 0) < 0)
      fault(422, "추가 예산은 음수가 될 수 없습니다");
    c.advertising_budget_won = String(c.advertising_budget_won);
  }
  ctx.seller_conditions = c;
  ctx.operation_events = request.operation_events;
  ctx.series_included = includeSeries;
  if (!includeSeries) {
    ctx.analysis.orders.daily = [];
    ctx.analysis.advertising.daily = [];
  }
  const codes = new Set(ctx.analysis.signals.map((s) => s.code));
  ctx.missing_information = domain.condition_requirements.flatMap((row) => {
    const related = row.on_signals.filter((s) => codes.has(s)).sort();
    return (!row.on_signals.length || related.length) && c[row.key] == null
      ? [
          {
            key: row.key,
            reason: row.reason,
            related_signals: related,
            blocks: row.blocks,
          },
        ]
      : [];
  });
  const blocked = ctx.missing_information.flatMap((r) => r.blocks);
  const unavailable = [...new Set(blocked)].sort();
  if (ctx.analysis.advertising.status === "unavailable")
    unavailable.push("광고 실적에 근거한 확정적 제안");
  for (const row of domain.condition_constraints)
    if (
      c[row.key] != null &&
      (c[row.key] === row.equals ||
        (typeof row.equals === "number" &&
          compareDecimal(c[row.key], row.equals) === 0))
    )
      unavailable.push(...row.blocks);
  ctx.input_harness.unavailable_actions = unavailable;
  ctx.input_harness.status =
    ctx.missing_information.length ||
    unavailable.length ||
    ctx.data_quality.orders_missing_dates.length
      ? "ready_with_limitations"
      : "ready";
  const asOf = new Date(data.as_of + "T00:00:00+09:00");
  ctx.past_cases = request.include_past_cases
    ? (request.past_cases ?? base.past_cases)
        .filter(
          (p) =>
            p.product_id === pid &&
            p.review_status === "reviewed" &&
            new Date(p.executed_at) < asOf,
        )
        .sort((a, b) => new Date(b.executed_at) - new Date(a.executed_at))
        .slice(0, domain.max_past_cases)
    : [];
  const identity = clone(ctx);
  delete identity.created_at;
  delete identity.context_id;
  ctx.context_id = "ctx_" + (await hash(identity, 24));
  ctx.created_at = now();
  return ctx;
}
export function messages(ctx, data) {
  const c = clone(ctx);
  c.input_harness.domain_rules = [];
  c.analysis.orders.daily = [];
  c.analysis.advertising.daily = [];
  return [
    {
      role: "system",
      content:
        data.system_instructions +
        "\n적용 지침:\n" +
        JSON.stringify({
          input_rules: ctx.input_harness.domain_rules,
          output_policy: data.output_policy,
        }),
    },
    {
      role: "user",
      content: "다음 JSON 자료로 대응 후보를 작성하세요.\n" + JSON.stringify(c),
    },
  ];
}
export function mockReply(ctx) {
  const c = ctx.seller_conditions,
    m = ctx.analysis.orders.initial_quantity,
    ref = "/analysis/orders/initial_quantity";
  if (c.goal == null)
    return JSON.stringify({
      result: {
        type: "hold",
        reason_code: "INSUFFICIENT_DATA",
        message: "판매자 목표를 확인한 뒤 대응 후보를 작성합니다.",
        context_refs: ["/seller_conditions/goal"],
        required_information: ["판매자 목표"],
      },
    });
  const action =
    c.additional_weekly_capacity === 0
      ? "CHECK_DELIVERY_NOTICE"
      : ctx.analysis.advertising.status !== "unavailable"
        ? "REVIEW_AD_SETTINGS"
        : "OBSERVE_ORDERS";
  const copy = {
    CHECK_DELIVERY_NOTICE: [
      "현재 제작·배송 안내 확인",
      "추가 공급이 어려운 조건이므로 현재 안내와 실제 운영 조건을 먼저 대조합니다.",
      [
        "상품에 표시된 제작·배송 안내를 확인합니다.",
        "실제 운영 조건과 다른 내용이 있다면 수정 내용을 기록합니다.",
      ],
      "운영 조건과 안내의 불일치 줄이기",
    ],
    REVIEW_AD_SETTINGS: [
      "광고 집행 변경 기록 확인",
      "광고 자료와 운영 변경 기록을 함께 확인한 뒤 대응 방향을 결정합니다.",
      [
        "비교 기간에 광고 중지·예산 변경이 있었는지 확인합니다.",
        "확인한 변경 날짜와 내용을 기록합니다.",
      ],
      "수치 변화와 운영 변경의 관계 점검",
    ],
    OBSERVE_ORDERS: [
      "주문 흐름과 운영 기록 확인",
      "확인된 주문 자료와 운영 조건을 함께 살펴봅니다.",
      [
        "주별 주문 흐름과 자료 누락 여부를 확인합니다.",
        "행사·가격 변경 등 운영 기록을 보완합니다.",
      ],
      "비교 가능한 판매 흐름 확보",
    ],
  }[action];
  const claims = ["previous", "recent", "difference", "change_percent"]
    .filter((k) => m[k] != null)
    .map((field) => ({
      metric_ref: ref,
      field,
      value: m[field],
      unit: field === "change_percent" ? "%" : m.unit,
    }));
  return JSON.stringify({
    result: {
      type: "proposals",
      observations: [
        {
          observation_id: "o1",
          statement: claims.length
            ? "비교 기간의 최초 주문 수량과 변화량을 확인했습니다."
            : "주문 비교에 필요한 자료가 부족합니다.",
          context_refs: [ref],
          evidence_refs: m.evidence_refs,
          numeric_claims: claims,
        },
      ],
      hypotheses: [],
      proposals: [
        {
          proposal_id: "p1",
          action_code: action,
          priority: "medium",
          title: copy[0],
          reason: copy[1],
          context_refs: [
            "/seller_conditions/goal",
            "/seller_conditions/additional_weekly_capacity",
            ref,
          ],
          evidence_refs: m.evidence_refs,
          hypothesis_refs: [],
          steps: copy[2],
          intended_outcome: copy[3],
          parameters: { budget_change_won: null, price_won: null },
        },
      ],
      limitations: [
        "관측된 변화만으로 특정 대응의 효과나 주문 변화의 원인을 확정하지 않습니다.",
      ],
    },
  });
}
