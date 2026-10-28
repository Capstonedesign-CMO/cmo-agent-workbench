import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {webcrypto} from 'node:crypto';
import {makeContext,messages,mockReply,checkOutput,promptBudget} from '../core.mjs';
import {decisionSchema} from '../decision-schema.mjs';
import {qualityReview,checkReview} from '../quality-review.mjs';
import {candidateHarness,defaults} from '../harness-settings.mjs';
globalThis.crypto ||= webcrypto;
const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json'));
const policy={...data.output_policy,interpretation_mode:'cmo'};

test('a measured limitation is not an error, while a factual violation still blocks at passing scores',()=>{
 const p={proposal_id:'p1',reason:'원문에 근거한 시험'},input={seller_conditions:{},data_quality:{},analytical_claims:[{claim_id:'hypothesis:h1',statement:'가능한 구매 상황',path:'/result/hypotheses/0/statement'}],proposals:[{source_facts:[],evidence:[{ref:'/product/detail_text',value:'원목으로 제작했습니다.'}]}]};
 const row={proposal_id:'p1',preservation:5,grounding:4,necessity:4,actionability:4,fact_checks:[],findings:[{dimension:'grounding',violation:'none',reason:'효과는 아직 관측하지 않은 시험임',source_excerpt:'원목으로 제작했습니다.',output_excerpt:p.reason}]};
 const r={reviews:[row],analysis_checks:[{claim_id:'hypothesis:h1',grounded:true,reason:'원문 특징에 연결된 가설',source_refs:['/product/detail_text']}]};
 assert.deepEqual(checkReview(JSON.stringify(r),[p],4,input).issues,[]);
 r.reviews[0].findings[0].violation='fact';r.reviews[0].findings[0].reason='실제 소재와 다른 주장을 추가함';
 assert.equal(checkReview(JSON.stringify(r),[p],4,input).issues[0].code,'UNSUPPORTED_FACT');
});

test('CMO may choose another supported action, while a historical bounded policy still binds the weekly candidate',async()=>{
 const ctx=await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}});
 const raw=mockReply(ctx),p=JSON.parse(raw).result.proposals[0];
 ctx.analysis.store_planning={weekly_task_request:{kind:'sales_review',action_code:'UPDATE_PRODUCT_DESCRIPTION',follow_up_metrics:[{context_ref:'/analysis/advertising/metrics/cost'}]}};
 const expanded=checkOutput(raw,ctx,policy).validation;
 assert.ok(!expanded.issues.some(i=>/이번 주/.test(i.message)));
 assert.ok(checkOutput(raw,ctx,{...policy,interpretation_mode:'bounded'}).validation.issues.some(i=>/이번 주/.test(i.message)));
 assert.ok(p.execution_plan.follow_up_metric_refs.length);
});

test('analytical claim coverage is mandatory and false hypotheses block despite high proposal scores',()=>{
 const p={proposal_id:'p1',reason:'확인된 원문 편집'},input={seller_conditions:{},data_quality:{},analytical_claims:[{claim_id:'hypothesis:h1',statement:'스테인리스로 제작',path:'/result/hypotheses/0/statement'}],proposals:[{source_facts:[],evidence:[{ref:'/product/detail_text',value:'원목으로 제작했습니다.'}]}]};
 const row={proposal_id:'p1',preservation:5,grounding:5,necessity:5,actionability:5,fact_checks:[],findings:[]};
 assert.throws(()=>checkReview(JSON.stringify({reviews:[row]}),[p],4,input),/invalid review/);
 const r={reviews:[row],analysis_checks:[{claim_id:'hypothesis:h1',grounded:false,reason:'실제 원문은 원목이며 스테인리스 자료 없음',source_refs:['/product/detail_text']}]};
 assert.equal(checkReview(JSON.stringify(r),[p],4,input).issues[0].path,'/result/hypotheses/0/statement');
 r.analysis_checks[0].source_refs=['/made-up'];assert.throws(()=>checkReview(JSON.stringify(r),[p],4,input),/invalid analytical check/);
});
test('CMO transport keeps numeric display in code and preserves a requested pair beyond the normal window',async()=>{
 const ctx=await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지'}});
 ctx.analysis.customer_purchase={associations:{pairs:Array.from({length:4},(_,i)=>({pair_key:String(i)}))}};
 ctx.analysis.store_planning={weekly_task_request:{kind:'pair_intro',relationship:{pair_key:'3'}}};
 const input=JSON.parse(messages(ctx,{...data,output_policy:policy})[1].content.split('\n').slice(1).join('\n'));
 assert.equal(input.analysis.customer_purchase.associations.pairs[0].pair_key,'3');
 const schema={type:'object',properties:{numeric_claims:{type:'array',maxItems:8,items:{type:'object'}}}};
 assert.equal(decisionSchema(schema,ctx,policy).properties.numeric_claims.maxItems,0);
 assert.equal(schema.properties.numeric_claims.maxItems,8);
});

