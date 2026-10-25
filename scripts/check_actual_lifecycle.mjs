// Real API aggregates + real model; all decisions/executions remain in a separate SQLite DB.
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {DatabaseSync} from 'node:sqlite';import {webcrypto} from 'node:crypto';import assert from 'node:assert/strict';
import api from '../deploy/cloudflare/api.mjs';import {Store} from '../deploy/cloudflare/storage.mjs';import {makeContext} from '../deploy/cloudflare/core.mjs';import {executionObservation} from '../deploy/cloudflare/lab.mjs';import {serviceTrace} from '../deploy/cloudflare/service-data.mjs';
globalThis.crypto ||= webcrypto;
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),cloud=path.join(root,'deploy/cloudflare'),out=path.resolve(process.argv[2]||path.join(root,'var/deploy/lifecycle-e2e-20261011'));
const read=n=>JSON.parse(fs.readFileSync(path.join(out,n+'.json'),'utf8')),save=(n,v)=>fs.writeFileSync(path.join(out,n+'.json'),JSON.stringify(v,null,2));
const source=read('context-source'),pid=source.product.product_id,domain=read('domain'),harness=read('harness'),health=read('health'),observations=read('observations'),marketing=read('source').source;
const meta=read('capture').active,dbFile=path.join(out,'isolated-'+Date.now()+'.sqlite'),c=new DatabaseSync(dbFile);c.exec('PRAGMA foreign_keys=ON');
for(const n of fs.readdirSync(path.join(cloud,'migrations')).filter(n=>n.endsWith('.sql')).sort())c.exec(fs.readFileSync(path.join(cloud,'migrations',n),'utf8'));
function stmt(sql,args=[]){return {bind:(...v)=>stmt(sql,v),all:async()=>({results:c.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(c.prepare(sql).run(...args).changes)}})};}
const binding={prepare:sql=>stmt(sql),async batch(items){c.exec('BEGIN');try{const result=[];for(const item of items)result.push(await item.run());c.exec('COMMIT');return result;}catch(e){c.exec('ROLLBACK');throw e;}}},store=new Store(binding);
const original=JSON.parse(fs.readFileSync(path.join(cloud,'.cloud-data/analysis.json'),'utf8'));
const data={...original,as_of:meta.as_of,domain:domain.policy,contexts:{[pid]:source},marketing_sources:{[pid]:marketing}};
c.prepare('INSERT INTO domain_policy_state VALUES (?,?,?)').run('active',domain.revision,JSON.stringify(domain));
c.prepare('INSERT INTO harness_policy_state VALUES (?,?,?)').run('active',harness.revision,JSON.stringify(harness));
// Preserve exact source snapshot and daily numbers; do not add fabricated customers.
c.prepare('INSERT INTO collector_snapshots VALUES (?,?,?)').run(meta.id,'published',JSON.stringify(meta));
c.prepare('INSERT INTO collector_products VALUES (?,?,?)').run(meta.id,pid,JSON.stringify({context:source,observations,marketing_source:marketing}));
c.prepare('INSERT INTO collector_active VALUES (?,?)').run('imwood',meta.id);
const key=JSON.parse(fs.readFileSync(path.join(root,'var/deploy/gemini-secrets.json'),'utf8')).GEMINI_API_KEY;
const env={DB:binding,GEMINI_API_KEY:key,CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:health.llm_model,CMO_LLM_FALLBACK_MODEL:health.llm_fallback_model,ASSETS:{fetch:async url=>{const n=new URL(url).pathname.slice(1);if(n==='analysis.json')return Response.json(data);if(n==='marketing-sources.json')return Response.json({[pid]:marketing});const f=path.join(cloud,'.cloud-data',n);return fs.existsSync(f)?new Response(fs.readFileSync(f)):new Response('',{status:404});}}};
const report={scope:'isolated SQLite with production migrations and API handlers',simulation:true,product:source.product,source_snapshot:meta.snapshot_id,source_period:{start:meta.start,end:meta.end},db_file:dbFile,checks:[],steps:[]};
function passed(name,detail){report.checks.push({name,status:'passed',detail});console.log(JSON.stringify({stage:name,status:'passed',detail}));save('report',report);}
async function call(p,b,expected=200){const r=await api.fetch(new Request('https://isolated.test'+p,b===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}),env);const result=await r.json();assert.equal(r.status,expected,p+' '+JSON.stringify(result));return result;}
try{
 const conditions={goal:'가격·혜택·광고비는 유지하고 구매 전 상품 안내를 확인',marketing_goal:'awareness',fulfillment_capacity:'at_limit',inventory_status:'adequate',available_actions:['detail'],product_type:'made_to_order',product_lifecycle_stage:'stable',ad_budget_flexibility:'none',advertising_budget_won:'0',additional_weekly_capacity:0,lead_time_days:7,promotion_active:false,notes:'통합 테스트용 가상 운영 답변입니다. 상품 수치·상품 사실은 실제 API 자료입니다. 새로운 혜택이나 납기는 안내문에 추가하지 않고 기존 원문과 운영 조건을 대조합니다.'};
 const ctx=await makeContext(data,pid,{seller_conditions:conditions,include_past_cases:false},true);await store.context(ctx);save('initial-context',ctx);
 const preview=await call('/output/preview',{context_id:ctx.context_id});save('initial-preview',preview);passed('input',{context_id:ctx.context_id,prompt_bytes:preview.prompt_budget.bytes,within_limit:preview.prompt_budget.within_limit});
 console.log(JSON.stringify({stage:'real_gemini_generation',status:'running'}));
 const g=await call('/generations',{context_id:ctx.context_id});save('generation',g);report.steps.push({stage:'generation',value:g});save('report',report);
 const attempts=await call('/generations/'+g.generation_id+'/attempts');save('attempts',attempts);
 assert.equal(g.provider,'gemini');assert.equal(g.status,'completed',JSON.stringify({status:g.status,error:g.error_code,validation:g.validation}));assert.equal(g.result.type,'proposals');assert.ok(g.result.proposals.length);
 passed('generation',{id:g.generation_id,model:g.model,attempts:g.attempt_count,validation:g.validation.status,usage:g.usage});
 const proposal=g.result.proposals[0],request={generation_id:g.generation_id,proposal_id:proposal.proposal_id,choice:'accept',reason:'테스트용 선택. 실제 사장님 수락 기록이 아님.',idempotency_key:'isolated-lifecycle-accept'};
 const d=await call('/decisions',request);assert.equal((await call('/decisions',request)).id,d.id);save('decision',d);passed('choice',{id:d.id,proposal_id:proposal.proposal_id,idempotent:true});
 const tnow=await call('/executions',{decision_id:d.id,state:'planned',executed_at:null,change_description:'통합 테스트용 실행 계획',concurrent_changes:[],idempotency_key:'isolated-lifecycle-today'});
 const applied=await call('/executions/'+tnow.id+'/apply',{revision:tnow.revision,executed_at:new Date().toISOString(),change_description:'오늘 실행한 경우를 재현한 테스트 기록. 실제 상품은 변경하지 않음.',concurrent_changes:[]});
 const waiting=executionObservation(applied,{observations},meta,7);assert.equal(waiting.status,'collecting');assert.equal(waiting.metrics[0].recent,null);passed('today_waits',{execution_id:applied.id,status:waiting.status,next_check:waiting.next_check});
 await call('/mvp/lab/'+applied.id+'/review',{days:7,snapshot_id:meta.snapshot_id,execution_revision:applied.revision,confirmed:true,concurrent_changes:['다른 변경 없음'],note:'테스트',idempotency_key:'isolated-too-early'},409);passed('premature_review_blocked',{status:409});
 // Backdated execution is a technical replay only, never proof of an actual business action.
 const replayDay='2026-09-25';
 const e=await call('/executions',{decision_id:d.id,state:'executed',executed_at:replayDay+'T09:00:00+09:00',change_description:'과거 구간 재현용 가상 실행: '+proposal.title+' / '+(proposal.execution_plan?.target||proposal.steps.join(' · ')),concurrent_changes:[],idempotency_key:'isolated-lifecycle-replay'});save('execution',e);
 const observation=executionObservation(e,{observations},meta,7);assert.equal(observation.status,'ready');save('observation',observation);
 const reviewBody={days:7,snapshot_id:meta.snapshot_id,execution_revision:e.revision,confirmed:true,concurrent_changes:['잘 모르겠어요'],note:'통합 테스트: 실제 API의 과거 두 기간을 가상 실행 날짜로 나눠 재현했습니다. 실제 실행 효과나 사장님 확인으로 사용하지 않습니다.',idempotency_key:'isolated-lifecycle-review'};
 const reviewed=await call('/mvp/lab/'+e.id+'/review',reviewBody);save('review',reviewed);
 const again=await call('/mvp/lab/'+e.id+'/review',reviewBody);assert.equal(again.case.id,reviewed.case.id);assert.equal(again.performance_review.id,reviewed.performance_review.id);
 passed('performance',{review_id:reviewed.performance_review.id,case_id:reviewed.case.id,source:reviewed.performance_review.source,comparison:reviewed.performance_review.comparison,idempotent:true});
 const available=await call('/products/'+pid+'/cases?store_id=imwood');assert.ok(available.items.some(x=>x.case_id===reviewed.case.id));
 const next=await call('/products/'+pid+'/context',{seller_conditions:conditions,include_past_cases:true,past_cases:available.items});save('next-context',next);assert.notEqual(next.context_id,ctx.context_id);assert.equal(next.past_cases[0].case_id,reviewed.case.id);
 const nextPreview=await call('/output/preview',{context_id:next.context_id});save('next-preview',nextPreview);assert.ok(JSON.stringify(nextPreview.messages).includes(reviewed.case.id));assert.ok(JSON.stringify(nextPreview.messages).includes(e.change_description));
 // The MVP endpoint must automatically select stored cases without client-supplied past_cases.
 const auto=await call('/mvp/products/'+pid+'/context',{seller_conditions:conditions,include_past_cases:true});save('mvp-auto-context',auto);assert.ok(auto.past_cases.some(x=>x.case_id===reviewed.case.id));
 passed('next_prompt',{context_id:next.context_id,case_id:reviewed.case.id,prompt_bytes:nextPreview.prompt_budget.bytes,case_present:true,mvp_auto_lookup:true});
 const trace=await serviceTrace(store,'generation',g.generation_id);save('trace',trace);assert.ok(trace.decisions.some(x=>x.id===d.id));assert.ok(trace.executions.some(x=>x.id===e.id));assert.ok(trace.reviews.some(x=>x.id===reviewed.performance_review.id));
 const rows={};for(const name of ['stores','products','snapshots','product_snapshots','metric_observations','ad_product_links','tasks','question_sets','question_answers','seller_conditions','contexts','runtime_links','generations','generation_attempts','proposals','decisions','decision_targets','executions','execution_verifications','operation_events','performance_reviews','metric_comparisons','cases','context_cases'])rows[name]=c.prepare('SELECT * FROM '+name).all();save('table-rows',rows);
 const link=rows.runtime_links.find(x=>x.record_kind==='generation'&&x.record_id===g.generation_id);assert.equal(link.context_id,ctx.context_id);assert.ok(link.task_id&&link.condition_id);assert.ok(rows.tasks.some(x=>x.task_id===link.task_id));assert.ok(rows.seller_conditions.some(x=>x.condition_id===link.condition_id));
 const target=rows.decision_targets.find(x=>x.decision_id===d.id);assert.equal(target.proposal_id,g.generation_id+':'+proposal.proposal_id);assert.ok(rows.metric_comparisons.some(x=>x.review_id===reviewed.performance_review.id));assert.ok(rows.context_cases.some(x=>x.context_id===next.context_id&&x.case_id===reviewed.case.id));assert.equal(rows.cases.length,1);
 assert.equal(c.prepare('PRAGMA foreign_key_check').all().length,0);assert.equal(c.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 report.table_counts=Object.fromEntries(Object.entries(rows).map(([k,v])=>[k,v.length]));report.ids={source_snapshot:meta.snapshot_id,initial_context:ctx.context_id,generation:g.generation_id,proposal:target.proposal_id,decision:d.id,execution:e.id,review:reviewed.performance_review.id,case:reviewed.case.id,next_context:next.context_id};
 passed('database_lineage',{foreign_key_errors:0,integrity:'ok',tables_checked:Object.keys(rows).length,ids:report.ids});report.status='passed';save('report',report);
}catch(error){report.status='failed';report.error=error.message;save('report',report);console.error(JSON.stringify({status:'failed',error:error.message}));process.exitCode=1;}finally{c.close();}
