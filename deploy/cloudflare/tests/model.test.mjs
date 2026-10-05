import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReply, ModelError, modelReply } from '../model.mjs';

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
