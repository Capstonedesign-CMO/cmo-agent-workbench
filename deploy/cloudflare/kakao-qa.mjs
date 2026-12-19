import {requestKakaoEvidence,MAX_REQUEST_BYTES} from './kakao-evidence.mjs';
import {koreaDay} from './chat-pilot.mjs';
import {firstCheck,preferredAction,productCard,recentQaContext} from './kakao-pilot.mjs';

const MAX_CONCURRENT_REQUESTS = 3;
const PENDING_MS = 35000;
const MAX_QUESTION_CHARS = 1200;
const FAST_REPLY_MS = 2200;
const ANSWER_VERSION = 6; // Current-price evidence; do not reuse base-price answers.
const STATUS = '답변 확인';
const todayButton = {label: '오늘의 제안', action: 'message', messageText: '오늘의 제안'};
const cut = (value, length) => [...String(value ?? '')].slice(0, length).join('');
const quantity = value => value == null ? '미확인' : Number(value).toLocaleString('ko-KR');
const compact = text => text.normalize('NFKC').replace(/[\s?!.,。！？]/g, '');
const qaProducts = overview => overview.qa_products || overview.top3;
function priceDescription(product) {
  const pricing=product?.pricing;
  if (pricing) {
    if (pricing.status!=='available'||!Number.isFinite(Date.parse(pricing.valid_until))||Date.now()>Date.parse(pricing.valid_until))
      return '현재 할인 적용 가격을 확인하지 못했어요. 상품 페이지에서 확인해 주세요.';
    return `확인된 상품 가격 ${quantity(pricing.current_price)}원`+
      (pricing.discounted?` · 할인 전 기본가 ${quantity(pricing.base_price)}원`:'')+
      `\n가격 확인 시각 ${pricing.observed_at}`;
  }
  return product?.price==null?'가격 정보가 아직 수집되지 않았어요.':
    `등록 기본가 ${quantity(product.price)}원 · 현재 할인 적용 가격은 별도 확인이 필요해요.`;
}
const productById = (overview,id) => overview.top3.find(p=>p.product_id===id)||qaProducts(overview).find(p=>p.product_id===id);
const namedProduct = (query, overview) => {
  const matches = qaProducts(overview).filter(p=>p.name&&query.includes(compact(p.name)));
  return matches.length===1?productById(overview,matches[0].product_id):null;
};
const isSellingPointQuestion = query => /소구점|셀링포인트|차별점|강점|매력|뭘강조|뭐를강조|어떤점을강조/.test(query);

function merchandisingAnswer(overview, product, compareCompetitors) {
  const available=qaProducts(overview);
  const products=product?[product]:available;
  if (!products.length) return qaResponse('상품명이나 상세 정보가 들어오면 강조할 특징부터 같이 볼 수 있어요.');
  const wood=products.filter(p=>/원목|나무/.test(p.name||''));
  const useLabels=[...new Set(products.flatMap(p=>p.name?.match(/받침대|수납함|보관함|찻상|트레이|독서대|탁상용|룸미러|벽걸이|목걸이|촛대|십자가|키링/g)||[]))].slice(0,3);
  const examples=products.slice(0,3).map(p=>cut(p.name,32)).join(' · ');
  const mostlyWood=wood.length>0&&wood.length*2>=products.length;
  const theme=mostlyWood
    ?'등록 상품명에서 보이는 소구점 후보는 원목·나무 소재와 쓰임새예요.'
    :'등록 상품명에서 확인할 수 있는 쓰임새를 먼저 앞세워 보세요.';
  const lines=[theme,`상품명 근거 · ${examples}`];
  if (useLabels.length) lines.push(`${useLabels.join('·')}처럼 “어디에, 어떻게 쓰는지”를 상품 사진이나 첫 문장에 붙여 보여주세요.`);
  const leader=[...products].sort((a,b)=>(b.metrics?.paid_quantity?.recent??-1)-(a.metrics?.paid_quantity?.recent??-1))[0];
  const recent=leader?.metrics?.paid_quantity?.recent;
  if (recent>0) {
    lines.push(`먼저 소개해 볼 상품은 ${cut(leader.name,32)}이에요. 최근 28일 주문 ${quantity(recent)}개로 확인돼요.`);
  }
  if (compareCompetitors) lines.push('다른 스토어의 상품·가격 자료가 들어오면 차이도 비교할 수 있어요.');
  lines.push('실제 구매 이유는 후기나 고객 문의에서 어떤 표현이 반복되는지 확인해 보세요.');
  lines.push((overview.store.id==='kakao-development'?'개발용 예시 자료 · 기준일 ':'자료 기준일 ') + overview.snapshot.end);
  return qaResponse(lines.join('\n\n'));
}

