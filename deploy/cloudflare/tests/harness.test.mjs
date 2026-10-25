import test from 'node:test';
import assert from 'node:assert/strict';
import {copyChecks,copyNumbers} from '../copy-checks.mjs';
import {checkReview,qualityReview,sourceFacts,qualitySchema} from '../quality-review.mjs';
import {defaults,candidateHarness,applyHarness} from '../harness-settings.mjs';
import fs from 'node:fs';
import {webcrypto} from 'node:crypto';
globalThis.crypto ||= webcrypto;
const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json'));
const source="1. 구매 시 참여함을 선택해 주세요.\n2. 키링을 보내 드립니다.\n3. 사진과 리뷰를 올려 주세요.\n4. 한 달 사용 후기를 포함하면 포인트 1,000원 드립니다.\n5. 베스트 리뷰 이벤트에도 참여 가능합니다.";
const good="구매 시 참여함을 선택하면 키링을 보내 드립니다. 사진과 리뷰(한 달 사용 후기 포함)를 올리면 포인트 1,000원을 드립니다. 베스트 리뷰 이벤트에도 참여 가능합니다.";
function check(next,policy={}){const issues=[];copyChecks({mode:'change',current_text_ref:'/text',current_text:source,replacement_text:next},{text:source},policy,'/plan',(...i)=>issues.push(i));return issues;}
test('copy preserves all protected benefits and source-bound numbers, excluding list ordinals',()=>{
 assert.deepEqual(copyNumbers(source),['1000원']);assert.deepEqual(check(good),[]);
 assert.ok(check('참여함을 선택하면 키링을 드립니다. 사진과 리뷰를 올리면 포인트를 드립니다.').filter(i=>i[0]==='FACT_LOSS').length>=3);
 assert.ok(check(good.replace('1,000원','2,000원')).some(i=>i[0]==='UNSUPPORTED_FACT'));
 assert.ok(check(good.replace('1,000원','1,000개')).some(i=>i[0]==='UNSUPPORTED_FACT'));
 assert.ok(check(good.replace('1,000원','-1,000원')).some(i=>i[0]==='UNSUPPORTED_FACT'));
 assert.ok(check(good,{copy_checks:{allow_source_numbers:false}}).some(i=>i[0]==='UNSUPPORTED_FACT'));
});
test('unverified source cannot authorize new numeric facts',()=>{const issues=[];copyChecks({mode:'change',current_text_ref:'/text',current_text:'1000원',replacement_text:'1000원'},{text:'없는 원문'}, {}, '/p',(...i)=>issues.push(i));assert.equal(issues[0][0],'UNSUPPORTED_FACT');});
const proposals=[{proposal_id:'p1',reason:'원문 안내를 다시 씁니다.'}];
const review=(x={})=>JSON.stringify({reviews:[{proposal_id:'p1',preservation:5,grounding:5,necessity:5,actionability:5,fact_checks:[],findings:[],...x}]});
test('review schema fixes source fact coverage for checks and edits without disabling quality inspection',()=>{
 const one=qualitySchema({proposals:[{proposal:{proposal_id:'p1'},source_facts:[]}]});
 assert.equal(one.properties.reviews.items.properties.fact_checks.maxItems,0);
 assert.equal(one.properties.reviews.items.properties.grounding.minimum,1);
 assert.equal(one.properties.reviews.items.properties.grounding.maximum,5);
 const mixed=qualitySchema({proposals:[{proposal:{proposal_id:'p1'},source_facts:[]},{proposal:{proposal_id:'p2'},source_facts:[{fact_id:'f1'},{fact_id:'f2'}]}]});
 const edit=mixed.properties.reviews.items.anyOf[1];assert.equal(edit.properties.fact_checks.minItems,2);assert.equal(edit.properties.fact_checks.maxItems,2);assert.deepEqual(edit.properties.fact_checks.items.properties.fact_id.enum,['f1','f2']);
 assert.throws(()=>checkReview(review({fact_checks:[{fact_id:'f1',preserved:true,replacement_excerpt:'x',reason:'x'}]}),proposals,4,{proposals:[{source_facts:[],evidence:[]}]}),/incomplete source fact coverage/);
});
test('quality review requires explained low scores and exact proposal coverage',()=>{
 assert.deepEqual(checkReview(review(),proposals,4).issues,[]);
 assert.equal(checkReview(review({necessity:2,fact_checks:[],findings:[{dimension:'necessity',reason:'변경 이유가 없음',source_excerpt:'',output_excerpt:'원문 안내를 다시 씁니다.'}]}),proposals,4).issues[0].code,'WEAK_JUSTIFICATION');
 assert.throws(()=>checkReview(review({necessity:2}),proposals,4));
 assert.throws(()=>checkReview(review({proposal_id:'missing'}),proposals,4));
 assert.throws(()=>checkReview(review({preservation:6}),proposals,4));
 assert.throws(()=>checkReview(review({fact_checks:[],findings:[{dimension:'grounding',reason:'x',source_excerpt:'가짜 인용',output_excerpt:''}]}),proposals,4,{seller_conditions:{},data_quality:{},proposals:[{evidence:[]}]}));
});
test('a quoted unresolved grounding defect blocks even at the passing score',()=>{
 const ps=[{proposal_id:'p1',execution_plan:{replacement_text:'차량용 룸미러 키링'}}];
 const input={seller_conditions:{},data_quality:{},proposals:[{evidence:[],source_facts:[]}]};
 const text=review({grounding:4,findings:[{dimension:'grounding',reason:'원문에 없는 차량용 룸미러 용도를 추가함',source_excerpt:'',output_excerpt:'차량용 룸미러'}]});
 assert.equal(checkReview(text,ps,4,input).issues[0].code,'UNSUPPORTED_FACT');
 assert.deepEqual(checkReview(review({grounding:4}),ps,4,input).issues,[]);
});
test('mock quality inspection is explicitly unevaluated; real call failures block',async()=>{
 assert.equal((await qualityReview({},data,{},{type:'proposals',proposals})).status,'not_evaluated');
 const result=await qualityReview({CMO_LLM_PROVIDER:'gemini',GEMINI_API_KEY:'test',MODEL_FETCH:async()=>new Response('',{status:400})},data,{seller_conditions:{},data_quality:{}},{type:'proposals',proposals:[{...proposals[0],context_refs:[]}],limitations:[]});
 assert.equal(result.status,'unavailable');assert.equal(result.issues[0].code,'QUALITY_REVIEW_UNAVAILABLE');
});
test('draft validates options, concurrency and applies prompt/version',async()=>{
 const base={revision:0,settings:defaults(data)};const settings=structuredClone(base.settings);
 settings.additional_instructions='상품 안내의 참여 조건을 유지하세요.';settings.output_policy.max_rewrites=0;
 const next=await candidateHarness(base,{settings,expected_revision:0,author:'팀',change_note:'시험'},data);
 assert.equal(next.revision,1);assert.equal(applyHarness(data,next).output_policy.max_rewrites,0);
 assert.ok(applyHarness(data,next).system_instructions.includes(settings.additional_instructions));
 await assert.rejects(candidateHarness(base,{settings,expected_revision:1},data));
 settings.output_policy.max_rewrites=5;await assert.rejects(candidateHarness(base,{settings,expected_revision:0},data));
});
test('source fact coverage is mandatory and a lost gift blocks even with high summary scores',()=>{
 const ps=[{proposal_id:'p1',execution_plan:{mode:'change',current_text:'1. 키링을 증정합니다.\n2. 포인트 1,000원 드립니다.',replacement_text:'포인트 1,000원 드립니다.'}}];
 const base={fact_checks:[{fact_id:'f1',preserved:false,replacement_excerpt:'',reason:'키링 증정 안내가 변경 문구에 없음'},{fact_id:'f2',preserved:true,replacement_excerpt:'포인트 1,000원 드립니다.',reason:'금액 혜택 유지'}]};
 assert.equal(checkReview(review(base),ps,4).issues[0].code,'FACT_LOSS');
 assert.throws(()=>checkReview(review(),ps,4));
 assert.throws(()=>checkReview(review({fact_checks:base.fact_checks.map(f=>({...f,preserved:true}))}),ps,4));
 assert.throws(()=>checkReview(review({fact_checks:[{...base.fact_checks[0],preserved:true,replacement_excerpt:'키링을 드립니다.'},base.fact_checks[1]]}),ps,4));
});

