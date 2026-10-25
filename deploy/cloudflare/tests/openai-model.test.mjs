import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewEnv,workloadEnv,modelConfig,modelReply,openAISchema,openAIRequest,parseOpenAIReply} from '../model.mjs';
import {decisionEnv} from '../model.mjs';
test('fast generation and separate reviewer are scoped to read-only ad checks',()=>{
 const env={CMO_LLM_PROVIDER:'openai',CMO_OPENAI_REASONING_EFFORT:'medium',CMO_REVIEW_PROVIDER:'gemini',CMO_REVIEW_MODEL:'gemini-3.1-flash-lite',CMO_AD_REASONING_EFFORT:'low',CMO_AD_REVIEW_PROVIDER:'openai',CMO_AD_REVIEW_MODEL:'gpt-5-mini',CMO_AD_REVIEW_REASONING_EFFORT:'low'},ctx={analysis:{store_planning:{weekly_task_request:{kind:'ad_review',action_code:'REVIEW_AD_SETTINGS'}},advertising:{status:'partial',metrics:{cost:{recent:'100'}}}}};
 const fast=decisionEnv(env,ctx);assert.equal(fast.CMO_OPENAI_REASONING_EFFORT,'low');assert.equal(reviewEnv(fast).CMO_OPENAI_REASONING_EFFORT,'low');assert.equal(reviewEnv(fast).CMO_LLM_PROVIDER,'openai');
 ctx.analysis.store_planning.weekly_task_request.kind='sales_review';assert.equal(decisionEnv(env,ctx),env);assert.equal(env.CMO_OPENAI_REASONING_EFFORT,'medium');
});
const schema={type:'object',properties:{answer:{type:'string'}},required:['answer']};
const completed={id:'resp_test',status:'completed',output:[{type:'reasoning',summary:[]},{type:'message',content:[{type:'output_text',text:'{"answer":"ok"}'}]}],usage:{input_tokens:10,output_tokens:5,input_tokens_details:{cached_tokens:2}}};
test('OpenAI is ready only with key and explicit valid model; no Gemini fallback',()=>{
 assert.equal(modelConfig({CMO_LLM_PROVIDER:'openai',OPENAI_API_KEY:'test'},{}).ready,false);
 assert.equal(modelConfig({CMO_LLM_PROVIDER:'openai',OPENAI_API_KEY:'test',CMO_OPENAI_MODEL:'gpt-5-mini'},{}).ready,true);
 assert.equal(modelConfig({CMO_LLM_PROVIDER:'openai',OPENAI_API_KEY:'test',CMO_LLM_MODEL:'bad/model'},{}).ready,false);
});
test('strict transport schema preserves references, nullable optional fields and const without mutating original',()=>{
 const original={...schema,properties:{answer:{const:'fixed'},note:{type:'string',maxLength:100}}};
 const s=openAISchema(original);assert.equal(s.additionalProperties,false);assert.deepEqual(s.required,['answer','note']);assert.deepEqual(s.properties.answer.enum,['fixed']);assert.deepEqual(s.properties.note.anyOf,[{type:'string'},{type:'null'}]);assert.equal(original.properties.note.maxLength,100);
 const body=openAIRequest([{role:'user',parts:[{text:'product'},{inlineData:{mimeType:'image/jpeg',data:'YWJj'}}]}],schema,'gpt-5-mini');assert.equal(body.store,false);assert.equal(body.input[0].content[1].type,'input_image');
});
test('Responses parsing counts total output usage, omits reasoning, and fails closed on refusal/incomplete',()=>{
 assert.equal(parseOpenAIReply(completed).text,'{"answer":"ok"}');assert.deepEqual(parseOpenAIReply(completed).usage,{input_tokens:10,output_tokens:5,cached_input_tokens:2});
 assert.throws(()=>parseOpenAIReply({...completed,status:'incomplete'}),e=>e.code==='MODEL_INCOMPLETE'&&e.usage.output_tokens===5);
 assert.throws(()=>parseOpenAIReply({...completed,output:[{type:'message',content:[{type:'refusal',refusal:'no'}]}]}),e=>e.code==='MODEL_REFUSAL');
});
test('OpenAI call uses task schema, store=false, and leaves messages unchanged',async()=>{
 const messages=[{role:'user',content:'product'}];let calls=0;
 const env={CMO_LLM_PROVIDER:'openai',CMO_LLM_MODEL:'gpt-5-mini',OPENAI_API_KEY:'secret',MODEL_FETCH:async(url,o)=>{calls++;assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(o.headers.Authorization,'Bearer secret');assert.equal(o.redirect,'manual');const b=JSON.parse(o.body);assert.equal(b.store,false);assert.deepEqual(b.input,messages);assert.deepEqual(b.text.format.schema.required,['answer']);return Response.json(completed);}};
 const r=await modelReply(env,{schema:{type:'object'},provider_schema:schema},messages,{});assert.equal(r.model,'gpt-5-mini');assert.equal(calls,1);
});
test('quota and auth errors do not replay billed calls or leak OpenAI key',async()=>{
 let calls=0;const env={CMO_LLM_PROVIDER:'openai',CMO_LLM_MODEL:'gpt-5-mini',OPENAI_API_KEY:'sk-test-secret-key',MODEL_FETCH:async()=>{calls++;return Response.json({error:{message:'key sk-test-secret-key invalid'}},{status:429});}};
 await assert.rejects(modelReply(env,{provider_schema:schema},[],{}),e=>e.code==='MODEL_HTTP_429'&&!e.provider_error.message.includes('sk-test-secret-key'));assert.equal(calls,1);
});

