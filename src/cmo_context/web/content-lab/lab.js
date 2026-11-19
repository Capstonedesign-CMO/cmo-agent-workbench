import {personaLab} from "./persona.js";

const $ = id => document.getElementById(id);
const storageKey = "cmo-content-lab-guidelines-v1";
const variants = ["A", "B", "C", "C+", "D"];
let setup, active = "A", drafts = {}, saved = {}, currentProduct, busy = false;
const results = new Map();
const sourceCache = new Map();

async function api(route, body) {
  const options = body === undefined ? {} : {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
    signal: AbortSignal.timeout(body.variant === "B" && route === "/generate" ? 55000 : 30000),
  };
  const response = await fetch("/content/lab" + route, options);
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : "입력 형식을 확인해주세요.");
  return data;
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

const persona = personaLab(api, node);

function refreshPersona(prefer = []) {
  if (!setup?.shared_history || !$("product").value || !$("channel").value) return;
  const product = $("product").value, channel = $("channel").value;
  return persona.refresh({product, channel, prefer,
    label: $("product").selectedOptions[0].textContent + " · " + setup.channels[channel]});
}

function supportsCPlus() {
  return setup?.reference_channels?.includes($("channel").value);
}

function renderCPlusReferences() {
  const channel = $("channel").value;
  const examples = active === "C+" ? setup?.reference_examples?.[channel] ?? [] : [];
  $("c-plus-references").hidden = !examples.length;
  $("c-plus-channel").textContent = examples.length ? setup.channels[channel] : "";
  const links = referenceLinks(examples);
  $("c-plus-excerpts").replaceChildren(...examples.map(({part, excerpt}, index) => {
    const row = node("li", "");
    const heading = node("div", "", "heading");
    links[index].textContent = "출처 보기 ↗";
    links[index].setAttribute("aria-label", "발췌 " + (index + 1) + " 출처 보기");
    heading.append(node("span", part, "muted"), links[index]);
    row.append(heading, node("blockquote", excerpt));
    return row;
  }));
}

function toggleControls() {
  const hasInput = Boolean(setup && currentProduct?.facts.detail);
  for (const id of ["product", "channel", "audience", "goal", "use-metrics", "guideline", "save", "reset"]) {
    $(id).disabled = busy || !setup;
  }
  $("preview").disabled = busy || !hasInput;
  const bDetail = setup?.variants?.B?.principles_version && $("channel").value === "detail";
  const blocked = (bDetail && active === "B") || (active === "C+" && !supportsCPlus());
  $("run").disabled = busy || !hasInput || !setup?.ready || blocked;
  $("run-all").disabled = busy || !hasInput || !setup?.ready || Boolean(bDetail) || !supportsCPlus();
  if(blocked) $("preview").disabled = true;
  if(active === "C+") {
    $("save").disabled = true;
    $("reset").disabled = true;
    $("c-plus-policy").textContent = supportsCPlus()
      ? "아래 발췌와 C 작성 지침을 함께 모델에 보내요."
      : "원문 발췌를 확보한 블로그·Threads·X·당근에서 사용할 수 있어요.";
  }
  for (const button of $("tabs").children) button.disabled = busy;
}

function selectVariant(id) {
  active = id;
  $("guideline").value = drafts[id === "C+" ? "C" : id];
  $("guideline").readOnly = id === "C+";
  for (const tab of $("tabs").children) tab.setAttribute("aria-pressed", String(tab.dataset.id === id));
  const originalB = id === "B" && Boolean(setup.variants.B.principles_version);
  $("guideline").maxLength = originalB ? 100000 : 12000;
  $("guideline").classList.toggle("json-editor",originalB);
  $("guideline").scrollTop = 0;
  $("source-area").hidden = !originalB && (id === "C+" || id === "D" || Boolean(setup.shared_history));
  $("source-area").querySelector("summary").textContent = originalB ? "작성 원칙 원본 보기" : "이전 실험의 원본 지침 자료";
  $("source-area").open = false;
  $("b-policy").hidden = !originalB;
  $("c-plus-policy").hidden = id !== "C+";
  renderCPlusReferences();
  $("b-rubric-area").hidden = !originalB;
  $("b-rubric-area").open = false;
  $("video-source").hidden = id !== "D";
  if(originalB && $("channel").value === "detail") $("status").textContent = "B 원칙은 블로그·Threads·X·당근에 적용돼요.";
  toggleControls();
}

