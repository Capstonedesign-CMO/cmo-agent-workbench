import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { webcrypto } from "node:crypto";
import {
  makeContext,
  messages,
  mockReply,
  checkOutput,
  decimal,
  compareDecimal,
  compactReferenceCatalog,
  referenceCatalog,
  promptBudget,
  bindNumericReferences,
} from "../core.mjs";
import { finalized, parseHTML } from "../materials-core.mjs";
globalThis.crypto ||= webcrypto;
const data = JSON.parse(fs.readFileSync(".cloud-data/analysis.json", "utf8"));
test('verified numeric metadata is bound mechanically; false values and unknown references still fail',async()=>{
 const c=await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}}),body=JSON.parse(mockReply(c)),o=body.result.observations[0];
 o.context_refs=['/analysis/orders'];o.evidence_refs=[c.product.evidence_refs[0]];const original=JSON.stringify(body),bound=bindNumericReferences(original,c);
 assert.ok(bound.bindings.length);assert.equal(JSON.stringify(body),original);assert.equal(checkOutput(bound.raw,c,data.output_policy).validation.status,'passed');
 o.numeric_claims=[o.numeric_claims[0]];o.numeric_claims[0].value='999';const wrong=bindNumericReferences(JSON.stringify(body),c);assert.equal(wrong.bindings.length,0);assert.ok(checkOutput(wrong.raw,c,data.output_policy).validation.issues.some(i=>i.code==='VALUE_MISMATCH'));
 o.numeric_claims[0].metric_ref='/analysis/not_real';assert.equal(bindNumericReferences(JSON.stringify(body),c).bindings.length,0);
});
function expandReferences(catalog) {
  const refs=[];
  const walk=(tree,path)=>{for(const [key,value] of Object.entries(tree)) {
    const ref=path+'/'+key;refs.push(ref);if(value!==true)walk(value,ref);
  }};
  assert.equal(catalog.format,'json-pointer-tree-v1');walk(catalog.paths,'');
  return refs;
}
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

test('rounded claims remain blocked and explain the original value for rewriting', async () => {
  const ctx = await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}});
  const reply = JSON.parse(mockReply(ctx));
  const ref='/analysis/advertising/metrics/observed_purchase_cvr_percent';
  reply.result.observations[0].context_refs.push(ref);
  reply.result.observations[0].evidence_refs.push(...ctx.analysis.advertising.metrics.observed_purchase_cvr_percent.evidence_refs);
  reply.result.observations[0].numeric_claims.push({metric_ref:ref,field:'recent',value:'2.14',unit:'%'});
  const failure=checkOutput(JSON.stringify(reply),ctx,data.output_policy);
  const issue=failure.validation.issues.find(i=>i.code==='VALUE_MISMATCH');
  assert.ok(issue);
  assert.match(issue.message,/2\.14 %/);
  assert.match(issue.message,/2\.142857 %/);
  assert.match(issue.message,/반올림/);
  reply.result.observations[0].numeric_claims.at(-1).value='2.142857';
  assert.equal(checkOutput(JSON.stringify(reply),ctx,data.output_policy).validation.status,'passed');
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

test('sales-report reference failures provide actual paths without accepting missing metrics', async () => {
  const {referenceCatalog,messages}=await import('../core.mjs');
  const ctx=await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}});
  ctx.product.sale_status='OUTOFSTOCK';
  const metric={label:'결제 수량',unit:'개',previous:null,recent:null,difference:null,
    change_percent:null,status:'unavailable',reason:'자료 부족',evidence_refs:[]};
  ctx.analysis.sales_report={source:'판매분석',metrics:{paid_quantity:metric},weekly:[],interpretation:'지표 정의'};
  const refs=referenceCatalog(ctx);
  assert.ok(refs.includes('/analysis/sales_report/weekly'));
  assert.ok(refs.includes('/analysis/sales_report/metrics/paid_quantity'));
  assert.ok(!refs.includes('/sales_report/weekly'));
  assert.deepEqual(expandReferences(JSON.parse(messages(ctx,data)[0].content.split('적용 지침:\n')[1]).available_context_refs).sort(),refs.sort());
  const raw=JSON.parse(mockReply(ctx));
  const obs=raw.result.observations[0];
  obs.numeric_claims=[];obs.context_refs=['/sales_report/weekly'];
  const checked=checkOutput(JSON.stringify(raw),ctx,data.output_policy);
  assert.equal(checked.validation.status,'failed');
  const issue=checked.validation.issues.find(i=>i.code==='UNKNOWN_REFERENCE');
  assert.match(issue.message,/없는 연결값: \/sales_report\/weekly/);
  assert.match(issue.message,/실제 경로: \/analysis\/sales_report\/weekly/);
  obs.context_refs=['/analysis/sales_report/metrics/paid_quantity'];
  obs.numeric_claims=[{metric_ref:obs.context_refs[0],field:'recent',value:'0',unit:'개'}];
  assert.ok(checkOutput(JSON.stringify(raw),ctx,data.output_policy).validation.issues.some(i=>i.code==='VALUE_MISMATCH'));
  const hold={result:{type:'hold',reason_code:'INSUFFICIENT_DATA',message:'再확인 필요',
    context_refs:['/product/sale_status'],required_information:['실제 제작 가능 여부']}};
  assert.equal(checkOutput(JSON.stringify(hold),ctx,data.output_policy).validation.status,'passed');
});