test('interactive GPT change preserves explicitly pinned batch workloads',()=>{
 const env={CMO_LLM_PROVIDER:'openai',CMO_LLM_MODEL:'gpt-5-mini',CMO_PATTERN_PROVIDER:'gemini',CMO_PATTERN_MODEL:'gemini-3.5-flash-lite',CMO_PATTERN_FALLBACK_MODEL:'gemini-3.1-flash-lite',CMO_VISUAL_PROVIDER:'gemini',CMO_VISUAL_MODEL:'gemini-3.1-flash-lite'};
 assert.equal(workloadEnv(env,'pattern').CMO_LLM_PROVIDER,'gemini');
 assert.equal(workloadEnv(env,'pattern').CMO_LLM_MODEL,'gemini-3.5-flash-lite');
 assert.equal(workloadEnv(env,'visual').CMO_LLM_MODEL,'gemini-3.1-flash-lite');
 assert.equal(workloadEnv(env,'visual').CMO_LLM_FALLBACK_MODEL,undefined);
 assert.equal(env.CMO_LLM_PROVIDER,'openai');assert.equal(workloadEnv(env,'other'),env);
});

test('transport omits regex constraints; local decision schema remains intact',()=>{
 const original={type:'object',properties:{value:{type:'string',pattern:'^(?!^[-+.]*$)[+-]?0*\\d*\\.?\\d*$'}},required:['value']};
 assert.equal(openAISchema(original).properties.value.pattern,undefined);assert.ok(original.properties.value.pattern);
 const body=openAIRequest([],original,'gpt-5-mini',{CMO_LLM_MAX_OUTPUT_TOKENS:'8192'});assert.equal(body.max_output_tokens,8192);
 assert.throws(()=>openAIRequest([],original,'gpt-5-mini',{CMO_LLM_MAX_OUTPUT_TOKENS:'999999'}),e=>e.code==='MODEL_ADAPTER_ERROR');
});

test('review uses bounded low reasoning while generation settings remain unchanged',()=>{
 const env={CMO_LLM_PROVIDER:'openai',CMO_OPENAI_REASONING_EFFORT:'medium',CMO_LLM_MAX_OUTPUT_TOKENS:'8192'};
 assert.equal(reviewEnv(env).CMO_OPENAI_REASONING_EFFORT,'low');assert.equal(reviewEnv(env).CMO_LLM_MAX_OUTPUT_TOKENS,'4096');assert.equal(env.CMO_OPENAI_REASONING_EFFORT,'medium');
 const gem={CMO_LLM_PROVIDER:'gemini'};assert.equal(reviewEnv(gem),gem);
});

test('explicit independent reviewer is isolated from GPT generation',()=>{
 const env={CMO_LLM_PROVIDER:'openai',CMO_LLM_MODEL:'gpt-5-mini',CMO_REVIEW_PROVIDER:'gemini',CMO_REVIEW_MODEL:'gemini-3.1-flash-lite',CMO_REVIEW_MAX_OUTPUT_TOKENS:'4096'};
 assert.equal(reviewEnv(env).CMO_LLM_PROVIDER,'gemini');assert.equal(reviewEnv(env).CMO_LLM_MODEL,'gemini-3.1-flash-lite');assert.equal(env.CMO_LLM_MODEL,'gpt-5-mini');
});