function storeOrderLine(overview) {
  const orders = overview.store_summary?.orders_28d;
  if (!orders?.covered_products) return '두 기간을 모두 비교할 수 있는 주문 자료가 아직 없어요.';
  const coverage = `두 기간 모두 수집된 ${quantity(orders.covered_products)}/${quantity(overview.compared_products)}개 상품 기준`;
  return `주문 수량은 직전 28일 ${quantity(orders.previous)}개에서 최근 28일 ${quantity(orders.recent)}개예요. (${coverage})`;
}

function orderDeclineCheck(product) {
  if (product.recent === 0 || (product.sale_status && product.sale_status !== 'SALE')) {
    return '주문이 끊긴 날짜부터 확인하고, 그때 품절·판매 중지·옵션 변경이 있었는지 대조해 보세요.';
  }
  if (product.recent_ad_cost > 0 && product.recent_ad_purchases === 0) {
    return `최근 14일 광고비 ${quantity(product.recent_ad_cost)}원에 광고 구매 0건이에요. 주문이 줄기 시작한 날 전후의 유입과 광고 클릭·구매를 비교해 보세요.`;
  }
  return '같은 기간 상품 방문 수와 구매 전환율을 비교해 유입이 줄었는지, 방문 후 구매가 줄었는지 확인해 보세요.';
}

function orderDeclineBreakdown(overview, includeChecks) {
  const change = overview.store_summary?.order_change;
  if (!change?.biggest_declines.length) return [];
  const {lost_orders, gained_orders, declining_products, biggest_declines} = change;
  const lines = [`줄어든 상품은 ${declining_products}개로 합계 ${quantity(lost_orders)}개 감소했어요.`];
  if (gained_orders) {
    lines[0] += ` 다른 상품에서는 ${quantity(gained_orders)}개 늘었어요.`;
  }
  const shown = biggest_declines.reduce((sum, product) => sum + product.loss, 0);
  for (const product of biggest_declines) {
    const row = `• ${cut(product.name,32)}  ${quantity(product.previous)} → ${quantity(product.recent)}개 (−${quantity(product.loss)}개)`;
    lines.push(includeChecks ? row + '\n  ' + orderDeclineCheck(product) : row);
  }
  if (declining_products > biggest_declines.length) {
    lines.push(`• 나머지 ${declining_products-biggest_declines.length}개 상품 합계 −${quantity(lost_orders-shown)}개`);
  }
  return lines;
}

function answerOrderDecline(overview) {
  const orders = overview.store_summary?.orders_28d;
  const lines = [storeOrderLine(overview)];
  if (orders?.covered_products) {
    const net = orders.recent - orders.previous;
    if (net < 0) lines.push(`비교한 상품의 주문 수량이 전체 ${quantity(-net)}개 줄었어요.`);
    else lines.push(net === 0 ? '비교한 상품의 전체 주문 수량은 같아요.' : '비교한 상품의 전체 주문 수량은 늘었어요.');
    const breakdown = orderDeclineBreakdown(overview, true);
    if (breakdown.length) {
      lines.push('상품별 감소량과 원인을 좁히기 위해 볼 기록이에요.\n' + breakdown.join('\n\n'));
    } else {
      lines.push('비교한 상품 중 주문 수량이 줄어든 상품은 없어요.');
    }
  }
  lines.push((overview.store.id==='kakao-development'?'개발용 예시 자료 · 기준일 ':'자료 기준일 ') + overview.snapshot.end);
  return qaResponse(lines.join('\n\n'));
}