function clearResults() {
  results.clear();
  renderResults();
}

function bodyFor(id) {
  if(id === "B" && setup.variants.B.principles_version){
    try {
      const policy=JSON.parse(drafts[id]);
      if(!policy || Array.isArray(policy) || typeof policy.version!=="string" || !policy.channels) throw Error();
    } catch { throw Error("B 작성 원칙의 JSON 형식을 확인해주세요."); }
  }
  return {
    variant: id, guideline: drafts[id === "C+" ? "C" : id], product_id: $("product").value, channel: $("channel").value,
    audience: $("audience").value, goal: $("goal").value, use_metrics: $("use-metrics").checked,
  };
}

function metricPair(values, unit) {
  if (!values) return "미확인";
  const format = value => value == null ? "미확인" : Number(value).toLocaleString("ko-KR") + unit;
  return format(values.previous) + " → " + format(values.recent);
}

async function readProduct() {
  const id = $("product").value;
  currentProduct = null;
  $("metrics").replaceChildren();
  $("detail").textContent = "";
  $("detail-date").textContent = "";
  clearResults();
  toggleControls();
  if (!id) {
    $("status").textContent = "아임우드 수집본을 불러올 수 없어요.";
    return;
  }
  $("status").textContent = "상품 자료를 불러오는 중이에요.";
  try {
    const data = await api("/products/" + encodeURIComponent(id));
    if (id !== $("product").value) return;
    currentProduct = data;
    const facts = data.facts;
    $("metrics").replaceChildren(
      node("dt", "결제 수량"), node("dd", metricPair(data.analytics.paid_quantity, "개")),
      node("dt", "연결된 광고 클릭"), node("dd", metricPair(data.analytics.ad_clicks, "회")),
      node("dt", "등록 판매가"), node("dd", data.price == null ? "미확인" : Number(data.price).toLocaleString("ko-KR") + "원"),
    );
    $("detail").textContent = facts.detail || "확인된 상품 상세가 없어요.";
    $("detail-date").textContent = facts.detail_observed_at ? "상세 확인일 " + facts.detail_observed_at.slice(0, 10) : "";
    $("status").textContent = setup.ready ? "지침을 편집한 뒤 실행해보세요." : "서버에 모델 키를 연결하면 실행할 수 있어요.";
  } catch (error) {
    if (id === $("product").value) $("status").textContent = error.message;
  } finally {
    if (id === $("product").value) toggleControls();
  }
}

function saveDrafts() {
  if(active === "B" && setup.variants.B.principles_version){
    try { bodyFor(active); }
    catch (error) { $("status").textContent=error.message; return; }
  }
  const next = {...saved, [active]: drafts[active]};
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    if(active === "B" && setup.variants.B.principles_version) localStorage.setItem(storageKey + "-b-base", setup.variants.B.principles_version + ":json");
    saved = next;
    $("status").textContent = active + " 지침을 이 브라우저에 저장했어요.";
  } catch {
    $("status").textContent = "브라우저에 지침을 저장할 수 없어요.";
  }
}

const reviewLabels = {failed:"검토 기준 미충족",reviewed:"검토 완료",not_reviewed:"평가 모델 미검토"};
const verdictLabels = {pass:"통과",fail:"실패",not_applicable:"해당 없음"};

function productUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password &&
      ["smartstore.naver.com", "m.smartstore.naver.com"].includes(url.host) &&
      /^\/[a-z0-9_-]+\/products\/\d+$/i.test(url.pathname)) return url.href;
  } catch {}
  return null;
}

function copyText(copy, url) {
  return [copy.title, copy.body, copy.cta, url, copy.hashtags?.join(" ")].filter(Boolean).join("\n\n");
}