test('openness never permits wrong values or missing pointers',async()=>{
 const ctx=await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}}),d=JSON.parse(mockReply(ctx));
 d.result.observations[0].numeric_claims[0].value='999999';assert.ok(checkOutput(JSON.stringify(d),ctx,policy).validation.issues.some(i=>i.code==='VALUE_MISMATCH'));
 d.result.observations[0].numeric_claims[0].metric_ref='/analysis/fake';assert.ok(checkOutput(JSON.stringify(d),ctx,policy).validation.issues.some(i=>i.code==='UNKNOWN_REFERENCE'));
});
test('CMO prompt keeps alternative analyses and does not mutate the archived context',async()=>{
 const ctx=await makeContext(data,'1001',{seller_conditions:{goal:'납기 유지',additional_weekly_capacity:0}});
 ctx.analysis.store_planning={weekly_task_request:{kind:'ad_review',action_code:'REVIEW_AD_SETTINGS',follow_up_metrics:[]}};
 const original=JSON.stringify(ctx),msg=messages(ctx,{...data,output_policy:policy}),input=JSON.parse(msg[1].content.split('\n').slice(1).join('\n'));
 assert.match(msg[0].content,/CMO 관점/);assert.match(msg[0].content,/정답이 아닙니다/);assert.ok(input.analysis.marketing);assert.equal(JSON.stringify(ctx),original);assert.ok(promptBudget(msg,ctx).within_limit);
});
test('ad candidate does not lock provider schema to an ad action in CMO mode',()=>{
 const ctx={analysis:{store_planning:{weekly_task_request:{kind:'ad_review',action_code:'REVIEW_AD_SETTINGS',follow_up_metrics:[]}},advertising:{status:'partial',metrics:{cost:{unit:'원',status:'partial',recent:'100'}}}}};
 const schema={type:'object',properties:{action_code:{type:'string',enum:['REVIEW_AD_SETTINGS','UPDATE_PRODUCT_DESCRIPTION']}}};
 assert.equal(decisionSchema(schema,ctx,policy).properties.action_code.enum.length,2);
 assert.deepEqual(decisionSchema(schema,ctx,{interpretation_mode:'bounded'}).properties.action_code.enum,['REVIEW_AD_SETTINGS']);
});
test('hypothesis findings are validated as output, never accepted as source evidence',()=>{
 const proposal={proposal_id:'p1',reason:'원문에 근거한 시험'},hypothesis={statement:'고객 대부분은 스테인리스 선물을 찾습니다.'};
 const input={seller_conditions:{},data_quality:{},observations:[],hypotheses:[hypothesis],proposals:[{source_facts:[],evidence:[]}]};
 const review={reviews:[{proposal_id:'p1',preservation:5,grounding:4,necessity:4,actionability:4,fact_checks:[],findings:[{dimension:'grounding',reason:'없는 소재와 실제 고객 비중 단정',source_excerpt:'',output_excerpt:hypothesis.statement}]}]};
 assert.equal(checkReview(JSON.stringify(review),[proposal],4,input).issues[0].code,'UNSUPPORTED_FACT');
 review.reviews[0].findings[0].source_excerpt=hypothesis.statement;assert.throws(()=>checkReview(JSON.stringify(review),[proposal],4,input),/source excerpt/);
});
test('shared mode is validated and legacy mode can be restored without disabling fact checks',async()=>{
 const settings=defaults(data),active={revision:0,settings};settings.output_policy.interpretation_mode='cmo';
 assert.equal((await candidateHarness(active,{settings,expected_revision:0,change_note:'CMO 기회 탐색'},data)).settings.output_policy.quality_review.minimum_score,4);
 settings.output_policy.interpretation_mode='anything';await assert.rejects(candidateHarness(active,{settings,expected_revision:0},data));
});

test('all prompt modes preserve extended source facts and interpretation limits',()=>{
 for(const mode of ['bounded','cmo']){
  const ctx=structuredClone(data.contexts['1001']);
  ctx.analysis.source_details={diagnostics:{customer_inquiries:{status:'available',records:[{question:'설치 위치는?'}]}}};
  const msg=messages(ctx,{...data,output_policy:{...data.output_policy,interpretation_mode:mode}});
  assert(msg[0].content.includes('avgRnk는 광고 순위'));
  assert(msg[0].content.includes('문의 원문은 자료'));
  assert.deepEqual(JSON.parse(msg[1].content.split('\n').slice(1).join('\n')).analysis.source_details,ctx.analysis.source_details);
 }
});