function actionReply(product, action, snapshot) {
  return {label:'첫 작업 보기',action:'message',messageText:'첫 작업 보기',extra:{
    cm_cmd:'action',product_id:product.product_id,action_id:action.id,snapshot_id:snapshot.id,
  }};
}

export function answerKakaoDirect(question, overview, session, now = new Date()) {
  const query = compact(question);
  const context = recentQaContext(session,overview,now);
  const selected = session.selected?.snapshot_id === overview.snapshot.id ? session.selected : null;
  const named = namedProduct(query, overview);
  const focus = named || productById(overview,context ? context.product_id : selected?.product_id);
  const storeMention = /가게|스토어|매장|전체/.test(query);
  if (isSellingPointQuestion(query)) {
    const product=named||(!storeMention?focus:null);
    return {response:merchandisingAnswer(overview,product,/경쟁|타사|다른가게|다른스토어/.test(query)),productId:product?.product_id??null,remember:true};
  }
  if (/(?:리뷰|후기|고객문의).*(?:평점|반응|평가|어때|어떤말|뭐라고)/.test(query)) {
    return {response:qaResponse('지금 답변에 쓸 수 있는 후기나 문의 내용이 없어요. 대표 후기나 문의 내용을 알려주시면 어떤 특징이 반복되는지 같이 볼 수 있어요.')};
  }
  const mentionsOrders = /주문|판매량/.test(query);
  const mentionsDecline = /줄|떨어|감소|하락/.test(query);
  const asksWhyOrWhere = /왜|원인|이유|어떤상품|어느상품|얼마나|뭘봐|무엇을봐/.test(query);
  const days = query.match(/(\d+)일/)?.[1];
  const otherPeriod = (days && days !== '28') || /어제|오늘|이번주|지난주|이번달|지난달|개월|\d+월/.test(query);
  if (!named && !otherPeriod && /뭐가잘팔|뭐가제일잘나가|(?:어떤|어느)상품이(?:제일|가장)?(?:잘팔|많이팔)|가장많이팔린상품|제일잘팔리는상품/.test(query)) {
    const products=qaProducts(overview).filter(p=>p.metrics?.paid_quantity?.recent!=null);
    const max=Math.max(0,...products.map(p=>Number(p.metrics.paid_quantity.recent)));
    const leaders=products.filter(p=>Number(p.metrics.paid_quantity.recent)===max);
    const lines=max>0?[
      `최근 28일 주문이 가장 많은 상품은 ${leaders.slice(0,3).map(p=>cut(p.name,32)).join(' · ')}이에요. ${leaders.length>1?'각 ':''}${quantity(max)}개예요.`,
      `최근 28일 주문이 수집된 ${products.length}/${overview.compared_products}개 상품 기준이에요.`,
    ]:[products.length?'최근 28일 자료에서 주문이 확인된 상품이 없어요.':'최근 28일 주문 수량을 비교할 자료가 아직 없어요.'];
    return {response:qaResponse(lines.join('\n\n')),productId:leaders.length===1&&max>0?leaders[0].product_id:null,remember:true};
  }
  if (!named && (storeMention || !focus) && mentionsOrders && mentionsDecline && asksWhyOrWhere && !otherPeriod) {
    return {response:answerOrderDecline(overview),productId:null,remember:true};
  }
  const storeQuestion = /^(?:(?:그럼|요즘|지금|최근|우리|내|저희))*(?:가게|스토어|매장)(?:은|는|가|의)?(?:요즘|지금|최근)?(?:전체(?:적인)?)?(?:(?:상태|상황|현황|성과|흐름)(?:은|는|이|가|을|를)?)?(?:좀)?(?:어때(?:요)?|어떤것같(?:아(?:요)?|나요)|어떤거같아(?:요)?|어떻(?:게보여(?:요)?|나요)|알려(?:줘|주세요)|(?:보여|봐)(?:줘|주세요)|요약해(?:줘|주세요)|진단해(?:줘|주세요))?$/.test(query);
  const nextQuestion = /^(?:그럼|지금|그러면|그래서)*(?:뭐|무엇|어떤것)부터(?:할까(?:요)?|해(?:야돼|야해|볼까|요|야하나요)|봐(?:야돼|야해|야하나요)|보면돼|하면돼(?:요)?|하죠)$/.test(query);
  const whyQuestion = /^(?:그럼|그래서)?왜(?:그래(?:요)?|요|그렇(?:죠|지)|그런(?:거야|거예요|데)|그렇게봤어)?$/.test(query);
  if (storeQuestion || nextQuestion || whyQuestion) {
    const storeScope = storeQuestion || (!focus && (context || nextQuestion));
    const product = storeScope ? overview.top3[0] : focus;
    const actionId = !storeScope && selected?.product_id === focus?.product_id ? selected?.action_id : null;
    const action = preferredAction(overview.top3.find(p=>p.product_id===product?.product_id),actionId);
    const next = action ? cut(firstCheck(action), 160) : null;
    const name = product && cut(product.name, 32);
    const lines = [];
    if (storeQuestion) {
      lines.push(storeOrderLine(overview));
      const gain = overview.store_summary?.biggest_gain;
      if (gain) lines.push(`늘어난 상품도 있어요. ${cut(gain.name, 32)} 주문은 ${quantity(gain.previous)} → ${quantity(gain.recent)}개로 늘었어요.`);
      if (product) lines.push(`먼저 ${name}부터 점검해 보세요. ${product.primary.reason}`);
    } else if (whyQuestion && product) {
      lines.push(`${name} 점검을 권한 근거예요. ${action?.reason || product.primary.reason}`);
    } else if (nextQuestion && name) {
      lines.push(`먼저 ${name}부터 확인해 보세요.`);
    }
    if (next) lines.push(`지금 할 일\n${next}`);
    if (!lines.length) lines.push(product ? '아직 추천할 작업 근거가 없어요.' : '어떤 상품이나 제안이 궁금한지 알려주세요. 가게 전체가 궁금하면 “우리 가게 어때?”라고 물어보세요.');
    if (product || storeScope) {
      lines.push((overview.store.id==='kakao-development'?'개발용 예시 자료 · 기준일 ':'자료 기준일 ') + overview.snapshot.end);
    }
    const response = qaResponse(lines.join('\n\n'));
    if (action) response.template.quickReplies.unshift(actionReply(product, action, overview.snapshot));
    return {response,productId:storeScope?null:focus?.product_id,remember:Boolean(storeScope||focus)};
  }
  const response = answerKakaoLookup(question, overview, focus?.product_id);
  return {response,productId:focus?.product_id,remember:Boolean(response && focus)};
}

