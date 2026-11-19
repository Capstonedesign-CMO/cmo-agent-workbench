const $ = id => document.getElementById(id);
const variants = ["A", "B", "C", "C+", "D"];
const usd = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4,
});
const money = micro => usd.format(micro / 1_000_000);
const date = value => new Date(value).toLocaleString("ko-KR", {timeZone: "Asia/Seoul"});
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const guidelineMetrics = [["opening", "게시글 열기"], ["link", "상품 링크 클릭"]];
const linkMetrics = [["test_link", "테스트 주소 클릭"], ["actual_link", "스마트스토어 주소 클릭"]];

export function personaLab(api, node) {
  let posts = [], quote, active, processing = false, pending = false, paused = false;
  let revision = 0, modelReady = false, startId;
  const message = text => { $("persona-message").textContent = text; };
  const inputs = () => Array.from($("persona-posts").querySelectorAll("select"));
  const chosen = () => inputs().map(select => select.value).filter(Boolean);
  const linkOnly = () => $("persona-mode").value === "link_only";

  function controls() {
    for (const select of inputs()) select.disabled = processing || pending || !select.options[1];
    $("persona-count").disabled = processing || pending;
    $("persona-mode").disabled = processing || pending;
    $("persona-budget").disabled = processing || pending;
    $("persona-quote").disabled = processing || pending || !modelReady || chosen().length < (linkOnly() ? 1 : 2);
    $("persona-start").hidden = !quote || processing;
    $("persona-start").disabled = pending;
    $("persona-pause").hidden = !processing || paused;
    $("persona-resume").hidden = processing || pending || !["ready", "running"].includes(active?.status);
  }

  function renderPostOptions(prior = new Set(), preferred = new Set()) {
    const isLink = linkOnly();
    const latestSnapshot = (posts.find(post => preferred.has(post.id)) || posts[0])?.snapshot_id;
    const labels = (isLink ? [null] : variants).map(variant => {
      const field = node("label", variant ? "지침 " + variant : "기준 문안");
      const select = document.createElement("select");
      const options = variant ? posts.filter(post => post.variant === variant) : posts;
      select.add(new Option(options.length ? "선택 안 함" : "저장 문안 없음", ""));
      for (const post of options) {
        const text = [isLink ? post.variant : "", post.label, post.source_end, date(post.created_at)].filter(Boolean).join(" · ");
        select.add(new Option(text, post.id));
      }
      const preselected = options.find(post => preferred.has(post.id))
        ?? options.find(post => prior.has(post.id))
        ?? options.find(post => post.snapshot_id === latestSnapshot);
      select.value = preselected?.id ?? "";
      select.addEventListener("change", invalidateQuote);
      field.append(select);
      return field;
    });
    $("persona-posts").classList.toggle("persona-single", isLink);
    $("persona-posts").replaceChildren(...labels);
    $("persona-intro").textContent = isLink
      ? "같은 가상 독자에게 같은 문안을 두 번 보여주고, 테스트 주소와 실제 상품 주소만 바꿔 클릭 의향을 물어요."
      : "문안별로 게시글 열기와 테스트 주소 클릭 의향을 비교해요.";
    if (!posts.length) message(isLink ? "이 상품·채널의 문안을 하나 생성하면 비교할 수 있어요."
      : "이 상품·채널에서 문안을 두 가지 이상 생성하면 비교할 수 있어요.");
    controls();
  }

  function invalidateQuote() {
    quote = null;
    startId = undefined;
    message("");
    controls();
  }

  async function refresh({product, channel, label, prefer = []}) {
    $("persona-panel").hidden = false;
    const token = ++revision;
    const prior = new Set(chosen());
    invalidateQuote();
    modelReady = false;
    posts = [];
    $("persona-scope").textContent = label;
    $("persona-posts").replaceChildren(node("p", "문안을 불러오는 중이에요.", "muted"));
    try {
      const params = new URLSearchParams({product_id: product, channel});
      const data = await api("/persona/posts?" + params);
      if (token !== revision) return;
      modelReady = data.ready;
      posts = data.items;
      if (prefer.length > 1) $("persona-mode").value = "guidelines";
      renderPostOptions(prior, new Set(prefer));
      if (!modelReady) message("페르소나 평가 모델 연결을 확인해주세요.");
    } catch (error) {
      if (token !== revision) return;
      $("persona-posts").replaceChildren(node("p", error.message, "muted"));
    }
    if (token === revision) controls();
  }

  function render(result) {
    active = result;
    $("persona-output").hidden = false;
    const isLink = result.mode === "link_only";
    $("persona-result-title").textContent = result.product_name + " · 페르소나 " + result.personas + "명" + (isLink ? " · 링크 비교" : "");
    const status = result.status === "completed" ? "완료" : result.status === "budget_reached" ? "예산 상한 도달"
      : processing ? (paused ? "일시정지 중" : "평가 중") : "계속 평가 가능";
    $("persona-progress").textContent = [
      status, result.processed + "/" + result.count + "건 처리", "미확인·실패 " + result.failed + "건",
      "사용액 추산 " + money(result.accounted_micro) + " / " + money(result.budget_cents * 10000),
    ].join(" · ");
    const progress = $("persona-progress-bar");
    progress.max = result.count;
    progress.value = result.processed;
    const cards = result.posts.map(post => {
      const card = node("article", "", "result persona-score");
      card.append(node("h4", "지침 " + post.variant), node("p", post.label));
      for (const [metric, label] of isLink ? linkMetrics : guidelineMetrics) {
        const {yes, n} = result.scores[post.id][metric];
        const row = node("div", "", "persona-metric");
        row.append(node("span", label), node("strong", n ? Math.round(100 * yes / n) + "% · " + yes + "/" + n : "응답 대기"));
        card.append(row);
        if (isLink) card.append(node("p", result.links[metric], "muted persona-url"));
        if (n) {
          const meter = document.createElement("meter");
          meter.max = n;
          meter.value = yes;
          meter.setAttribute("aria-label", "지침 " + post.variant + " " + label);
          card.append(meter);
        }
      }
      return card;
    });
    $("persona-scores").classList.toggle("persona-single", isLink);
    $("persona-scores").replaceChildren(...cards);
    $("persona-paired").hidden = !isLink;
    if (isLink) {
      const {n, actual_only, test_only} = result.comparison;
      $("persona-paired").textContent = "두 조건에 모두 답한 " + n + "명 중 실제 주소만 클릭 " + actual_only +
        "명 · 테스트 주소만 클릭 " + test_only + "명";
    }
    controls();
  }

  async function evaluate() {
    if (processing || !active || !["ready", "running"].includes(active.status)) return;
    processing = true;
    paused = false;
    controls();
    message("평가를 진행 중이에요. 화면을 닫으면 완료된 응답까지 저장돼요.");
    try {
      while (!paused && ["ready", "running"].includes(active.status)) {
        const result = await api("/persona/step", {id: active.id});
        render(result);
        if (!paused && result.status === "running") await delay(1500);
      }
      if (active.status === "budget_reached") message("예산 상한 안에서 추가 요청을 보낼 수 없어 멈췄어요. 아래에 집계된 응답을 확인할 수 있어요.");
      else if (paused) message("평가를 일시정지했어요. 저장된 지점에서 이어서 평가할 수 있어요.");
      else message("평가 결과를 저장했어요.");
    } catch (error) {
      message(error.message + " 계속 평가를 눌러 저장된 지점에서 이어갈 수 있어요.");
    } finally {
      processing = false;
      render(active);
      if ($("persona-history").open) void history();
    }
  }

  async function history() {
    const container = $("persona-history-items");
    container.replaceChildren(node("p", "평가 기록을 불러오는 중이에요.", "muted"));
    try {
      const {items} = await api("/persona/tests");
      if (!items.length) return container.replaceChildren(node("p", "저장된 평가가 없어요.", "muted"));
      container.replaceChildren(...items.map(item => {
        const button = node("button", "", "history-row");
        button.type = "button";
        button.append(node("strong", item.product_name),
          node("span", [item.mode === "link_only" ? "링크 비교" : item.posts.map(post => post.variant).join("·"),
            item.personas + "명", date(item.started_at)].join(" · "), "muted"));
        button.addEventListener("click", async () => {
          if (processing || pending) return;
          pending = true;
          controls();
          try {
            render(await api("/persona/tests/" + item.id));
            message("");
          } catch (error) { message(error.message); }
          finally { pending = false; controls(); }
        });
        return button;
      }));
    } catch (error) { container.replaceChildren(node("p", error.message, "muted")); }
  }

  for (const id of ["persona-count", "persona-budget"]) $(id).addEventListener("input", invalidateQuote);
  $("persona-mode").addEventListener("change", () => {
    const prior = new Set(chosen());
    invalidateQuote();
    renderPostOptions(prior);
  });
  $("persona-quote").addEventListener("click", async () => {
    const budget = $("persona-budget");
    if (!budget.value || !budget.checkValidity()) return budget.reportValidity();
    const args = {post_ids: chosen(), personas: Number($("persona-count").value), budget_cents: Math.round(Number(budget.value) * 100),
      mode: $("persona-mode").value};
    const token = revision;
    pending = true;
    controls();
    try {
      const result = await api("/persona/quote", args);
      if (token !== revision) return;
      quote = args;
      startId = crypto.randomUUID();
      message(result.count + "회 모델 요청 · 예상 약 " + money(result.estimate_micro) +
        " · 상한 " + money(args.budget_cents * 10000) + " · 이전 실험 사용량 기준");
    } catch (error) { if (token === revision) message(error.message); }
    finally { pending = false; controls(); }
  });
  $("persona-start").addEventListener("click", async () => {
    if (!quote || pending || processing) return;
    pending = true;
    controls();
    try {
      render(await api("/persona/start", {...quote, id: startId}));
      quote = null;
    } catch (error) { message(error.message); return; }
    finally { pending = false; controls(); }
    await evaluate();
  });
  $("persona-pause").addEventListener("click", () => { paused = true; controls(); });
  $("persona-resume").addEventListener("click", evaluate);
  $("persona-history").addEventListener("toggle", () => { if ($("persona-history").open) void history(); });
  return {refresh};
}
