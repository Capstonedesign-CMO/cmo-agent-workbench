import {openAIRuntime} from './openai-runtime.mjs';
import {CMO_REVIEW_GUIDANCE,CMO_REVIEW_SYSTEM,isCmo} from './cmo-strategy.mjs';
import {generationStream} from './generation-stream.mjs';
import {revalidateStoredIdentity} from './product-identity.mjs';
import {storeDashboard} from './store-dashboard.mjs';
import {analyzeVisual,savedVisual} from './product-visual.mjs';
import {serviceRoute,SERVICE_NAMES,SERVICE_GROUPS,serviceProfile} from './service-data.mjs';
import {publicRedirect,trackingRoute,addTrackingContext} from './tracking.mjs';
import {contentRoute} from './content.mjs';
import {kakaoContentPolicy} from './content-kakao-policy.mjs';
import {kakaoContentRecord} from './kakao-content-record.mjs';
import {pilotAdminRoute} from './pilot-admin.mjs';
import {requestKakaoEvidence} from './kakao-evidence.mjs';
import {runExperiment,developmentRequests} from './harness-lab.mjs';
import {rewriteMessages} from './rewrite-budget.mjs';
import {QUALITY_SYSTEM_INSTRUCTIONS} from './quality-review.mjs';
import {labDashboard,saveLabReview,labDays} from './lab.mjs';
import {customerSummary,addCustomerContext} from './customers.mjs';
import {currentHarness,harnessRoute,applyHarness,candidateHarness} from './harness-settings.mjs';
import {qualityReview} from './quality-review.mjs';
import {batchTick,batchStatus,batchRoute,enqueuePatterns} from './pattern-batch.mjs';
import {productBrief,addPatternContext,sellerState} from './product-calendar.mjs';
import {weeklyPlan,taskContext} from './weekly-plan.mjs';
import {patternRoute} from './product-patterns.mjs';
import {syncRoute,currentCapture,captureProduct,capturedData,captureCatalog} from './collector-sync.mjs';
import {readArchivedRecord} from './collector-archive.mjs';
import {currentPlanning, savePlanning, planningContext, OBJECTIVES, ROLES} from './store-planning.mjs';
import { marketingWeight } from './marketing.mjs';
import * as validate from "./generated/validators.mjs";
import {
  clone,
  hash,
  now,
  fault,
  makeContext,
  messages,
  promptBudget,
  checkOutput,
} from "./core.mjs";
import { Store, encoded, sameContext } from "./storage.mjs";
import { decisionEnv,openAISchema, modelConfig, modelReply, ModelError } from "./model.mjs";
import {decisionSchema} from './decision-schema.mjs';
import {bindNumericReferences} from './core.mjs';
import { cleanText, parseHTML, finalized } from "./materials-core.mjs";
import { Feedback } from './lifecycle.mjs';
import { currentPolicy, candidatePolicy, savePolicy, settings, FIELDS, WEIGHTS, applyPolicy, applyData, rank, catalogWithPolicy } from './domain-settings.mjs';
const assetCaches = new WeakMap();
async function asset(env, name) {
  let cache=assetCaches.get(env.ASSETS);
  if(!cache){cache=new Map();assetCaches.set(env.ASSETS,cache);}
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
  const groups = { source:[], input: [], generation:[], execution:[], performance:[], evaluation:[], output: [], materials: [] },
    relationships = [];
  const tables = await store.rows(
    "SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name != 'd1_migrations' ORDER BY name",
  );
  // Read metadata for all tables in five DB calls, rather than four per table.
  const where="m.type='table' AND m.name NOT GLOB 'sqlite_*' AND m.name NOT GLOB '_cf_*' AND m.name != 'd1_migrations'";
  const [allColumns,allFks,allIndexes,allCounts]=await Promise.all([
    store.rows(`SELECT m.name AS table_name,p.* FROM sqlite_master m,pragma_table_info(m.name) p WHERE ${where} ORDER BY m.name,p.cid`),
    store.rows(`SELECT m.name AS table_name,p.* FROM sqlite_master m,pragma_foreign_key_list(m.name) p WHERE ${where} ORDER BY m.name,p.id,p.seq`),
    store.rows(`SELECT m.name AS table_name,p.* FROM sqlite_master m,pragma_index_list(m.name) p WHERE ${where} ORDER BY m.name,p.seq`),
    tables.length?store.rows('SELECT '+tables.map(t=>{const id=t.name.replaceAll('"','""');return `(SELECT COUNT(*) FROM "${id}") AS "${id}"`;}).join(', ')):Promise.resolve([])
  ]);
  const byTable=rows=>{const result=new Map();for(const row of rows){const group=result.get(row.table_name)||[];group.push(row);result.set(row.table_name,group);}return result;};
  const columnMap=byTable(allColumns),fkMap=byTable(allFks),indexMap=byTable(allIndexes),countMap=new Map(Object.entries(allCounts[0]||{}));
  for (const row of tables) {
    const name = row.name,
      group = Object.entries(SERVICE_GROUPS).find(([,names])=>names.includes(name))?.[0] || (
        ["contexts","domain_policy_state","domain_policy_versions","collector_snapshots","collector_products","collector_active","customer_purchases","collector_customer_batches","store_planning","store_planning_versions","product_pattern_runs","product_pattern_jobs","product_seller_state","harness_policy_state","harness_policy_versions","harness_check_runs"].includes(name)
          ? "input"
          : ["material_jobs", "product_fact_artifacts"].includes(name)
            ? "materials"
            : "output");
    const columns=columnMap.get(name)||[],fks=fkMap.get(name)||[],indexes=indexMap.get(name)||[];
    const table = {
      table_id: group + "." + name,
      database_id: group,
      name,
      ddl: row.sql,
      row_count: countMap.get(name) ?? 0,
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
      ...(data.table_info[name] || ({product_visual_runs:{label:"상품 사진 분석",purpose:"사진 관찰·소개 대상 가설·채널별 구성과 이미지 근거",write_when:"새벽 분석·상품 상세 미분석 시",write_mode:"D1 저장·자료별 캐시",json_fields:["body"],json_source:"docs/cmo-review.md"},product_pattern_jobs:{label:"상품 사전 분석 배치",purpose:"상품별 호출 대기·재시도·완료 관리",write_when:"수집 게시·분당 배치 처리",write_mode:"D1 영구 저장",json_fields:[],json_source:"docs/product-patterns.md"},product_seller_state:{label:"상품별 판매자 답변·일정",purpose:"운영 조건·가설 확인·행사 날짜와 준비 기간",write_when:"상품 상세 답변·일정 저장",write_mode:"D1 영구 저장",json_fields:["body"],json_source:"docs/product-patterns.md"}}[name] || (name === "product_pattern_runs" ? {label:"상품 판매 패턴 사전 분석",purpose:"스냅샷별 관측 패턴·미확인 가설·검증 기록",write_when:"상품 패턴 분석 실행",write_mode:"D1 영구 저장",json_fields:["body"],json_source:"docs/product-patterns.md"} : {
        label: name,
        purpose: "상품 정보 전처리 기록",
        write_when: "OCR 결과 수신·수동 검토",
        write_mode: "D1 영구 저장",
        json_fields: [],
        json_source: "상품 정보 규격",
      }))),
    };
    groups[group].push(table);
  }
  const actualTables = Object.values(groups).flat();
  const ids = new Map(actualTables.map(t => [t.name, t.table_id]));
  for (const table of actualTables) for (const f of table.foreign_keys) {
    relationships.push({
      parent_table: ids.get(f.target_table) || f.target_table,
      parent_column: f.target_column,
      child_table: table.table_id,
      child_column: f.column,
      constraint_id: f.id, sequence: f.sequence,
      kind: "foreign_key", cardinality: "1 : N", note: "D1 외래키",
    });
  }
  relationships.push({
    parent_table: "input.contexts",
    parent_column: "id",
    child_table: "generation.generations",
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
export async function generate(body, store, data, env, notify=async()=>{}, options={}) {
  const usages = [],context = await resolve(body, store, true);
  env=decisionEnv(env,context,data.output_policy);
  const config = modelConfig(env, data),
    policy = data.output_policy,
    started = Date.now(),
    gid = "gen_" + crypto.randomUUID().replaceAll("-", "");
  let msg = messages(context, data);
  const baseMessages = clone(msg);
  const budget=promptBudget(msg,context);
  if (!budget.within_limit)
    fault(422, `모델에 보낼 자료가 크기 제한을 넘었습니다 (${budget.bytes.toLocaleString('en-US')} / ${budget.limit_bytes.toLocaleString('en-US')}바이트). 개발 워크벤치의 프롬프트에서 입력 크기를 확인해 주세요. 답변을 줄이거나 다시 누르는 것으로 해결되지 않습니다.`);
  const fingerprint=options.reuse?await hash({context_id:context.context_id,provider:config.provider,model:config.model,reasoning:env.CMO_OPENAI_REASONING_EFFORT,review_provider:env.CMO_REVIEW_PROVIDER,review_model:env.CMO_REVIEW_MODEL,policy:data.output_digest,prompt:data.prompt_version,prompt_digest:await hash(baseMessages,24),pipeline:'decision-stream-2'},32):null;
  if(fingerprint){
    const rows=await store.rows("SELECT body FROM generations WHERE json_extract(body,'$.request_fingerprint')=? ORDER BY rowid DESC LIMIT 5",fingerprint);
    const prior=rows.map(r=>JSON.parse(r.body));
    const pending=prior.find(r=>r.status==='pending');
    if(pending){
      if(Date.now()-Date.parse(pending.updated_at)<180000){await notify({type:'started',record:pending});return {...pending,reused:true};}
      pending.status='provider_failed';pending.error_code='GENERATION_INTERRUPTED';pending.updated_at=now();
      await store.run('UPDATE generations SET body=? WHERE id=?',encoded(pending),pending.generation_id);
    }
    const completed=prior.find(r=>r.status==='completed'&&r.result?.type==='proposals');
    if(completed&&!options.fresh)return {...completed,reused:true};
  }
  const usage = {
    input_tokens: null,
    output_tokens: null,
    cached_input_tokens: null,
  };
  const record = {
    schema_version: "1.1.0",
    request_fingerprint:fingerprint,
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
  if(!fingerprint)delete record.request_fingerprint;
  const claim=await store.run(
    fingerprint?"INSERT OR IGNORE INTO generations(id,context_id,body) VALUES (?,?,?)":"INSERT INTO generations(id,context_id,body) VALUES (?,?,?)",
    gid,
    context.context_id,
    encoded(record),
  );
  if(fingerprint&&!(claim.meta.changes>0)){
    const rows=await store.rows("SELECT body FROM generations WHERE json_extract(body,'$.request_fingerprint')=? AND json_extract(body,'$.status')='pending' LIMIT 1",fingerprint);
    if(!rows.length)fault(409,'검토 기록이 갱신됐습니다. 다시 확인해 주세요.');
    const prior=JSON.parse(rows[0].body);await notify({type:'started',record:prior});return {...prior,reused:true};
  }
  try {
  await notify({type:'started',record,claim_changes:claim?.meta?.changes});
  const progress=async(stage,attempt)=>{if(!options.reuse)return;record.progress={stage,attempt,updated_at:now()};record.updated_at=now();await store.run('UPDATE generations SET body=? WHERE id=?',encoded(record),gid);await notify({type:'progress',record:clone(record)});};
  for (let number = 1; number <= policy.max_rewrites + 1; number++) {
    await progress(number===1?'generating':'rewriting',number);
    const attempt = {
      status: "pending",
      model: config.model,
      messages: clone(msg),
      prompt_budget: promptBudget(msg,context),
      raw_output: null,
      usage: null,
      validation: null,
      latency_ms: null,
      provider_response_id: null,
      error_code: null,
      transport_retries: [],
      prompt_version: data.prompt_version,
      generation_reasoning_effort:env.CMO_OPENAI_REASONING_EFFORT||null,
      output_policy: policy,
      output_policy_digest: data.output_digest,
      output_schema: config.provider === "openai" ? openAISchema(decisionSchema(data.schema,context,data.output_policy)) : config.provider === "gemini" ? decisionSchema(data.gemini_schema,context,data.output_policy) : data.schema,
      validation_schema: data.schema,
    };
    const sql =
      "INSERT INTO generation_attempts VALUES (?,?,?) ON CONFLICT(generation_id,attempt) DO UPDATE SET body=excluded.body";
    await store.run(sql, gid, number, encoded(attempt));
    const t = Date.now();
    let reply;
    try {
      if(!attempt.prompt_budget.within_limit)throw new ModelError('MODEL_INPUT_TOO_LARGE');
      reply = await modelReply(env, data, msg, context, async retry => {
        attempt.transport_retries.push({...retry, recorded_at: now()});
        await store.run(sql, gid, number, encoded(attempt));
      });
    } catch (error) {
      const failure = error instanceof ModelError ? error : new ModelError('MODEL_ADAPTER_ERROR');
      Object.assign(attempt, {status: 'provider_failed', error_code: failure.code,
        model: failure.model || config.model,
        latency_ms: Date.now() - t, usage: failure.usage,
        raw_output: failure.raw_output, provider_response_id: failure.response_id});
      if (failure.provider_error) attempt.provider_error = failure.provider_error;
      usages.push(failure.usage);
      await store.run(sql, gid, number, encoded(attempt));
      record.attempt_count = number;
      record.status = 'provider_failed';
      record.error_code = failure.code;
      record.model = attempt.model;
      if (failure.provider_error) record.provider_error = failure.provider_error;
      break;
    }
    attempt.generation_latency_ms=Date.now()-t;
    const codeStarted=Date.now(),raw = reply.text,bound=bindNumericReferences(raw,context),checked = checkOutput(bound.raw, context, policy);
    if(bound.bindings.length){attempt.reference_bindings=bound.bindings;attempt.normalized_output=bound.raw;}
    attempt.code_validation_latency_ms=Date.now()-codeStarted;
    attempt.code_validation = clone(checked.validation);
    if(checked.validation.status==='passed'){
      await progress('reviewing',number);
      const review=await qualityReview(env,data,context,checked.body.result);
      attempt.quality_review=review;
      if(review.usage)usages.push(review.usage);
      if(review.issues.length){checked.validation.status='failed';checked.validation.issues.push(...review.issues);}
    }else attempt.quality_review={status:'not_evaluated',reason:'코드 검사 실패. 수정 후 품질 검토',issues:[]};
    usages.push(reply.usage);
    Object.assign(attempt, {
      status: checked.validation.status,
      model: reply.model || config.model,
      raw_output: raw,
      usage: reply.usage,
      provider_response_id: reply.response_id,
      validation: checked.validation,
      latency_ms: Date.now() - t,
    });
    await store.run(sql, gid, number, encoded(attempt));
    record.attempt_count = number;
    record.model = attempt.model;
    record.validation = checked.validation;
    if (checked.validation.status === "passed") {
      record.status = "completed";
      record.result = checked.body.result;
      break;
    }
    msg = rewriteMessages(baseMessages, raw, checked.validation, context);
  }
  } catch {
    // An unexpected validation/storage error must not leave a permanent pending run.
    record.status='provider_failed';record.error_code='GENERATION_INTERRUPTED';
  }
  if(record.status==='pending')record.status='validation_failed';
  if(options.reuse)record.progress=null;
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
  async scheduled(controller,env){const db=new Store(env.DB);await db.run('DELETE FROM tracking_dedup WHERE expires_at<?',now());return batchTick(db,env,{});},
  async fetch(request, env) {
    try {
      const url = new URL(request.url),
        path = url.pathname.split("/").filter(Boolean).map(decodeURIComponent),
        query = url.searchParams,
        db = new Store(env.DB),
        method = request.method;
      if(url.pathname==='/internal/kakao/evidence'&&url.hostname==='cmo-internal'&&method==='POST')
        return await requestKakaoEvidence(await request.text(),env);
      if(url.pathname==='/internal/kakao/content-record'&&url.hostname==='cmo-internal'&&method==='POST')
        return json(await kakaoContentRecord(db,env,await request.json(),await asset(env,'content-policy.json')));
      if(url.pathname.startsWith('/mvp/admin'))return pilotAdminRoute(request,env);
      if(path[0]==='r'&&path.length===2)return publicRedirect(db,env,request,path[1]);
      if(path[0]==='tracking')return json(await trackingRoute(db,path,method,method==='POST'?await request.json():null));
      const body = method === "POST" ? await request.json() : null;
      // Schema inspection does not require product analysis, policies or model preparation.
      if(method==='GET'&&path[0]==='output'&&path[1]==='service-schema')return json(await asset(env,'service-erd.json'));
      if(method==='GET'&&path[0]==='output'&&path[1]==='database-schema')return json(await schema(db,{table_info:await asset(env,'table-info.json')}));
      const original = await asset(env, "analysis.json"); original.marketing_sources=await asset(env,"marketing-sources.json");
      const config = modelConfig(env, original);
      const active = await currentPolicy(db, original.domain), harness=await currentHarness(db,original), data = applyHarness({...original,domain:active.policy},harness);
      let preparedContexts;
      // Settings, health and stored records do not need marketing calculations.
      Object.defineProperty(data,'contexts',{enumerable:true,get:()=>preparedContexts??=(applyData(original,active).contexts)});
      if(path[0]==='service')return json(await serviceRoute(db,path,method,body,query));
      if(path[0]==='harness'){
        if(path[1]==='requests')return json(await developmentRequests(db,path,method,body));
        if(path[1]==='experiment'&&method==='POST'){
          const c=await resolve(body.context?{context:body.context}:{context_id:body.context_id},db);
          return json(await runExperiment(db,original,active,harness,c,body,env,generate));
        }
        if(path[1]==='source'&&method==='GET'){
          const c=await db.body('contexts',query.get('context_id'));if(!c)fault(404,'저장된 Context를 선택하세요');
          const rows=await db.rows("SELECT body FROM collector_products WHERE product_id=? AND json_extract(body,'$.context.snapshot_id')=? ORDER BY rowid DESC LIMIT 1",c.product.product_id,c.snapshot_id);
          let record=rows.length?JSON.parse(rows[0].body):null;
          if(!record&&env.COLLECTOR_ARCHIVE){
            const versions=await db.rows("SELECT id FROM collector_snapshots WHERE json_extract(body,'$.snapshot_id')=? ORDER BY rowid DESC LIMIT 8",c.snapshot_id);
            for(const {id} of versions){
              const body=await readArchivedRecord(env.COLLECTOR_ARCHIVE,id,'product',c.product.product_id);
              if(body){record=JSON.parse(body);break;}
            }
          }
          const fixture=original.contexts[c.product.product_id];
          const source=record?.marketing_source||(fixture?.snapshot_id===c.snapshot_id?original.marketing_sources?.[c.product.product_id]:null);
          if(!source)fault(404,'이 Context와 같은 스냅샷의 원자료가 없습니다. 입력 담당자가 제공한 고정 원자료를 넣어 주세요. 최신 자료로 대체하지 않습니다.');
          return json({source,snapshot_id:c.snapshot_id,context_id:c.context_id});
        }
        if(path[1]==='prompts'&&method==='GET')return json({quality_system_instructions:(isCmo(harness.settings.output_policy)?CMO_REVIEW_SYSTEM:QUALITY_SYSTEM_INSTRUCTIONS),interpretation_mode:harness.settings.output_policy.interpretation_mode||"bounded"});
        if(path[1]==='test'&&method==='POST'){
          if(!body||Object.keys(body).some(k=>!['context','context_id','raw_output','settings','expected_revision','run_quality_review'].includes(k))||(body.run_quality_review!=null&&typeof body.run_quality_review!=='boolean'))fault(422,'검사 요청 항목을 확인하세요');
          const c=await resolve({...(body.context?{context:body.context}:{context_id:body.context_id}),raw_output:body.raw_output},db);
          const candidate=body.settings?await candidateHarness(harness,{settings:body.settings,expected_revision:body.expected_revision},original):harness;
          const candidateData=applyHarness({...original,domain:active.policy},candidate),checked=checkOutput(body.raw_output,c,candidateData.output_policy);
          const record={id:'hcheck_'+crypto.randomUUID().replaceAll('-',''),context_id:c.context_id,context:clone(c),harness_revision:candidate.revision,created_at:now(),settings:candidate.settings,policy_digest:candidate.digest,raw_output:body.raw_output,code_validation:clone(checked.validation),quality_review:null,validation:checked.validation,mode:'manual_test'};
          await db.run('INSERT INTO harness_check_runs VALUES (?,?)',record.id,encoded(record));
          if(body.run_quality_review&&checked.validation.status==='passed'){record.quality_review=await qualityReview(env,candidateData,c,checked.body.result);if(record.quality_review.issues.length){record.validation.status='failed';record.validation.issues.push(...record.quality_review.issues);}}
          await db.run('UPDATE harness_check_runs SET body=? WHERE id=?',encoded(record),record.id);return json(record);
        }
        if(path[1]==='tests'&&method==='GET')return json({items:(await db.rows("SELECT body FROM harness_check_runs WHERE json_extract(body,'$.mode')!='development_request' ORDER BY rowid DESC LIMIT 20")).map(r=>JSON.parse(r.body))});
        return json(await harnessRoute(db,{...original,domain:active.policy},path,method,body));
      }
      if(path[0]==='domain'){
        const describe=(row)=>({...row,settings:settings(row.policy),fields:FIELDS,weights:WEIGHTS});
        if(path[1]==='settings' && method==='GET')return json(describe(active));
        if(path[1]==='history' && method==='GET')return json({items:(await db.rows('SELECT body FROM domain_policy_versions ORDER BY revision DESC LIMIT 50')).map(r=>describe(JSON.parse(r.body)))});
        if(path[1]==='settings' && method==='POST')return json(describe(await savePolicy(db,active,body)));
        if(path[1]==='preview' && method==='POST'){
          const candidate=await candidatePolicy(active,body), changed=applyData(original,candidate), mvp=await asset(env,'mvp-contexts.json');
          const example=async d=>{const id=Object.keys(d.contexts)[0],c=id?await makeContext(d,id,body.sample_request||{}):null;return c?{product_id:id,policy_version:c.policy_version,policy_digest:c.policy_digest,signals:c.analysis.signals,missing_information:c.missing_information,input_harness:c.input_harness,marketing:c.analysis.marketing}:null;};
          return json({base_revision:active.revision,candidate:describe(candidate),datasets:[
            {label:'목 상품',before:rank(data.contexts,active.policy),after:rank(changed.contexts,candidate.policy)},
            {label:'아임우드 파일',before:rank(applyData({...original,contexts:mvp,marketing_sources:{}},active).contexts,active.policy),after:rank(applyData({...original,contexts:mvp,marketing_sources:{}},candidate).contexts,candidate.policy)}
          ],input_before:await example(data),input_after:await example(changed)});
        }
        fault(404,'도메인 설정 경로를 찾을 수 없습니다');
      }
      const captured=await currentCapture(db);
      if(path[0]==='store'){
        if(path[1]==='customers'&&path.length===2&&method==='GET')return json(await customerSummary(db,captured,query.get('product_id')||null,true));
        if(path[1]==='product-patterns'){if(path[2]==='batch')return json(await batchRoute(db,env,data,captured,path,method));const r=await patternRoute(db,env,data,captured,path,method,body);if(path.length===2)r.batch=await batchStatus(db,env,data,captured);return json(r);}
        if(path[1]==='mappings'&&method==='GET'){const p=await currentPlanning(db);return json({revision:p.revision,ad_product_links:p.settings.ad_product_links});}
        if(path[1]==='planning'){
          if(method==='POST'){if(!captured)fault(409,'실제 수집 목록을 먼저 연결하세요');await savePlanning(db,body,captured.product_ids);}
          if(method==='GET'||method==='POST')return json({...(await currentPlanning(db)),objectives:OBJECTIVES,roles:ROLES,catalog:captured?await captureCatalog(db,captured,original,active):null});
        }
        fault(404,'가게 판단 설정 경로를 찾을 수 없습니다');
      }
      const liveData=async record=>addTrackingContext(db,await addCustomerContext(db,captured,record,await addPatternContext(db,env,data,captured,record,planningContext(capturedData(original,record,active),await captureCatalog(db,captured,original,active),record.context.product.product_id))),record.context.product.product_id);
      if(path[0]==='content'){
        const isKakaoContent=method==='POST'&&['/content/pilot/preview','/content/pilot/generations'].includes(url.pathname);
        const contentEnv=isKakaoContent?openAIRuntime(env):env;
        const resolveContent=async pid=>{
          if(!pid)fault(422,'홍보할 상품을 선택하세요');
          const source=captured?capturedData(original,await captureProduct(db,captured,pid),active):data;
          if(!source.contexts[pid])fault(404,'홍보할 상품 자료가 없습니다');
          return db.context(await makeContext(source,pid,{seller_conditions:{}},!!captured));
        };
        return json(await contentRoute(db,{...data,content_schema:await asset(env,'content-schema.json')},contentEnv,path,method,body,resolveContent,await serviceProfile(db),await asset(env,'content-policy.json'),isKakaoContent?{policyTransform:kakaoContentPolicy}:{}));
      }
      if(path[0]==='collector' && (path[1]==='snapshots'||path[1]==='status')){const r=await syncRoute(db,path,method,body);if(r.status==='published')await enqueuePatterns(db,env,data,await currentCapture(db));return json(r);}
      const feedback = new Feedback(db);
      if(path[0]==='collector' && path[1]==='products'){
        if(!captured)fault(409,'실제 API 수집 자료가 아직 게시되지 않았습니다');
        if(path.length===2 && method==='GET')return json(await captureCatalog(db,captured,original,active));
        const pid=path[2],record=await captureProduct(db,captured,pid);
        if(path[3]==='context' && method==='POST'){
          checked('contextRequest',body);
          body.past_cases=body.include_past_cases?(await feedback.list('cases',pid,'imwood')).map(r=>r.case):[];
          return json(await db.context(await makeContext({...await liveData(record),as_of:new Date(Date.now()+86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'})},pid,body,true)));
        }
        fault(404,'실제 상품 자료 경로를 찾을 수 없습니다');
      }

      if (['decisions','executions','performance-reviews'].includes(path[0]) || (path[0]==='products' && path[2]==='cases'))
        return json(await feedback.route(path,method,body,query));
      if(path[0]==='mvp'){
        if(path[1]==='weekly-tasks'&&method==='GET'&&path.length===2)return json(await weeklyPlan(db,captured,original,active));
        if(path[1]==='weekly-tasks'&&path[3]==='context'&&method==='POST'&&path.length===4){
          checked('contextRequest',body);
          const plan=await weeklyPlan(db,captured,original,active),task=plan.tasks.find(t=>t.task_id===path[2]);
          if(!task)fault(409,'이번 주 작업이 갱신됐어요. 홈에서 다시 골라 주세요');
          const pid=task.product_id,record=await captureProduct(db,captured,pid);
          body.seller_conditions={...(await sellerState(db,pid)).seller_conditions,...body.seller_conditions};
          body.past_cases=(await feedback.list('cases',pid,'imwood')).map(r=>r.case);
          return json(await db.context(await makeContext({...taskContext(await liveData(record),plan,task.task_id),as_of:new Date(Date.now()+86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'})},pid,body,true)));
        }
        if(path[1]==='lab'){
          const planning=await currentPlanning(db),minimum=planning.settings.selection.minimum_previous_quantity;
          if(path.length===2&&method==='GET')return json(await labDashboard(db,captured,labDays(query.get('days')??7),undefined,minimum));
          if(path.length===4&&path[3]==='review'&&method==='POST')return json(await saveLabReview(db,captured,path[2],body,minimum));
          fault(404,'실험실 경로를 찾을 수 없습니다');
        }
        if(path[1]==='products'&&path[3]==='visual'&&path.length===4&&method==='GET'){if(!captured)fault(409,'실제 상품 자료가 필요합니다');return json(await savedVisual(db,(await captureProduct(db,captured,path[2])).context,env,data));}
        if(path[1]==='products'&&path[3]==='visual'&&path.length===4&&method==='POST'){if(!captured)fault(409,'실제 상품 자료가 필요합니다');if(!body||Object.keys(body).length)fault(422,'이미지 분석은 현재 상품 자료로 실행합니다');return json(await analyzeVisual(db,env,data,(await captureProduct(db,captured,path[2])).context));}
        if(path[1]==='products'&&path[3]==='brief'&&path.length===4&&['GET','POST'].includes(method))return json(await productBrief(db,env,data,captured,path[2],body));
        if(path[1]==='dashboard' && path.length===2 && method==='GET')return json(await storeDashboard(db,captured,captured?await captureCatalog(db,captured,original,active):null));
        if(path[1]==='catalog' && method==='GET'){if(captured)return json(await captureCatalog(db,captured,original,active));const catalog=await asset(env,'mvp-catalog.json'),bases=await asset(env,'mvp-contexts.json');return json(catalogWithPolicy(catalog,applyData({...original,contexts:bases,marketing_sources:{}},active).contexts,active));}
        if(path[1]==='products' && path[3]==='context' && method==='POST'){
          const pid=path[2];
          if(captured){
            const record=await captureProduct(db,captured,pid);checked('contextRequest',body);body.seller_conditions={...(await sellerState(db,pid)).seller_conditions,...body.seller_conditions};
            body.past_cases=body.include_past_cases?(await feedback.list('cases',pid,'imwood')).map(r=>r.case):[];
            return json(await db.context(await makeContext({...await liveData(record),as_of:new Date(Date.now()+86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'})},pid,body,true)));
          }
          const bases=await asset(env,'mvp-contexts.json');
          if(!bases[pid])fault(404,'상품을 찾을 수 없습니다');
          checked('contextRequest',body);
          body.past_cases=body.include_past_cases?(await feedback.list('cases',pid,bases[pid].store_id)).map(r=>r.case):[];
          const tomorrow=new Date(Date.now()+86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
          return json(await db.context(await makeContext({...applyData({...original,contexts:bases,marketing_sources:{}},active),as_of:tomorrow},pid,body,true)));
        }
        if(path[1]==='records' && method==='GET')return json({generations:(await db.rows("SELECT g.body,c.body AS context_body FROM generations g LEFT JOIN contexts c ON c.id=json_extract(g.body,'$.context_id') WHERE COALESCE(json_extract(g.body,'$.record_kind'),'decision')='decision' ORDER BY g.rowid DESC LIMIT 100")).map(r=>revalidateStoredIdentity(JSON.parse(r.body),r.context_body?JSON.parse(r.context_body):{})).filter(g=>g.store_id==='imwood'),decisions:await feedback.list('decisions',null,'imwood'),executions:await feedback.list('executions',null,'imwood')});
        fault(404,'MVP 경로를 찾을 수 없습니다');
      }
      if (method === "GET" && path[0] === "health")
        return json({
          status: "ok",
          collector: captured ? {snapshot_id:captured.snapshot_id,collected_at:captured.collected_at,start:captured.start,end:captured.end,product_count:captured.product_ids.length} : null,
          source_mode: "mock",
          snapshot_id: captured?.snapshot_id || Object.values(original.contexts)[0].snapshot_id,
          policy_version: active.policy.version,
          llm_provider: config.provider,
          llm_model: config.model,
          llm_fallback_model: config.fallback_model,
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
            snapshot_id: Object.values(original.contexts)[0].snapshot_id,
            source_mode: "mock",
            items: Object.values(original.contexts).map((c) => c.product),
          });
        const pid = path[1];
        const capturedRecord=captured?.product_ids.includes(pid)?await captureProduct(db,captured,pid):null;
        if (!data.contexts[pid] && !capturedRecord) fault(404, "상품을 찾을 수 없음");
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
          if (days < 1 || days > 366 || end >= (capturedRecord ? captured.as_of : data.as_of))
            fault(422, "관측 기간은 수집일 이전의 366일 이내로 입력하세요");
          const source = capturedRecord?.observations || await asset(env, "observations-" + pid + ".json"),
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
                  Object.keys(source.advertising_daily[0]?.metrics || {impressions:null,clicks:null,cost:null,purchase_conversions:null,purchase_revenue:null}).map((k) => [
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
                sum + Number(data.domain.ranking_weights[s.code] || 0) + marketingWeight(s.code,data.domain),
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
          const previewMessages=messages(c,data);
          return json({
            context_id: c.context_id,
            context: c,
            messages: previewMessages,
            prompt_budget: promptBudget(previewMessages,c),
            output_schema: config.provider === "openai" ? openAISchema(decisionSchema(data.schema,c,data.output_policy)) : config.provider === "gemini" ? decisionSchema(data.gemini_schema,c,data.output_policy) : data.schema,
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
        if (path.length === 1 && method === "POST") {
          if(query.get('stream')==='1')return generationStream(notify=>generate(body,db,data,env,notify,{reuse:true,fresh:query.get('fresh')==='1'}));
          return json(await generate(body, db, data, env));
        }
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
            "SELECT g.body,c.body AS context_body FROM generations g LEFT JOIN contexts c ON c.id=json_extract(g.body,'$.context_id') WHERE COALESCE(json_extract(g.body,'$.record_kind'),'decision')='decision' ORDER BY g.rowid DESC LIMIT ? OFFSET ?",
            limit + 1,
            offset,
          );
          return json({
            items: rows.slice(0, limit).map((r) => revalidateStoredIdentity(JSON.parse(r.body),r.context_body?JSON.parse(r.context_body):{})),
            next_offset: rows.length > limit ? offset + limit : null,
          });
        }
        const record = await db.body("generations", path[1]);
        if (!record) fault(404, "생성 기록 없음");
        if (path.length === 2 && method === "GET") {
          // Each provider step is bounded to at most a minute. No progress for three
          // minutes means the invocation was interrupted, even if its socket survived.
          if(record.status==='pending' && Date.now()-Date.parse(record.updated_at)>180000){
            const interrupted={...record,status:'provider_failed',error_code:'GENERATION_INTERRUPTED',progress:null,updated_at:now()};
            await db.run("UPDATE generations SET body=? WHERE id=? AND json_extract(body,'$.status')='pending' AND json_extract(body,'$.updated_at')=?",encoded(interrupted),record.generation_id,record.updated_at);
            return json(revalidateStoredIdentity(await db.body('generations',record.generation_id),await db.body('contexts',record.context_id)||{}));
          }
          return json(revalidateStoredIdentity(record,await db.body("contexts",record.context_id)||{}));
        }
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
      if(new URL(request.url).pathname==='/output/database-schema')console.error('SCHEMA_READ_ERROR',String(error.message).slice(0,400));
      if(new URL(request.url).pathname==='/store/product-patterns/batch')console.error('PATTERN_BATCH_ROUTE_ERROR',String(error.message).slice(0,300));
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