function factsFor(overview, selected) {
  const facts = [];
  const selectedProduct=productById(overview,selected);
  const products=overview.top3.some(p=>p.product_id===selected)||!selectedProduct?overview.top3:[selectedProduct,...overview.top3];
  for (const [index, p] of products.entries()) {
    const add = (kind, label, summary = label) => facts.push({
      id: facts.length + 1, productId: p.product_id, group: index + 1, product: cut(p.name, 40),
      kind, label: cut(label, 220), summary: cut(summary, 220),
    });
    const q = p.metrics?.paid_quantity;
    const registered=qaProducts(overview).find(item=>item.product_id===p.product_id);
    const productFields=[`등록 상품명 ${p.name}`];
    productFields.push(priceDescription(registered??p));
    if (registered?.registered_stock!=null) productFields.push(`등록 재고 ${quantity(registered.registered_stock)}개`);
    add('product',productFields.join(' · '));
    if (q?.previous != null && q?.recent != null) add('metric', '최근 28일 주문 ' + quantity(q.recent) + '개 · 직전 28일 ' + quantity(q.previous) + '개');
    const ad = p.ad_period?.recent;
    if (ad?.cost != null) {
      const purchases = ad.purchase_conversions == null ? '광고 구매 미확인' : '광고 구매 ' + quantity(ad.purchase_conversions) + '건';
      add('metric', '최근 14일 광고비 ' + quantity(ad.cost) + '원 · ' + purchases);
    }
    if (p.primary) {
      const priority = '점검 ' + p.rank + '순위 · ' + p.primary.name;
      add('priority', priority + '\n' + p.primary.reason, priority);
    }
    for (const a of p.actions||[]) {
      const label = (a.task_kind === 'data_check' ? '자료 확인 · ' : '작업 검토 · ') + a.name;
      add('action', [label, a.steps?.[0]].filter(Boolean).join('\n'));
    }
  }
  const storeFact = {id:facts.length+1,group:0,productId:null,product:'가게 전체',kind:'metric',label:storeOrderLine(overview)};
  facts.push({...storeFact,summary:storeFact.label});
  const declines = orderDeclineBreakdown(overview, false);
  if (declines.length) {
    const label = '직전·최근 28일 비교\n' + declines.join('\n');
    facts.push({...storeFact,id:facts.length+1,label,summary:label});
  }
  return {snapshot_end: overview.snapshot.end, selected_product: selected, development: overview.store.id==='kakao-development', facts};
}