test('missing weekly dates are not treated as zero sales and the snapshot remains unchanged',async()=>{
  const {messages}=await import('../core.mjs');
  const ctx=await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}});
  ctx.analysis.sales_report={source:'파일',metrics:{},weekly:[{week:'2026-07-18',units:0,views:1,observed_days:1,expected_days:7}]};
  const sent=JSON.parse(messages(ctx,data)[1].content.split('\n').slice(1).join('\n'));
  assert.equal(sent.analysis.sales_report.weekly[0].units,null);
  assert.equal(ctx.analysis.sales_report.weekly[0].units,0);
  const raw=JSON.parse(mockReply(ctx)),obs=raw.result.observations[0];
  Object.assign(obs,{statement:'최근 비교 기간 동안 결제 수량이 발생하지 않았습니다.',context_refs:['/analysis/sales_report/weekly'],numeric_claims:[]});
  const checked=checkOutput(JSON.stringify(raw),ctx,data.output_policy);
  assert.equal(checked.validation.status,'failed');
  assert.ok(checked.validation.issues.some(i=>i.message.includes('관측 날짜 누락')));
  Object.assign(obs,{statement:'관측 날짜가 누락되어 실적 비교에 제약이 있습니다.',context_refs:['/data_quality/warnings']});
  assert.equal(checkOutput(JSON.stringify(raw),ctx,data.output_policy).validation.status,'passed');
});


test('concrete copy edits require the actual source and retain a measurable execution plan', async () => {
  const ctx = await makeContext(data, '1001', {seller_conditions: {goal: '납기 유지', additional_weekly_capacity: 0}});
  const raw = JSON.parse(mockReply(ctx));
  const p = raw.result.proposals[0];
  p.action_code = 'UPDATE_PRODUCT_DESCRIPTION';
  p.execution_plan = {mode: 'change', target: '상품 상세 설명의 주문 제작 안내 문단',
    context_refs: ['/product/detail_text', '/seller_conditions/goal'], current_text_ref: '/product/detail_text',
    current_text: '주문 후 제작하는 상품입니다.', replacement_text: '이 상품은 주문 후 제작합니다.',
    checks_before_execution: ['현재도 주문 제작 방식인지 확인합니다.'],
    completion_check: '변경 문구가 저장한 상세 설명에 표시되는지 확인합니다.',
    record_fields: ['실제 변경 전후 문구', '실행 날짜'], follow_up_metric_refs: ['/analysis/orders/initial_quantity']};
  assert.equal(checkOutput(JSON.stringify(raw), ctx, data.output_policy).validation.status, 'passed');
  for (const [change, code] of [
    [{current_text: '당일 발송합니다.'}, 'VALUE_MISMATCH'],
    [{replacement_text: null}, 'MISSING_CONDITION'],
    [{replacement_text: '안내된 기간이 소요됩니다.'}, 'MISSING_CONDITION'],
    [{replacement_text: '제작 후 3일 이내 배송합니다.'}, 'UNSUPPORTED_FACT'],
    [{mode: 'check', replacement_text: null}, 'CONDITION_CONFLICT'],
    [{follow_up_metric_refs: ['/product/price']}, 'UNKNOWN_REFERENCE'],
  ]) {
    const changed = structuredClone(raw);Object.assign(changed.result.proposals[0].execution_plan, change);
    assert.ok(checkOutput(JSON.stringify(changed), ctx, data.output_policy).validation.issues.some(i => i.code === code));
  }
  delete p.execution_plan;
  assert.ok(checkOutput(JSON.stringify(raw), ctx, data.output_policy).validation.issues.some(i => i.code === 'MISSING_CONDITION'));
});

test('prompt trims preprocessing aliases and raw pointers while retaining fact values',async()=>{const c=await makeContext(data,'1001',{},true);c.analysis.marketing.metrics.revenue.variable_aliases={raw_revenue:'collector-field'};c.analysis.product_patterns={facts:[{fact_id:'peak_day_1',label:'최다 날짜',values:{date:'2026-08-27',quantity:'9'},source_refs:['/observations/order_daily/0']}],reason_candidates:[],confirmed_events:[]};const before=JSON.stringify(c),m=messages(c,data),sent=JSON.parse(m[1].content.split('\n').slice(1).join('\n'));assert.equal(JSON.stringify(c),before);assert.equal(sent.analysis.marketing.metrics.revenue.variable_aliases,undefined);assert.equal(sent.analysis.product_patterns.facts[0].source_refs,undefined);assert.equal(sent.analysis.product_patterns.facts[0].values.quantity,'9');assert.match(m[0].content,/unverified|미확인/);assert.ok(expandReferences(JSON.parse(m[0].content.split('\n적용 지침:\n')[1]).available_context_refs).includes('/analysis/product_patterns/facts'));});

