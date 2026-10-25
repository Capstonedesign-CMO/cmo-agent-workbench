import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReply, ModelError, modelReply, providerError } from '../model.mjs';

test('HTTP rejection preserves a bounded diagnostic, redacts keys and never retries 400', async () => {
  let calls = 0;
  const env = {CMO_LLM_PROVIDER:'gemini', GEMINI_API_KEY:'test-secret', MODEL_FETCH:async()=>{
    calls++;
    return Response.json({error:{status:'INVALID_ARGUMENT',message:'Unsupported field; key test-secret',details:[{request:'do not store'}]}},{status:400});
  }};
  await assert.rejects(()=>modelReply(env,{gemini_default_model:'primary',gemini_schema:{type:'object'}},[],{}),e=>{
    assert.equal(e.code,'MODEL_HTTP_400');
    assert.deepEqual(e.provider_error,{http_status:400,status:'INVALID_ARGUMENT',message:'Unsupported field; key [redacted]'});
    assert.equal(e.raw_output,null); return true;
  });
  assert.equal(calls,1);
  assert.equal(await providerError(new Response('not JSON',{status:400}),'test-secret'),null);
  assert.equal(await providerError(Response.json({error:{message:'x'.repeat(17000)}},{status:400}),'test-secret'),null);
});

test('Gemini reply separates thought text, completion failures and usage', () => {
  const body = {candidates: [{finishReason: 'STOP', content: {parts: [{text: 'hidden', thought: true}, {text: '{}'}]}}],
    usageMetadata: {promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 2}};
  assert.equal(parseReply(body).text, '{}');
  assert.equal(parseReply(body).usage.output_tokens, 6);
  for (const [reason, code] of [['MAX_TOKENS', 'MODEL_INCOMPLETE'], ['SAFETY', 'MODEL_REFUSAL'], ['RECITATION', 'MODEL_REFUSAL']]) {
    const changed = structuredClone(body); changed.candidates[0].finishReason = reason;
    assert.throws(() => parseReply(changed), e => e instanceof ModelError && e.code === code);
  }
  assert.throws(() => parseReply({promptFeedback: {blockReason: 'SAFETY'}}), e => e.code === 'MODEL_REFUSAL');
  assert.throws(() => parseReply([]), e => e.code === 'MODEL_INVALID_RESPONSE');
  body.usageMetadata.promptTokenCount = -1;
  assert.throws(() => parseReply(body), e => e.code === 'MODEL_INVALID_RESPONSE');
});