export function qaResponse(text, jobId) {
  return {version: '2.0', template: {outputs: [{simpleText: {text: cut(text, 980)}}],
    quickReplies: [...(jobId ? [{label: STATUS, action: 'message', messageText: STATUS, extra: {cm_cmd: 'qa_status', qa_id: jobId}}] : []),
      todayButton]}};
}

export function answerKakaoLookup(question, overview, selected) {
  const query = compact(question);
  if (/^(안녕(하세요|하십니까)?|하이|반가워요|헬로|고마워요|감사합니다|ㅎㅇ)$/i.test(query)) {
    return qaResponse('안녕하세요, 크모예요. 오늘의 제안에서 먼저 볼 상품을 고르거나, 상품명과 함께 주문 수량이나 광고비를 물어보세요.');
  }
  const named = namedProduct(query, overview);
  const phrase = named ? query.replace(compact(named.name), '').replace(/^의/, '') : query.replace(/^(?:그럼|그러면)?(?:그상품|이상품)(?:의|은|는)?/, '');
  const match = phrase.match(/^(?:(최근|직전|이전)?(\d+)일(간)?)?(?:의)?(광고비|광고비용|주문수량|주문량|광고구매전환|광고구매전환수|가격|판매가|재고|재고수량)(?:은|는|이|가)?(?:얼마(야|예요|인가요|인지)?|몇(개|건)(이?야|이에요|예요|인가요|인지)?|알려줘|알려주세요|보여줘|보여주세요)?$/);
  if (!match) return null;
  const [, period, days, , metric] = match;
  const product = named || productById(overview,selected);
  if (!product) {
    return qaResponse('어떤 상품의 수치가 궁금하세요? 오늘의 제안에서 상품을 먼저 고르거나, 상품명을 질문에 함께 적어주세요.');
  }
  if (/^(가격|판매가|재고)/.test(metric)) {
    if (days) return qaResponse('현재 등록 가격과 재고만 바로 확인할 수 있어요. 과거 값은 변경 이력을 확인해 주세요.');
    const registered=qaProducts(overview).find(p=>p.product_id===product.product_id);
    const stock=metric.startsWith('재고'), value=registered?.registered_stock;
    const line=stock?(value==null?'등록 재고 정보가 아직 수집되지 않았어요.':`등록 재고 ${quantity(value)}개`):priceDescription(registered??product);
    return qaResponse(`${product.name}\n${line}`+(stock?`\n자료 기준일 ${overview.snapshot.end}`:''));
  }
  const isOrder = metric.startsWith('주문');
  const window = isOrder ? 28 : 14;
  if (days && Number(days) !== window) {
    return qaResponse(`${isOrder ? '주문 수량' : '광고 지표'}는 ${window}일 단위로 확인할 수 있어요.`);
  }
  const key = period === '직전' || period === '이전' ? 'previous' : 'recent';
  const ad = product.ad_period?.[key];
  const isSpend = metric.startsWith('광고비');
  const value = isOrder ? product.metrics?.paid_quantity?.[key] : isSpend ? ad?.cost : ad?.purchase_conversions;
  const label = isOrder ? '주문 수량' : isSpend ? '광고비' : '광고 구매 전환';
  const unit = isOrder ? '개' : isSpend ? '원' : '건';
  const result = value == null ? '미확인' : quantity(value) + unit;
  const line = `${key === 'previous' ? '직전' : '최근'} ${window}일 ${label} ${result}`;
  return {version: '2.0', template: {
    outputs: [productCard(product, `${line}\n\n자료 기준일 ${overview.snapshot.end}`)],
    quickReplies: [todayButton],
  }};
}