test('compact metrics preserve values and distinct diagnostics without mutating the saved Context',async()=>{
 const c=await makeContext(data,'1001',{},true);
 const reason='조회 기준 누락',issues=[{period:'recent',code:'MISSING_SOURCE',source:'visitors',message:reason}];
 c.analysis.marketing.metrics.test={label:'방문 전환율',unit:'%',previous:null,recent:null,difference:null,change_percent:null,status:'unavailable',reason,issues,evidence_refs:['E1'],short:{label:'방문 전환율',unit:'%',previous:null,recent:null,status:'unavailable',reason,issues,evidence_refs:['E1']}};
 c.analysis.marketing.metrics.revenue.short.reason='단기 기간의 별도 누락';
 const before=JSON.stringify(c),msg=messages(c,data),sent=JSON.parse(msg[1].content.split('\n').slice(1).join('\n'));
 assert.equal(JSON.stringify(c),before);
 const m=sent.analysis.marketing.metrics.test;
 assert.equal(m.recent,null);assert.equal(m.unit,'%');assert.equal(m.status,'unavailable');assert.equal(m.reason,reason);
 assert.equal(m.issues[0].code,'MISSING_SOURCE');assert.equal(m.short.reason,undefined);assert.equal(m.short.issues,undefined);
 assert.equal(sent.analysis.marketing.metrics.revenue.short.reason,'단기 기간의 별도 누락');
 assert.match(msg[0].content,/상위 지표/);
});
test('prompt budget measures UTF-8 serialized messages, not character count',async()=>{
 const {promptBudget}=await import('../core.mjs');const msg=[{role:'system',content:'한글'},{role:'user',content:'자료'}];
 assert.equal(promptBudget(msg,{}).bytes,Buffer.byteLength(JSON.stringify(msg)));
 assert.equal(promptBudget([{role:'system',content:'가'.repeat(50000)},{role:'user',content:''}],{}).within_limit,false);
});

test('reference compression round-trips every path including escaped keys and association metrics',()=>{
 const doc={product:{'a/b~c':'원문',__proto__:null},analysis:{customer_purchase:{associations:{pairs:[{metrics:{pair_orders:{label:'함께 구매 주문',unit:'건',previous:null,recent:'3',status:'complete'}}},{seller_confirmation:{can_introduce:'yes'}}]}},marketing:{metrics:{}}},past_cases:[]};
 Object.defineProperty(doc.product,'__proto__',{value:'상품 필드',enumerable:true});
 const before=JSON.stringify(doc),refs=referenceCatalog(doc),compact=compactReferenceCatalog(doc);
 assert.deepEqual(expandReferences(compact).sort(),refs.sort());
 assert.ok(expandReferences(compact).includes('/product/a~1b~0c'));
 assert.ok(expandReferences(compact).includes('/analysis/customer_purchase/associations/pairs/0/metrics/pair_orders'));
 assert.ok(!expandReferences(compact).includes('/analysis/customer_purchase/associations/pairs/0/metrics/pair_orders/recent'));
 assert.equal(JSON.stringify(doc),before);
});