test('Gemini network and malformed replies have bounded failure codes', async () => {
  const data = {gemini_default_model: 'gemini-3.1-flash-lite', gemini_schema: {type: 'object'}};
  const env = {CMO_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key', MODEL_FETCH: async () => { throw Object.assign(new Error(), {name: 'TimeoutError'}); }};
  await assert.rejects(() => modelReply(env, data, [], {}), e => e.code === 'MODEL_TIMEOUT');
  env.MODEL_FETCH = async () => new Response('not JSON');
  await assert.rejects(() => modelReply(env, data, [], {}), e => e.code === 'MODEL_INVALID_RESPONSE');
});

test('default Gemini transport preserves the global fetch receiver and rejects redirects', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async function (url, options) {
    assert.equal(this, globalThis);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['x-goog-api-key'], 'test-key');
    return Response.json({candidates: [{finishReason: 'STOP', content: {parts: [{text: '{}'}]}}]});
  };
  try {
    const reply = await modelReply({CMO_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key'},
      {gemini_default_model: 'gemini-3.1-flash-lite', gemini_schema: {type: 'object'}}, [], {});
    assert.equal(reply.text, '{}');
    globalThis.fetch = async () => new Response('', {status: 302, headers: {Location: 'https://other.example'}});
    await assert.rejects(() => modelReply({CMO_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key'},
      {gemini_default_model: 'gemini-3.1-flash-lite', gemini_schema: {type: 'object'}}, [], {}), e => e.code === 'MODEL_HTTP_302');
  } finally {globalThis.fetch = original;}
});

test('transient HTTP failures retry twice with unchanged input and bounded backoff', async () => {
  const data = {gemini_default_model: 'gemini-3.1-flash-lite', gemini_schema: {type: 'object'}};
  const requests = [], waits = [], retries = [];
  const env = {CMO_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key',
    MODEL_WAIT: async ms => waits.push(ms), MODEL_FETCH: async (url, options) => {
      requests.push(options.body);
      return requests.length < 3 ? new Response('unavailable', {status: 503}) :
        Response.json({candidates: [{finishReason: 'STOP', content: {parts: [{text: '{}'}]}}]});
    }};
  assert.equal((await modelReply(env, data, [], {}, async retry => retries.push(retry))).text, '{}');
  assert.equal(requests.length, 3);
  assert.equal(new Set(requests).size, 1);
  assert.deepEqual(retries.map(r => r.error_code), ['MODEL_HTTP_503','MODEL_HTTP_503']);
  assert.ok(waits[0] >= 2000 && waits[0] < 2500);
  assert.ok(waits[1] >= 4000 && waits[1] < 4500);
});

test('persistent 503 stops after three calls; quota, client errors and redirects do not retry', async () => {
  for (const status of [503, 429, 400, 403, 302]) {
    let calls = 0;
    const env = {CMO_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key', MODEL_WAIT: async () => {},
      MODEL_FETCH: async () => {calls++; return new Response('', {status});}};
    await assert.rejects(() => modelReply(env,
      {gemini_default_model: 'gemini-3.1-flash-lite', gemini_schema: {type: 'object'}}, [], {}),
      e => e.code === `MODEL_HTTP_${status}`);
    assert.equal(calls, status === 503 ? 3 : 1);
  }
});

test('persistent 503 switches once to configured Gemini model with unchanged messages',async()=>{
  const routes=[],bodies=[],events=[];
  const env={CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:'primary',CMO_LLM_FALLBACK_MODEL:'alternate',GEMINI_API_KEY:'test-key',MODEL_WAIT:async()=>{},MODEL_FETCH:async(url,options)=>{
    routes.push(url);bodies.push(options.body);
    return url.includes('/primary:')?new Response('',{status:503}):Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'{}'}]}}]});
  }};
  const reply=await modelReply(env,{gemini_schema:{type:'object'}},[{role:'user',content:'same context'}],{},async e=>events.push(e));
  assert.equal(reply.model,'alternate');assert.equal(routes.length,4);
  assert.equal(routes.filter(url=>url.includes('/primary:')).length,3);
  assert.equal(new Set(bodies).size,1);
  assert.deepEqual(events.at(-1),{kind:'model_fallback',error_code:'MODEL_HTTP_503',from_model:'primary',to_model:'alternate'});
});

test('fallback never hides quota, refusal, invalid output or a second service failure',async()=>{
  for(const status of [429,400,403,503]){
    let calls=0;
    const env={CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:'primary',CMO_LLM_FALLBACK_MODEL:'alternate',GEMINI_API_KEY:'test-key',MODEL_WAIT:async()=>{},MODEL_FETCH:async()=>{calls++;return new Response('',{status});}};
    await assert.rejects(()=>modelReply(env,{gemini_schema:{type:'object'}},[],{}),e=>e.code===`MODEL_HTTP_${status}`&&e.model===(status===503?'alternate':'primary'));
    assert.equal(calls,status===503?4:1);
  }
  let calls=0;
  const env={CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:'primary',CMO_LLM_FALLBACK_MODEL:'alternate',GEMINI_API_KEY:'test-key',MODEL_FETCH:async()=>{calls++;return Response.json({candidates:[{finishReason:'SAFETY'}]});}};
  await assert.rejects(()=>modelReply(env,{gemini_schema:{type:'object'}},[],{}),e=>e.code==='MODEL_REFUSAL');assert.equal(calls,1);
});