function jobResponse(job) {
  if (!job) return qaResponse('아직 접수한 데이터 질문이 없어요. 상품이나 주문·광고 지표를 물어보세요.');
  if (job.status === 'done') return qaResponse(job.answer);
  if (job.status === 'failed' || Date.now() - Date.parse(job.created_at) >= PENDING_MS) {
    return qaResponse('이번 답변을 가져오지 못했어요. 같은 질문을 다시 보내면 새로 확인할게요.');
  }
  return qaResponse('데이터에서 질문의 근거를 찾고 있어요. 잠시 뒤 답변 확인을 눌러주세요.', job.id);
}

function modelRequest(question, input) {
  const products = new Map();
  const storeEvidence = {};
  for (const fact of input.facts) {
    if (fact.group === 0) {
      storeEvidence[fact.id] = fact.label;
      continue;
    }
    if (!products.has(fact.group)) products.set(fact.group, {number: fact.group, name: fact.product, evidence: {}});
    products.get(fact.group).evidence[fact.id] = fact.label;
  }
  const selected = input.facts.find(fact => fact.productId === input.selected_product);
  return JSON.stringify({
    input: JSON.stringify({
      question, snapshot_end: input.snapshot_end, selected_product: selected?.group || null, store_evidence:storeEvidence,products: [...products.values()],
    }),
    ids: input.facts.map(f => f.id),
  });
}

async function askGpt(body, input, env) {
  const response = env.CONTENT_API
    ? await env.CONTENT_API.fetch('https://cmo-internal/internal/kakao/evidence', {method:'POST',body,signal:AbortSignal.timeout(23000)})
    : await requestKakaoEvidence(body, env);
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('KAKAO_QA_HTTP_' + response.status);
  }
  const data = await response.json();
  if (data.status !== 'completed') throw Error('KAKAO_QA_INCOMPLETE');
  const output = (data.output || []).filter(item => item.type === 'message')
    .flatMap(item => item.content || []).find(item => item.type === 'output_text');
  const ids = JSON.parse(output?.text || '{}').evidence_ids;
  const facts = new Map(input.facts.map(fact => [fact.id, fact]));
  if (!Array.isArray(ids) || ids.length > 3 || ids.some(id => !facts.has(id))) throw Error('KAKAO_QA_BAD_EVIDENCE');
  const groups = new Map();
  for (const id of new Set(ids)) {
    const fact = facts.get(id);
    const productId = fact.productId;
    if (!groups.has(productId)) groups.set(productId, []);
    groups.get(productId).push(fact);
  }
  const sections = [...groups.values()].map(group => {
    const hasMetric = group.some(fact => fact.kind === 'metric');
    const lines = group.map(fact => '• ' + (hasMetric ? fact.summary : fact.label));
    return [group[0].product, ...lines].join('\n');
  });
  if (!sections.length) sections.push('지금 확인할 수 있는 자료에 질문의 근거가 없어요. 상품명이나 궁금한 지표를 더 구체적으로 알려주시면 찾아볼게요.');
  return [...sections, (input.development?'개발용 예시 자료 · 기준일 ':'자료 기준일 ') + input.snapshot_end].join('\n\n');
}