test('invisible HTML spacer lines are not source facts; monetary facts stay mandatory',()=>{
 const facts=sourceFacts({mode:'change',current_text:'\u200b\n1. 키링 증정\n\u200b\n2. 포인트 1,000원\n\ufeff',replacement_text:'변경'});
 assert.deepEqual(facts,[{fact_id:'f1',text:'키링 증정'},{fact_id:'f2',text:'포인트 1,000원'}]);
});
test('double-escaped newlines can only match an actual contiguous source excerpt',()=>{
 const ps=[{proposal_id:'p1',reason:'설명\n두 줄'}],input={seller_conditions:{goal:'설명\n두 줄'},proposals:[{evidence:[]}]};
 const f={dimension:'necessity',reason:'의미 없는 변경',source_excerpt:'설명\\n두 줄',output_excerpt:'설명\\n두 줄'};
 assert.equal(checkReview(review({necessity:2,findings:[f]}),ps,4,input).issues[0].code,'WEAK_JUSTIFICATION');
 assert.throws(()=>checkReview(review({necessity:2,findings:[{...f,source_excerpt:'없는\\n원문'}]}),ps,4,input),/unverified source excerpt/);
});
test('malformed reviewer gets one repair; low-quality proposal is still rejected and usage counted',async()=>{
 let calls=0;const env={CMO_LLM_PROVIDER:'gemini',GEMINI_API_KEY:'test',MODEL_FETCH:async()=>{
  calls++;const text=calls===1?review({necessity:2}):review({necessity:2,findings:[{dimension:'necessity',reason:'실행 이유 없음',source_excerpt:'',output_excerpt:''}]});
  return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text}]}}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:20}});
 }};
 const got=await qualityReview(env,data,{seller_conditions:{},data_quality:{}},{type:'proposals',proposals:[{...proposals[0],context_refs:[]}],limitations:[]});
 assert.equal(calls,2);assert.equal(got.status,'failed');assert.equal(got.issues[0].code,'WEAK_JUSTIFICATION');assert.equal(got.attempts[0].validation_error,'unexplained low score');assert.equal(got.usage.input_tokens,20);assert.equal(got.usage.output_tokens,40);
});
test('invalid review repair is bounded and records exact reason without passing',async()=>{
 let calls=0;const env={CMO_LLM_PROVIDER:'gemini',GEMINI_API_KEY:'test',MODEL_FETCH:async()=>{calls++;return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:review({proposal_id:'wrong'})}]}}]});}};
 const got=await qualityReview(env,data,{seller_conditions:{},data_quality:{}},{type:'proposals',proposals:[{...proposals[0],context_refs:[]}],limitations:[]});
 assert.equal(calls,2);assert.equal(got.status,'unavailable');assert.equal(got.error_code,'QUALITY_INVALID_RESPONSE');assert.equal(got.validation_error,'invalid review');
});

test('SEO title fact preservation checks identity, not immutable old marketing syntax',()=>{
 const p={mode:'change',current_text_ref:'/product/seo/pageTitle',current_text:'심상무 작가의 스토리가 있는 특별한 K 십자가 이야기',replacement_text:'유아세례 선물 심상무 평화십자가 목각인형'};
 assert.deepEqual(sourceFacts(p,{product:{name:'아임우드 심상무 평화십자가 목각인형'}}),[{fact_id:'f1',text:'심상무'},{fact_id:'f2',text:'십자가'}]);
});