function productLink(url) {
  const link = node("a", "스마트스토어 상품 보기 ↗", "product-link");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function referenceLinks(examples = []) {
  return examples.map(({source_url,part},index) => {
    const link = node("a", "발췌 " + (index + 1) + " 출처 · " + part, "product-link");
    link.href = source_url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  });
}

function copyControls(result) {
  const url = productUrl(result.product_url);
  const actions = node("div", "", "toolbar copy-actions");
  const button = node("button", "문안 복사");
  const status = node("span", "", "muted");
  status.setAttribute("role", "status");
  button.type = "button";
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(copyText(result.copy, url));
      status.textContent = url ? "상품 링크와 함께 복사했어요." : "문안을 복사했어요.";
    } catch {
      status.textContent = "문안을 선택해서 복사해주세요.";
    }
  });
  actions.append(button, status);
  return actions;
}

function reviewText(review) {
  if (!review) return "";
  const results=[...(review.code || []), ...(review.items || [])];
  return [reviewLabels[review.status], review.rubric_version, review.model, review.error_code,
    ...results.map(r => [r.id, verdictLabels[r.verdict] || r.verdict, r.reason].join(" · ")),
    ...(review.manual?.length ? ["별도 확인 항목", ...review.manual.map(r => r.id + " · " + r.question)] : [])].filter(Boolean).join("\n");
}

function renderResults() {
  const container = $("results");
  container.replaceChildren();
  if (!results.size) {
    container.append(node("p", "아직 생성된 문안이 없어요.", "muted"));
    $("result-context").textContent = "";
    return;
  }
  $("result-context").textContent = $("product").selectedOptions[0]?.text + " · " + $("channel").selectedOptions[0]?.text;
  for (const id of variants) {
    const result = results.get(id);
    if (!result) continue;
    const card = node("article", "", "result");
    card.append(node("h3", id + " · " + setup.variants[id].label));
    if (result.pending) card.append(node("p", "생성 중", "muted"));
    else if (result.error) card.append(node("p", result.error));
    else {
      const copy = result.copy;
      const usage = result.usage;
      const timing = result.seconds + "초" + (usage.input_tokens == null ? "" : " · 입력 " + usage.input_tokens + " / 출력 " + usage.output_tokens + " 토큰");
      card.append(node("p", timing, "muted"), node("h4", copy.title), node("p", copy.body), node("p", copy.cta, "cta"));
      const url = productUrl(result.product_url);
      card.append(url ? productLink(url) : node("p", "확인된 상품 링크가 없어요.", "muted"));
      if(copy.hashtags?.length) card.append(node("p", copy.hashtags.join(" "), "muted"));
      if(result.review){
        const details=node("details","");
        details.append(node("summary", reviewLabels[result.review.status] + " · B 평가 기준"),
          node("pre",reviewText(result.review)));
        card.append(details);
      }
      card.append(copyControls(result));
    }
    container.append(card);
  }
}

async function run(ids) {
  let jobs;
  try { jobs = ids.map(bodyFor); }
  catch (error) { $("status").textContent=error.message; return; }
  if (jobs.some(job => !job.guideline.trim() || !job.goal.trim())) {
    $("status").textContent = "지침과 목표를 입력해주세요.";
    return;
  }
  busy = true;
  toggleControls();
  for (const job of jobs) results.set(job.variant, {pending: true});
  renderResults();
  let succeeded = 0;
  try {
    for (const job of jobs) {
      $("status").textContent = job.variant + " 지침으로 작성 중이에요.";
      try {
        const payload = setup.shared_history ? {...job, request_id: crypto.randomUUID()} : job;
        results.set(job.variant, await api("/generate", payload));
        succeeded++;
      } catch (error) {
        results.set(job.variant, {error: error.message});
      }
      renderResults();
    }
    $("status").textContent = succeeded + "/" + jobs.length + "개 문안 생성 완료";
  } finally {
    busy = false;
    toggleControls();
    if (setup.shared_history) {
      void loadHistory();
      void refreshPersona(ids.map(id => results.get(id)?.id).filter(Boolean));
    }
  }
}

