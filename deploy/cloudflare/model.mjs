import { mockReply } from './core.mjs';

const emptyUsage = () => ({input_tokens: null, output_tokens: null, cached_input_tokens: null});
export class ModelError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code;
    this.usage = details.usage ?? emptyUsage();
    this.raw_output = details.raw_output ?? null;
    this.response_id = details.response_id ?? null;
  }
}
export function modelConfig(env, data) {
  const provider = env.CMO_LLM_PROVIDER || 'mock';
  const model = provider === 'mock' ? 'fixture-decision-v1' : (env.CMO_LLM_MODEL || data.gemini_default_model);
  return {provider, model, ready: provider === 'mock' || (provider === 'gemini' && !!env.GEMINI_API_KEY && /^[a-zA-Z0-9._-]+$/.test(model))};
}
export function requestBody(messages, schema) {
  return {
    systemInstruction: {parts: [{text: messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n')}]},
    contents: messages.filter(m => m.role !== 'system').map(m => {
      if (!['user', 'assistant'].includes(m.role)) throw new ModelError('MODEL_ADAPTER_ERROR');
      return {role: m.role === 'assistant' ? 'model' : 'user', parts: [{text: m.content}]};
    }),
    generationConfig: {maxOutputTokens: 4096, responseFormat: {text: {mimeType: 'APPLICATION_JSON', schema}}},
  };
}
function token(value) {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 0) throw new ModelError('MODEL_INVALID_RESPONSE');
  return value;
}
export function parseReply(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ModelError('MODEL_INVALID_RESPONSE');
  const metadata = data.usageMetadata || {};
  const output = token(metadata.candidatesTokenCount), thoughts = token(metadata.thoughtsTokenCount);
  const usage = {input_tokens: token(metadata.promptTokenCount), output_tokens: output == null ? null : output + (thoughts || 0), cached_input_tokens: token(metadata.cachedContentTokenCount)};
  const response_id = typeof data.responseId === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(data.responseId) ? data.responseId : null;
  const candidate = data.candidates?.[0] || {};
  const parts = candidate.content?.parts || [];
  if (!Array.isArray(parts)) throw new ModelError('MODEL_INVALID_RESPONSE');
  const text = parts.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('');
  const details = {usage, response_id, raw_output: text.slice(0, 100000) || null};
  if (data.promptFeedback?.blockReason || ['SAFETY','RECITATION','BLOCKLIST','PROHIBITED_CONTENT','SPII'].includes(candidate.finishReason)) throw new ModelError('MODEL_REFUSAL', {usage, response_id});
  if (candidate.finishReason !== 'STOP') throw new ModelError('MODEL_INCOMPLETE', details);
  if (!text) throw new ModelError('MODEL_EMPTY_OUTPUT', {usage, response_id});
  if (text.length > 100000) throw new ModelError('MODEL_INVALID_RESPONSE', {usage, response_id});
  return {text, usage, response_id};
}
export async function modelReply(env, data, messages, context) {
  const config = modelConfig(env, data);
  if (config.provider === 'mock') return {text: mockReply(context), usage: emptyUsage(), response_id: null};
  if (!config.ready) throw new ModelError('MODEL_NOT_CONFIGURED');
  let response;
  try {
    const send = env.MODEL_FETCH || globalThis.fetch.bind(globalThis);
    response = await send(`https://generativelanguage.googleapis.com/v1beta/models/${config.model}:generateContent`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(45000),
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY},
      body: JSON.stringify(requestBody(messages, data.gemini_schema)),
    });
  } catch (error) {
    throw new ModelError(['TimeoutError','AbortError'].includes(error.name) ? 'MODEL_TIMEOUT' : 'MODEL_NETWORK_ERROR');
  }
  if (!response.ok) throw new ModelError('MODEL_HTTP_' + response.status);
  let raw;
  try {
    raw = await response.text();
    if (new TextEncoder().encode(raw).length > 250000) throw new Error();
    return parseReply(JSON.parse(raw));
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError('MODEL_INVALID_RESPONSE');
  }
}
