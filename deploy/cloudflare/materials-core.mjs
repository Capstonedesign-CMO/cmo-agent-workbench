import { Parser } from "htmlparser2";
import { hash, now, fault } from "./core.mjs";
export function cleanText(value) {
  return String(value)
    .normalize("NFC")
    .replace(/https?:\/\/[^\s<>]+/gi, "[URL 제거]")
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[이메일 제거]")
    .replace(
      /(?<!\d)(?:0(?:10|1[16789]|2|[3-6][1-5]|70))[ -]?\d{3,4}[ -]?\d{4}(?!\d)/g,
      "[연락처 제거]",
    )
    .replace(/[\p{C}]/gu, (c) => (c === "\n" || c === "\t" ? c : ""))
    .replace(/[ \t]+/g, " ")
    .trim();
}
export function parseHTML(html) {
  if (typeof html !== "string" || html.length > 1000000)
    fault(422, "HTML은 100만 자 이하로 입력하세요");
  const blocks = [],
    hidden = [];
  let parts = [];
  const flush = () => {
    const text = cleanText(parts.join(" "));
    if (text) blocks.push({ type: "text", text });
    parts = [];
  };
  const voids = new Set([
    "br",
    "hr",
    "img",
    "input",
    "meta",
    "link",
    "source",
    "embed",
    "wbr",
  ]);
  const parser = new Parser(
    {
      onopentag(tag, attrs) {
        if (
          [
            "script",
            "style",
            "noscript",
            "svg",
            "iframe",
            "object",
            "template",
          ].includes(tag)
        )
          hidden.push(tag);
        else if (hidden.length && !voids.has(tag)) hidden.push(tag);
        if (hidden.length) return;
        if (
          [
            "p",
            "div",
            "li",
            "br",
            "tr",
            "section",
            "h1",
            "h2",
            "h3",
            "img",
          ].includes(tag)
        )
          flush();
        if (tag === "img") {
          const url = attrs.src || attrs["data-src"];
          if (url && /^https?:\/\//.test(url))
            blocks.push({
              type: "image",
              source_url: url,
              alt: cleanText(attrs.alt || ""),
            });
        }
      },
      onclosetag(tag) {
        const index = hidden.lastIndexOf(tag);
        if (index >= 0) hidden.splice(index);
        if (
          !hidden.length &&
          ["p", "div", "li", "tr", "section", "h1", "h2", "h3"].includes(tag)
        )
          flush();
      },
      ontext(text) {
        if (!hidden.length) parts.push(text);
      },
    },
    { decodeEntities: true, recognizeSelfClosing: true },
  );
  parser.end(html);
  flush();
  return {
    text: blocks
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n"),
    blocks,
    input_mode: "raw_html",
    html_character_count: html.length,
  };
}
function millimeters(value, unit) {
  let [a, b = ""] = value.split(".");
  const n =
    BigInt(a + b) * BigInt({ mm: 1, cm: 10, m: 1000 }[unit.toLowerCase()]);
  let digits = n.toString().padStart(b.length + 1, "0");
  if (!b.length) return digits;
  return (digits.slice(0, -b.length) + "." + digits.slice(-b.length))
    .replace(/0+$/, "")
    .replace(/\.$/, "");
}
export async function finalized(job) {
  const sources = [];
  job.parsed.blocks.forEach((block, i) => {
    if (block.type === "text" && cleanText(block.text))
      cleanText(block.text)
        .split("\n")
        .forEach((text, j) =>
          sources.push({
            source_id: `html:${i}:${j}`,
            kind: "html_text",
            text,
            block_index: i,
            confidence: null,
          }),
        );
  });
  for (const image of job.images)
    image.lines.forEach((line, j) =>
      sources.push({
        source_id: `ocr:${image.image_id}:${j}`,
        kind: "image_ocr",
        text: cleanText(line.text),
        image_id: image.image_id,
        confidence: line.confidence,
        box: line.box ?? null,
      }),
    );
  const candidates = [];
  const add = async (field, value, normalized, src) => {
    if (!String(value).trim()) return;
    candidates.push({
      candidate_id:
        "cand_" + (await hash([field, normalized, src.source_id], 20)),
      field,
      value,
      normalized,
      evidence_ref: src.source_id,
      source_kind: src.kind,
      confidence: src.confidence,
    });
  };
  for (const src of sources)
    for (const f of job.policy.fields) {
      const text = src.text,
        key = f.key;
      if (f.kind === "keywords") {
        for (const word of f.keywords)
          if (text.includes(word))
            await add(key, word, f.aliases?.[word] || word, src);
      } else if (f.kind === "dimensions") {
        for (const m of text.matchAll(
          /(가로|세로|높이|폭|두께|지름|직경|깊이)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(mm|cm|m)(?![A-Za-z])/gi,
        ))
          await add(
            key,
            m[0],
            ({ 폭: "가로", 직경: "지름" }[m[1]] || m[1]) +
              ":" +
              millimeters(m[2], m[3]) +
              "mm",
            src,
          );
        for (const m of text.matchAll(
          /(\d+(?:\.\d+)?)\s*(mm|cm)?\s*[xX×*]\s*(\d+(?:\.\d+)?)\s*(?:[xX×*]\s*(\d+(?:\.\d+)?)\s*)?(mm|cm)(?![A-Za-z])/g,
        ))
          await add(
            key,
            m[0],
            millimeters(m[1], m[2] || m[5]) +
              "×" +
              millimeters(m[3], m[5]) +
              (m[4] ? "×" + millimeters(m[4], m[5]) : "") +
              "mm",
            src,
          );
        for (const m of text.matchAll(
          /(?<![0-9.])(\d{1,4}(?:\.\d+)?)\s*[xX×*]\s*(\d{1,4}(?:\.\d+)?)\s*[xX×*]\s*(\d{1,4}(?:\.\d+)?)(?![0-9.]|\s*(?:mm|cm))/g,
        ))
          if (!/(mm|cm)/i.test(m[0]))
            await add(key, m[0], `${m[1]}×${m[2]}×${m[3]} (단위 미확인)`, src);
      } else if (
        f.kind === "duration" &&
        f.anchors.some((a) => text.includes(a))
      ) {
        for (const m of text.matchAll(
          /(\d+)\s*(?:[~～–-]\s*(\d+))?\s*(영업일|일|주)/g,
        ))
          await add(key, m[0], m[1] + (m[2] ? "~" + m[2] : "") + m[3], src);
      } else if (
        f.kind === "lines" &&
        text.length <= 240 &&
        f.anchors.some((a) => text.includes(a))
      )
        await add(
          key,
          text,
          cleanText(text).replace(/\s+/g, "").toLowerCase(),
          src,
        );
    }
  const fields = job.policy.fields.map((f) => {
    const list = candidates.filter((c) => c.field === f.key),
      h = [
        ...new Set(
          list
            .filter((c) => c.source_kind === "html_text")
            .map((c) => c.normalized),
        ),
      ].sort(),
      o = [
        ...new Set(
          list
            .filter(
              (c) =>
                c.source_kind === "image_ocr" &&
                c.confidence >= job.policy.ocr_min_confidence,
            )
            .map((c) => c.normalized),
        ),
      ].sort();
    const matching = h.filter((v) => o.includes(v)),
      different = [...new Set([...h, ...o])]
        .filter((v) => !(h.includes(v) && o.includes(v)))
        .sort();
    let status = !list.length
      ? "missing"
      : !h.length && !o.length
        ? "ocr_low_confidence"
        : h.length && o.length
          ? JSON.stringify(h) === JSON.stringify(o)
            ? "cross_source_match"
            : "cross_source_difference"
          : h.length
            ? "html_only"
            : "ocr_only";
    const review = job.reviews[f.key];
    let selected_values = [],
      evidence_refs = [];
    if (review?.decision === "confirm") {
      const picked = list.filter((c) =>
        review.candidate_ids.includes(c.candidate_id),
      );
      selected_values = [...new Set(picked.map((c) => c.normalized))];
      evidence_refs = [...new Set(picked.map((c) => c.evidence_ref))];
      status = "review_confirmed";
    } else if (review?.decision === "exclude") status = "excluded";
    return {
      key: f.key,
      label: f.label,
      comparison_status: status,
      html_values: h,
      ocr_values: o,
      matching_values: matching,
      different_values: different,
      candidates: list,
      selected_values,
      evidence_refs,
      review_required:
        !!list.length && !["review_confirmed", "excluded"].includes(status),
    };
  });
  const p = job.source_product,
    evidence = {
      "api:name": { kind: "commerce_api", path: "name" },
      "api:salePrice": {
        kind: "commerce_api",
        path: "origin_product.salePrice",
      },
    };
  for (const f of fields)
    for (const ref of f.evidence_refs) {
      const src = sources.find((s) => s.source_id === ref);
      evidence[ref] = structuredClone(src);
      if (src.kind === "image_ocr") {
        const image = job.images.find((i) => i.image_id === src.image_id);
        Object.assign(evidence[ref], {
          image_url: image.source_url,
          image_sha256: image.image_sha256,
          ocr_engine: job.ocr_engine,
          recognition_source: "browser_submitted",
        });
      }
    }
  const facts = [];
  if (p.name)
    facts.push({
      key: "product_name",
      label: "상품명",
      values: [p.name],
      unit: null,
      evidence_refs: ["api:name"],
      status: "api_observed",
    });
  if (p.origin_product?.salePrice != null)
    facts.push({
      key: "sale_price",
      label: "판매가",
      values: [String(p.origin_product.salePrice)],
      unit: "KRW",
      evidence_refs: ["api:salePrice"],
      status: "api_observed",
    });
  for (const f of fields)
    if (f.comparison_status === "review_confirmed")
      facts.push({
        key: f.key,
        label: f.label,
        values: f.selected_values,
        unit: null,
        evidence_refs: f.evidence_refs,
        status: "review_confirmed",
      });
  const canonical = {
    schema_version: "product-facts-0.1.0",
    policy_version: job.policy.version,
    policy_digest: await hash(job.policy, 20),
    product_id: String(p.binding.originProductNo),
    channel_product_id: String(p.binding.channelProductNo ?? ""),
    observed_at: p.observed_at ?? null,
    facts,
    excluded_fields: fields
      .filter((f) => f.comparison_status === "excluded")
      .map((f) => f.key),
    pending_review_fields: fields
      .filter((f) => f.review_required)
      .map((f) => f.key),
    missing_fields: fields
      .filter((f) => f.comparison_status === "missing")
      .map((f) => f.key),
    evidence,
    scope: "상품 사실 자료. 주문·광고 분석 Context와 자동 병합하지 않음",
    source_snapshot_id:
      "material_source_" +
      (await hash(
        [p, job.parsed, job.images.map((i) => [i.image_id, i.image_sha256])],
        20,
      )),
    coverage: {
      ...job.coverage,
      ocr_engine: job.ocr_engine,
      ocr_completed: job.images.filter((i) => i.status === "completed").length,
      ocr_failed: job.images.filter((i) => i.status !== "completed").length,
      comparison_rule:
        "exact_normalized_values; never proves factual correctness",
    },
  };
  canonical.artifact_id = "facts_" + (await hash(canonical, 20));
  Object.assign(job, { fields, sources, canonical });
  return job;
}