async function loadHistory() {
  const container = $("history-items");
  $("refresh-history").disabled = true;
  try {
    const {items} = await api("/runs");
    container.replaceChildren();
    if (!items.length) container.append(node("p", "아직 저장된 문안이 없어요.", "muted"));
    for (const row of items) {
      const button = node("button", "", "history-row");
      button.type = "button";
      const date = new Date(row.started_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"});
      button.append(node("strong", row.title || row.product_name),
        node("span", [row.variant, setup.channels[row.channel], {completed:"완료",pending:"진행 중",failed:"응답 실패"}[row.state], date].join(" · "), "muted"));
      button.addEventListener("click", async () => {
        try {
          const saved = await api("/runs/" + encodeURIComponent(row.id));
          const url = productUrl(saved.product_url);
          $("dialog-title").textContent = "저장된 실행 · " + saved.variant;
          $("prompt").textContent = [saved.product_name, setup.channels[saved.channel] + " · " + saved.model,
            "상품 자료 종료 " + saved.source_end, saved.copy ? copyText(saved.copy, url) : "저장된 문안 없음",
            saved.principles_version ? "작성 원칙 " + saved.principles_version + " · 평가 " + saved.rubric_version : "",
            "실행 당시 지침\n" + saved.guideline, saved.reference_examples?.map(({part,excerpt}) => part + "\n" + excerpt).join("\n\n"),
            reviewText(saved.review)].filter(Boolean).join("\n\n");
          $("dialog-copy").replaceChildren(...(url ? [productLink(url)] : []), ...referenceLinks(saved.reference_examples),
            ...(saved.copy ? [copyControls(saved)] : []));
          $("dialog-copy").hidden = !$("dialog-copy").childElementCount;
          $("prompt-dialog").showModal();
        } catch (error) { $("status").textContent = error.message; }
      });
      container.append(button);
    }
  } catch (error) {
    container.replaceChildren(node("p", error.message, "muted"));
  } finally { $("refresh-history").disabled = false; }
}

async function loadExperiment() {
  try {
    const res = await fetch("/workbench-assets/content-lab/reports/summary-100.json");
    if (!res.ok) return;
    const {overall, execution} = await res.json();
    $("experiment-stats").textContent = `문안 ${execution.post_count}편 · 응답 ${execution.valid_ballots.toLocaleString("ko-KR")}건 · 링크 클릭 의향 A ${overall.link.A.yes}, B ${overall.link.B.yes}, C ${overall.link.C.yes}, D ${overall.link.D.yes} / 각 ${overall.link.A.n}`;
    $("experiment").hidden = false;
  } catch {}
}

async function init() {
  try {
    setup = await api("/setup");
    if (setup.shared_history) {
      const guides = await fetch("/workbench-assets/content-lab/setup-guides.json");
      if (!guides.ok) throw Error("기본 지침을 불러오지 못했어요.");
      setup.variants = await guides.json();
      $("run-history").hidden = false;
      void loadHistory();
      void loadExperiment();
    }
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) || "{}");
      saved = Object.fromEntries(variants.filter(id => id !== "C+" && typeof stored?.[id] === "string").map(id => [id, stored[id]]));
      const bBase = setup.variants.B.principles_version && setup.variants.B.principles_version + ":json";
      if(bBase && saved.B !== undefined && localStorage.getItem(storageKey + "-b-base") !== bBase){
        localStorage.setItem(storageKey + "-b-before-json-editor",saved.B);
        delete saved.B;
        localStorage.setItem(storageKey,JSON.stringify(saved));
      }
    } catch { saved = {}; }
    for (const id of variants.filter(id => setup.variants[id])) {
      drafts[id] = saved[id] ?? setup.variants[id].guideline;
      const button = node("button", id);
      button.type = "button";
      button.dataset.id = id;
      button.append(node("span", setup.variants[id].label));
      button.addEventListener("click", () => selectVariant(id));
      $("tabs").append(button);
    }
    for (const row of setup.products) $("product").add(new Option(row.label, row.product_id));
    for (const [id, label] of Object.entries(setup.channels)) $("channel").add(new Option(label, id));
    $("model").textContent = "문안 생성 · " + setup.model + (setup.ready ? "" : " · 연결 필요");
    $("store").textContent = setup.snapshot.name || "스토어 데이터";
    if (setup.snapshot.sales_period_end) $("snapshot").textContent = "집계 기준 " + setup.snapshot.sales_period_end;
    const today = new Date().toLocaleDateString("sv-SE", {timeZone: "Asia/Seoul"});
    const lag = (Date.parse(today) - Date.parse(setup.snapshot.sales_period_end)) / 86400000;
    if (lag >= 2) {
      $("stale-snapshot").textContent = "최근 수집본 게시 지연 · " + setup.snapshot.sales_period_end + "까지의 집계를 사용해요.";
      $("stale-snapshot").hidden = false;
    }
    const {previous, recent} = setup.snapshot;
    if (previous && recent) $("periods").textContent = previous.start + " ~ " + previous.end + " / " + recent.start + " ~ " + recent.end;
    selectVariant("A");
    void refreshPersona();
    await readProduct();
  } catch (error) {
    $("status").textContent = error.message;
  }
}