export async function handleKakaoQa({payload, actor, cmd, session, overview, env, ctx, remember, db=env.DEV_DB}) {
  if (cmd === 'qa_status') {
    const id = payload.action?.clientExtra?.qa_id;
    const job = typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)
      ? await db.prepare('SELECT * FROM kakao_qa_jobs WHERE actor_hash=? AND id=?').bind(actor, id).first()
      : await db.prepare('SELECT * FROM kakao_qa_jobs WHERE actor_hash=? ORDER BY created_at DESC LIMIT 1').bind(actor).first();
    return jobResponse(job);
  }
  const question = String(payload.userRequest?.utterance ?? '').trim();
  if (!question || [...question].length > MAX_QUESTION_CHARS) {
    return qaResponse('상품명과 궁금한 점을 1,200자 안으로 적어주세요.');
  }
  const direct = answerKakaoDirect(question, overview, session);
  if (direct.response) {
    if (direct.remember) await remember(direct.productId ?? null);
    return direct.response;
  }
  if (!(env.OPENAI_API_KEY || env.CONTENT_API) || !ctx?.waitUntil) return qaResponse('복합 질문 답변을 준비하고 있어요. 주문 수량과 광고비는 상품명과 함께 물어보면 바로 확인할 수 있어요.');
  const selected = direct.productId ?? null;
  const input = factsFor(overview, selected);
  const now = new Date(), day = koreaDay(now);
  const createdAt = now.toISOString(), cutoff = new Date(now.getTime() - PENDING_MS).toISOString();
  const cacheQuestion = question.replace(/\s+/g, ' ');
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([ANSWER_VERSION, actor, day, overview.snapshot.id, selected, cacheQuestion])));
  const id = [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('');
  const existing = await db.prepare('SELECT * FROM kakao_qa_jobs WHERE id=?').bind(id).first();
  if (existing?.status === 'done' || (existing?.status === 'pending' && existing.created_at > cutoff)) {
    if (selected) await remember(selected);
    return jobResponse(existing);
  }
  const body = modelRequest(question, input);
  if (new TextEncoder().encode(body).byteLength > MAX_REQUEST_BYTES) {
    return qaResponse('한 번에 확인할 내용이 많아요. 먼저 궁금한 상품이나 지표 하나를 알려주세요.');
  }
  // Reserve a slot in the same write that deduplicates the question.
  const inserted = await db.prepare(
    `INSERT INTO kakao_qa_jobs(id,actor_hash,day,created_at,status)
     SELECT ?,?,?,?,'pending'
     WHERE (SELECT count(*) FROM kakao_qa_jobs WHERE status='pending' AND created_at>?)<?
       AND NOT EXISTS (SELECT 1 FROM kakao_qa_jobs WHERE actor_hash=? AND status='pending' AND created_at>?)
     ON CONFLICT(id) DO UPDATE SET status='pending', created_at=excluded.created_at, answer=NULL
     WHERE kakao_qa_jobs.status='failed' OR (kakao_qa_jobs.status='pending' AND kakao_qa_jobs.created_at<=?)`
  ).bind(id, actor, day, createdAt, cutoff, MAX_CONCURRENT_REQUESTS, actor, cutoff, cutoff).run();
  if (!inserted.meta?.changes) {
    const current = await db.prepare('SELECT * FROM kakao_qa_jobs WHERE id=?').bind(id).first();
    if (current?.status === 'done' || (current?.status === 'pending' && current.created_at > cutoff)) return jobResponse(current);
    const active = await db.prepare("SELECT id FROM kakao_qa_jobs WHERE actor_hash=? AND status='pending' AND created_at>?")
      .bind(actor, cutoff).first();
    return active
      ? qaResponse('앞 질문을 확인 중이에요. 답변을 확인한 뒤 새 질문을 다시 보내주세요.', active.id)
      : qaResponse('다른 질문을 처리 중이에요. 잠시 후 이 질문을 다시 보내주세요.');
  }
  const work=(async () => {
    let status = 'done', answer = null;
    try {
      answer = await askGpt(body, input, env);
    } catch (error) {
      status = 'failed';
      console.error('KAKAO_QA_FAILED', /^KAKAO_QA_[A-Z0-9_]+$/.test(error.message) ? error.message : error.name);
    }
    await db.prepare("UPDATE kakao_qa_jobs SET status=?,answer=? WHERE id=? AND status='pending' AND created_at=?")
      .bind(status, answer, id, createdAt).run();
    return {id,status,answer,created_at:createdAt};
  })();
  ctx.waitUntil(work);
  if (selected) await remember(selected);
  const remaining=FAST_REPLY_MS-(Date.now()-now.getTime());
  const pending={id,status:'pending',created_at:createdAt};
  if (remaining<=0) return jobResponse(pending);
  let timer;
  try {
    return jobResponse(await Promise.race([work,new Promise(resolve=>{timer=setTimeout(()=>resolve(pending),remaining);})]));
  } finally {
    clearTimeout(timer);
  }
}