test('borderline prompt fits by compressing reference prefixes without dropping user data or policy',async()=>{
 const c=await makeContext(data,'1001',{seller_conditions:{goal:'소개 문구 개선',additional_weekly_capacity:1}});
 c.analysis.customer_purchase={associations:{pairs:Array.from({length:3},(_,i)=>({pair_key:'pair_'+i,companion_product:{name:'함께 소개할 상품',facts:{sale_status:'SALE',detail_text_excerpt:'확인한 상품 원문'}},metrics:Object.fromEntries(Array.from({length:12},(_,n)=>['metric_'+n,{label:'관측 지표',unit:'건',previous:null,recent:'3',status:'complete',evidence_refs:['E_PURCHASE_ASSOCIATIONS']}]))}))}};
 // Reproduce a request just beyond the same 120 kB preflight boundary.
 function legacy(msg){const copy=structuredClone(msg),p=JSON.parse(copy[0].content.split('\n적용 지침:\n')[1]),sent=JSON.parse(copy[1].content.split('\n').slice(1).join('\n'));p.available_context_refs=referenceCatalog({...sent,product:{...sent.product,detail_image_urls:c.product.detail_image_urls,representative_image_url:c.product.representative_image_url}});copy[0].content=copy[0].content.split('\n적용 지침:\n')[0]+'\n적용 지침:\n'+JSON.stringify(p);return copy;}
 let msg=messages(c,data);c.product.detail_text+='x'.repeat(Math.max(0,123637-promptBudget(legacy(msg),c).bytes));
 const saved=JSON.stringify(c);msg=messages(c,data);const old=legacy(msg),newPolicy=JSON.parse(msg[0].content.split('\n적용 지침:\n')[1]),oldPolicy=JSON.parse(old[0].content.split('\n적용 지침:\n')[1]);
 assert.equal(promptBudget(old,c).bytes,123637);assert.equal(promptBudget(old,c).within_limit,false);
 assert.equal(promptBudget(msg,c).within_limit,true);assert.ok(promptBudget(msg,c).reference_catalog_bytes>0);
 assert.equal(msg[1].content,old[1].content);assert.equal(JSON.stringify(c),saved);
 assert.equal(JSON.parse(msg[1].content.split('\n').slice(1).join('\n')).product.detail_text,c.product.detail_text);
 assert.deepEqual(expandReferences(newPolicy.available_context_refs).sort(),oldPolicy.available_context_refs.sort());
 delete newPolicy.available_context_refs;delete oldPolicy.available_context_refs;assert.deepEqual(newPolicy,oldPolicy);
});

test('numbered source can identify an insertion target, but unverified numbers and missing seller confirmations stay blocked',async()=>{
 const c=await makeContext(data,'1001',{seller_conditions:{goal:'소개 문구 개선',additional_weekly_capacity:1}});
 const source='4. 리뷰작성시(한달 사용 후기 포함) 포인트 1,000원 드립니다.\n5. 베스트 리뷰 이벤트에도 참여 가능합니다.';
 c.product.detail_text=source;c.seller_conditions.fulfillment_capacity='enough';c.seller_conditions.available_actions=['detail'];
 const ref='/analysis/customer_purchase/associations/pairs/0';
 c.analysis.customer_purchase={associations:{pairs:[{companion_product:{name:'평화십자가'},decision_support:{workflow_version:'association-intro-2',status:'intro_pilot_ready'},metrics:{anchor_orders:{unit:'건',recent:'3',status:'complete'},pair_orders:{unit:'건',recent:'1',status:'complete'}}}]}};
 c.evidence.push({...c.evidence[0],evidence_id:'E_PURCHASE_ASSOCIATIONS'});
 const result=JSON.parse(mockReply(c)),p=result.result.proposals[0];
 p.action_code='UPDATE_PRODUCT_DESCRIPTION';p.context_refs=['/seller_conditions/goal',ref];p.evidence_refs=['E_PURCHASE_ASSOCIATIONS'];p.steps=['소개 문구를 덧붙입니다.'];
 p.execution_plan={mode:'change',target:"상세 설명 → '4. 리뷰작성시(한달 사용 후기 포함) 포인트 1,000원 드립니다.' 문단 바로 아래",context_refs:[ref,'/product/detail_text'],current_text_ref:'/product/detail_text',current_text:source,replacement_text:source+'\n\n평화십자가도 함께 살펴보세요.',checks_before_execution:['기존 문단을 보존합니다.'],completion_check:'원문 아래의 소개 문구를 확인합니다.',record_fields:['수정 위치','실행 날짜'],follow_up_metric_refs:[ref+'/metrics/anchor_orders',ref+'/metrics/pair_orders']};
 result.result.limitations=['사례가 적은 소규모 소개 시험이며 효과는 확인되지 않았습니다.'];
 const check=()=>checkOutput(JSON.stringify(result),c,data.output_policy).validation;
 assert.equal(check().status,'passed',JSON.stringify(check()));
 const target=p.execution_plan.target;
 p.execution_plan.target=target.replace('1,000','2,000');assert.ok(check().issues.some(i=>i.code==='UNBOUND_NUMBER'));
 p.execution_plan.target=target+' 전환 2배';assert.ok(check().issues.some(i=>i.code==='UNBOUND_NUMBER'));
 p.execution_plan.target=target;p.execution_plan.current_text=source.replace('1,000','2,000');
 assert.ok(check().issues.some(i=>i.code==='VALUE_MISMATCH'));assert.ok(check().issues.some(i=>i.code==='UNBOUND_NUMBER'));
 p.execution_plan.current_text=source;p.reason="'1,000원 드립니다.' 안내를 추가합니다.";assert.ok(check().issues.some(i=>i.code==='UNBOUND_NUMBER'));p.reason='기존 문구를 보존하며 소개 문구를 덧붙입니다.';
 c.analysis.customer_purchase.associations.pairs[0].decision_support.status='explore_only';assert.ok(check().issues.some(i=>i.code==='CONDITION_CONFLICT'));
});