$("product").addEventListener("change", () => { void readProduct(); void refreshPersona(); });
for (const id of ["channel", "goal", "audience", "use-metrics"]) $(id).addEventListener("change", () => {
  clearResults();
  toggleControls();
  if (id === "channel") {
    renderCPlusReferences();
    void refreshPersona();
  }
  if(id === "channel" && active === "B" && setup?.variants.B?.principles_version)
    $("status").textContent = $("channel").value === "detail" ? "B 원칙은 블로그·Threads·X·당근에 적용돼요." : "지침을 편집한 뒤 실행해보세요.";
});
$("guideline").addEventListener("input", () => { drafts[active] = $("guideline").value; });
$("save").addEventListener("click", saveDrafts);
$("reset").addEventListener("click", () => {
  drafts[active] = setup.variants[active].guideline;
  $("guideline").value = drafts[active];
  $("status").textContent = active + " 기본 지침을 편집기에 불러왔어요.";
});
$("preview").addEventListener("click", async () => {
  try {
    const {messages, reference_examples} = await api("/preview", bodyFor(active));
    $("dialog-title").textContent = "실제 모델 입력";
    $("dialog-copy").replaceChildren(...referenceLinks(reference_examples));
    $("dialog-copy").hidden = !$("dialog-copy").childElementCount;
    $("prompt").textContent = messages.map(message => message.role + "\n" + message.content).join("\n\n");
    $("prompt-dialog").showModal();
  } catch (error) { $("status").textContent = error.message; }
});
$("source-area").addEventListener("toggle", async () => {
  if (!$("source-area").open) return;
  const id = active;
  $("source").textContent = "원본을 불러오는 중이에요.";
  try {
    if (!sourceCache.has(id)){
      if(id === "B" && setup.shared_history && setup.variants.B.principles_version){
        const res=await fetch("/workbench-assets/content-lab/b-principles.json");
        if(!res.ok) throw Error("작성 원칙 원본을 불러오지 못했어요.");
        sourceCache.set(id,await res.text());
      }else sourceCache.set(id,(await api("/sources/" + id)).text);
    }
    if (id === active) $("source").textContent = sourceCache.get(id) ?? "이 환경에는 이전 실험 원본이 없어요.";
  } catch (error) { if (id === active) $("source").textContent = error.message; }
});
$("b-rubric-area").addEventListener("toggle", async () => {
  if (!$("b-rubric-area").open || $("b-rubric").textContent) return;
  try {
    const res=await fetch(setup.shared_history ? "/workbench-assets/content-lab/b-evaluation.json" : "/content/lab/rubric");
    if(!res.ok) throw Error("평가 기준 원본을 불러오지 못했어요.");
    $("b-rubric").textContent=await res.text();
  } catch(error) { $("status").textContent=error.message; }
});
$("run").addEventListener("click", () => run([active]));
$("run-all").addEventListener("click", () => run(variants));
$("refresh-history").addEventListener("click", loadHistory);
init();
