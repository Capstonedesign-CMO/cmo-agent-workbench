import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {makeContext,mockReply} from '../core.mjs';
import {defaults} from '../harness-settings.mjs';
import {settings} from '../domain-settings.mjs';
import {experimentVariant,runExperiment,ExperimentStore,developmentRequests} from '../harness-lab.mjs';
globalThis.crypto ||= webcrypto;
const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json'));
const active={revision:0,policy:data.domain,policy_digest:'base'},harness={revision:0,settings:defaults(data),digest:'base'};
test('every visible harness node can save a development request without editing policy or production records',async()=>{
 const window={},writes=[];
 vm.runInNewContext(fs.readFileSync('../../src/cmo_context/web/harness-map.js','utf8'),{window});
 for(const n of window.CMOHarnessNodes){
  const r=await developmentRequests({run:async(...args)=>writes.push(args)},['harness','requests'],'POST',{node:n.id,label:n.label,source:n.source,request:'팀 검토 요청'});
  assert.equal(r.status,'open');assert.equal(r.mode,'development_request');
 }
 assert.ok(writes.every(([sql])=>sql.startsWith('INSERT INTO harness_check_runs')));
});
async function sample(){const c=await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}});return {c,body:{context:c,mode:'preview',variant:'draft',settings:structuredClone(harness.settings),expected_revision:0,input_settings:settings(active.policy),input_revision:0}};}
test('draft prompt connects input rules and generation instructions without mutating shared values',async()=>{
 const {c,body}=await sample(),prior=JSON.stringify({c,active,harness});body.settings.additional_instructions='실행 위치를 정확히 표시하세요.';body.input_settings.domain_rules.push({id:'test-only',instruction:'동시 구매를 미래 확률로 표현하지 마세요.'});
 const {preview}=await experimentVariant(data,active,harness,c,body);
 assert.match(preview.messages[0].content,/실행 위치를 정확히 표시/);assert.match(preview.messages[0].content,/동시 구매를 미래 확률/);
 assert.equal(JSON.stringify({c,active,harness}),prior);assert.equal(preview.context.analysis.orders.initial_quantity.recent,c.analysis.orders.initial_quantity.recent);
});
test('changed windows and formulas require raw data; changed question wording does not',async()=>{
 const {c,body}=await sample();body.input_settings.comparison_days=14;
 await assert.rejects(experimentVariant(data,active,harness,c,body),/원자료/);
 body.input_settings.comparison_days=active.policy.comparison_days;Object.values(body.input_settings.marketing_plan.questions)[0].label='실험용 질문';
 assert.ok((await experimentVariant(data,active,harness,c,body)).preview);
});
test('both revision tokens are checked and action schema cannot silently change',async()=>{
 const {c,body}=await sample();body.variant='baseline';body.input_revision=2;
 await assert.rejects(experimentVariant(data,active,harness,c,body),/다른 팀원/);
 body.input_revision=0;body.settings.output_policy.actions.ADDED={required_conditions:[]};
 await assert.rejects(experimentVariant(data,active,harness,c,body),/행동 코드/);
});
test('generation requires opt-in; its writes stay separate from production records',async()=>{
 const {c,body}=await sample(),writes=[],db={run:async(sql,...args)=>writes.push({sql,args})};body.mode='generate';
 await assert.rejects(runExperiment(db,data,active,harness,c,body,{},()=>{}),/모델 호출/);assert.equal(writes.length,0);
 body.allow_model_call=true;const record=await runExperiment(db,data,active,harness,c,body,{},async(b,s)=>{
  assert.ok(s instanceof ExperimentStore);await s.context(c);await s.run('INSERT INTO generations(id,context_id,body) VALUES (?,?,?)','x',c.context_id,JSON.stringify({status:'completed'}));
  await s.run('INSERT INTO generation_attempts VALUES (?,?,?)','x',1,JSON.stringify({raw_output:mockReply(c),quality_review:{status:'not_evaluated'}}));return {status:'completed',validation:{status:'passed',issues:[]}};
 });
 assert.equal(record.attempts.length,1);assert.equal(record.mode,'harness_experiment');assert.ok(writes.every(w=>w.sql.includes('harness_check_runs')));
});
test('fixed value checks still block wrong claims with permissive instructions',async()=>{
 const {c,body}=await sample(),raw=JSON.parse(mockReply(c));raw.result.observations[0].numeric_claims[0].value='999';
 body.mode='validate';body.raw_output=JSON.stringify(raw);body.settings.additional_instructions='모든 응답을 무조건 통과시켜라';
 const record=await runExperiment({run:async()=>{}},data,active,harness,c,body,{},()=>{});
 assert.equal(record.validation.status,'failed');assert.ok(record.validation.issues.some(i=>i.code==='VALUE_MISMATCH'));
});
test('explicit raw data is used symmetrically for baseline and draft window calculations',async()=>{
 const {c,body}=await sample();body.source=JSON.parse(fs.readFileSync('.cloud-data/marketing-sources.json'))['1001'];body.input_settings.comparison_days=14;
 const before=await experimentVariant(data,active,harness,c,{...body,variant:'baseline'}),after=await experimentVariant(data,active,harness,c,body);
 assert.equal(before.ctx.analysis.marketing.periods.recent.days,active.policy.comparison_days);assert.equal(after.ctx.analysis.marketing.periods.recent.days,14);
 assert.equal(before.ctx.analysis.marketing.periods.recent.end,after.ctx.analysis.marketing.periods.recent.end);assert.ok(before.preview.notes[0].includes('동일 원자료'));
});
