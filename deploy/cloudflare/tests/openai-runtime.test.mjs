import test from 'node:test';
import assert from 'node:assert/strict';
import {OPENAI_MODEL,OPENAI_REASONING_EFFORT,openAIRuntime} from '../openai-runtime.mjs';
import {MODELS,modelRequest} from '../mvp-v2-compare.mjs';

test('one Sol policy applies to writing and independent review without changing credentials or limits',()=>{
  const original={OPENAI_API_KEY:'test',CMO_LLM_MODEL:'gpt-5-mini',CMO_REVIEW_MODEL:'legacy',CMO_LLM_MAX_OUTPUT_TOKENS:'2048'};
  const next=openAIRuntime(original);
  assert.equal(OPENAI_MODEL,'gpt-6.1-sol');
  assert.equal(OPENAI_REASONING_EFFORT,'low');
  assert.equal(next.CMO_LLM_MODEL,OPENAI_MODEL);
  assert.equal(next.CMO_REVIEW_MODEL,OPENAI_MODEL);
  assert.equal(next.CMO_REVIEW_PROVIDER,'openai');
  assert.equal(next.CMO_OPENAI_REASONING_EFFORT,'low');
  assert.equal(next.OPENAI_API_KEY,original.OPENAI_API_KEY);
  assert.equal(next.CMO_LLM_MAX_OUTPUT_TOKENS,'2048');
  assert.equal(original.CMO_LLM_MODEL,'gpt-5-mini');
});

test('GPT candidate comparison shares Sol policy while preserving the Jev route',()=>{
  const request=modelRequest('gpt',{candidates:[{id:'AD05'},{id:'OB03'}]});
  assert.equal(request.model,OPENAI_MODEL);
  assert.equal(request.reasoning.effort,'low');
  assert.equal(request.store,false);
  assert.equal(MODELS.jev,'jev-1.13');
});
