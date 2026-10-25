import { mockReply } from './core.mjs';
import {decisionSchema} from './decision-schema.mjs';
import {isCmo} from './cmo-strategy.mjs';
import {canReadOnlyAdReview} from './decision-readiness.mjs';
export function decisionEnv(env,context,policy=null){
 if(isCmo(policy)&&env.CMO_LLM_PROVIDER==='openai')return {...env,CMO_REVIEW_PROVIDER:env.CMO_CMO_REVIEW_PROVIDER||'openai',CMO_REVIEW_MODEL:env.CMO_CMO_REVIEW_MODEL||env.CMO_LLM_MODEL,CMO_REVIEW_REASONING_EFFORT:env.CMO_CMO_REVIEW_REASONING_EFFORT||'low'};
 if(isCmo(policy)||env.CMO_LLM_PROVIDER!=='openai'||!env.CMO_AD_REASONING_EFFORT||!canReadOnlyAdReview(context))return env;
 return {...env,CMO_OPENAI_REASONING_EFFORT:env.CMO_AD_REASONING_EFFORT,
  CMO_REVIEW_PROVIDER:env.CMO_AD_REVIEW_PROVIDER||env.CMO_REVIEW_PROVIDER,
  CMO_REVIEW_MODEL:env.CMO_AD_REVIEW_MODEL||env.CMO_REVIEW_MODEL,
  CMO_REVIEW_REASONING_EFFORT:env.CMO_AD_REVIEW_REASONING_EFFORT||env.CMO_REVIEW_REASONING_EFFORT};
}

const emptyUsage = () => ({input_tokens: null, output_tokens: null, cached_input_tokens: null});
export class ModelError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code;
    this.usage = details.usage ?? emptyUsage();
    this.raw_output = details.raw_output ?? null;
    this.response_id = details.response_id ?? null;
    this.model = details.model ?? null;
    this.provider_error = details.provider_error ?? null;
    this.finish_reason = details.finish_reason ?? null;
  }
}
export function workloadEnv(env, role) {
  const prefix='CMO_'+role.toUpperCase()+'_';
  if(!env[prefix+'PROVIDER']&&!env[prefix+'MODEL'])return env;
  return {...env,CMO_LLM_PROVIDER:env[prefix+'PROVIDER']||env.CMO_LLM_PROVIDER,
    CMO_LLM_MODEL:env[prefix+'MODEL']||env.CMO_LLM_MODEL,
    CMO_OPENAI_REASONING_EFFORT:env[prefix+'REASONING_EFFORT']||env.CMO_OPENAI_REASONING_EFFORT,
    CMO_LLM_FALLBACK_MODEL:env[prefix+'FALLBACK_MODEL'],
    CMO_LLM_MAX_OUTPUT_TOKENS:env[prefix+'MAX_OUTPUT_TOKENS']};
}
export function reviewEnv(env) {
  if(env.CMO_REVIEW_PROVIDER||env.CMO_REVIEW_MODEL)return workloadEnv(env,'review');
  if(env.CMO_LLM_PROVIDER!=='openai')return env;
  return {...env,CMO_OPENAI_REASONING_EFFORT:env.CMO_REVIEW_REASONING_EFFORT||'low',
    CMO_LLM_MAX_OUTPUT_TOKENS:env.CMO_REVIEW_MAX_OUTPUT_TOKENS||'4096'};
}
export function modelConfig(env, data) {
  const provider = env.CMO_LLM_PROVIDER || 'mock';
  const model = provider === 'mock' ? 'fixture-decision-v1' : (env.CMO_LLM_MODEL || (provider==='openai'?env.CMO_OPENAI_MODEL:data.gemini_default_model));
  const fallback_model = provider === 'gemini' && env.CMO_LLM_FALLBACK_MODEL && env.CMO_LLM_FALLBACK_MODEL !== model ? env.CMO_LLM_FALLBACK_MODEL : null;
  const keyReady=provider==='gemini'?!!env.GEMINI_API_KEY:provider==='openai'?!!env.OPENAI_API_KEY:false;
  return {provider, model, fallback_model, ready: provider === 'mock' || (keyReady && !!model && /^[a-zA-Z0-9._-]+$/.test(model) && (!fallback_model || /^[a-zA-Z0-9._-]+$/.test(fallback_model)))};
}
function outputLimit(env={}) {
  const n=Number(env.CMO_LLM_MAX_OUTPUT_TOKENS||4096);
  if(!Number.isInteger(n)||n<1024||n>16384)throw new ModelError('MODEL_ADAPTER_ERROR');
  return n;
}
export function requestBody(messages, schema, env={}) {
  return {
    systemInstruction: {parts: [{text: messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n')}]},
    contents: messages.filter(m => m.role !== 'system').map(m => {
      if (!['user', 'assistant'].includes(m.role)) throw new ModelError('MODEL_ADAPTER_ERROR');
      return {role: m.role === 'assistant' ? 'model' : 'user', parts: m.parts || [{text: m.content}]};
    }),
    generationConfig: {maxOutputTokens: outputLimit(env), responseFormat: {text: {mimeType: 'APPLICATION_JSON', schema}}},
  };
}
export async function providerError(response, apiKey) {
  // Keep only the diagnostic fields, never response headers or echoed requests.
  try {
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks = []; let size = 0;
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16000) {await reader.cancel(); return null;}
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) {bytes.set(chunk, offset); offset += chunk.byteLength;}
    const error = JSON.parse(new TextDecoder().decode(bytes))?.error;
    if (!error || typeof error.message !== 'string') return null;
    let message = error.message;
    if (apiKey) message = message.replaceAll(apiKey, '[redacted]');
    message = message.replace(/AIza[\w-]{20,}|sk-[\w-]{10,}/g, '[redacted]').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 1500);
    return {http_status: response.status, status: typeof error.status === 'string' && /^[A-Z_]{1,80}$/.test(error.status) ? error.status : null, message};
  } catch {return null;}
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
export async function modelReply(env, data, messages, context, onRetry = async () => {}) {
  const config = modelConfig(env, data);
  if (config.provider === 'mock') return {text: mockReply(context), usage: emptyUsage(), response_id: null};
  if (!config.ready) throw new ModelError('MODEL_NOT_CONFIGURED');
  if(config.provider==='openai')return openAIReply(env,{...data,provider_schema:decisionSchema(data.provider_schema||data.schema||data.gemini_schema,context,data.output_policy)},messages,config);
  let response, selectedModel = config.model;
  const send = env.MODEL_FETCH || globalThis.fetch.bind(globalThis);
  const wait = env.MODEL_WAIT || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const deadline = Date.now() + 60000;
  const body = JSON.stringify(requestBody(messages, decisionSchema(data.gemini_schema,context,data.output_policy),env));
  for (let retry = 0; retry <= 3; retry++) {
    try {
      response = await send(`https://generativelanguage.googleapis.com/v1beta/models/${selectedModel}:generateContent`, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(Math.max(1, Math.min(45000, deadline - Date.now()))),
        headers: {'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY}, body,
      });
    } catch (error) {
      throw new ModelError(['TimeoutError','AbortError'].includes(error.name) ? 'MODEL_TIMEOUT' : 'MODEL_NETWORK_ERROR', {model:selectedModel});
    }
    if (retry === 2 && response.status === 503 && config.fallback_model && Date.now() < deadline) {
      await onRetry({kind:'model_fallback',error_code:'MODEL_HTTP_503',from_model:selectedModel,to_model:config.fallback_model});
      await response.body?.cancel();
      selectedModel = config.fallback_model;
      continue;
    }
    if (![502, 503, 504].includes(response.status) || retry >= 2) break;
    const delay = 2000 * 2 ** retry + Math.floor(Math.random() * 500);
    if (Date.now() + delay >= deadline) break;
    await onRetry({retry: retry + 1, model:selectedModel, error_code: 'MODEL_HTTP_' + response.status, delay_ms: delay});
    await response.body?.cancel();
    await wait(delay);
  }
  if (!response.ok) throw new ModelError('MODEL_HTTP_' + response.status,{
    model:selectedModel, provider_error: await providerError(response, env.GEMINI_API_KEY),
  });
  let raw;
  try {
    raw = await response.text();
    if (new TextEncoder().encode(raw).length > 250000) throw new Error();
    return {...parseReply(JSON.parse(raw)),model:selectedModel};
  } catch (error) {
    if (error instanceof ModelError) {error.model = selectedModel; throw error;}
    throw new ModelError('MODEL_INVALID_RESPONSE',{model:selectedModel});
  }
}

// Adapt the transport schema only; local semantic and factual checks remain authoritative.
export function openAISchema(schema) {
  const allowed=new Set(['type','description','enum','anyOf','$ref','minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf','minItems','maxItems','format']);
  function convert(node){
    if(!node||typeof node!=='object'||Array.isArray(node))throw new ModelError('MODEL_ADAPTER_ERROR');
    const out={};
    for(const [key,value] of Object.entries(node)){
      if(key==='properties'||key==='$defs')out[key]=Object.fromEntries(Object.entries(value).map(([k,v])=>[k,convert(v)]));
      else if(key==='items')out.items=convert(value);
      else if(key==='const')out.enum=[value];
      else if(key==='anyOf'||key==='oneOf')out.anyOf=value.map(convert);
      else if(allowed.has(key))out[key]=value;
    }
    if(out.properties){
      const required=new Set(node.required||[]);
      for(const k of Object.keys(out.properties))if(!required.has(k))out.properties[k]={anyOf:[out.properties[k],{type:'null'}]};
      out.type='object';out.required=Object.keys(out.properties);out.additionalProperties=false;
    }
    return out;
  }
  const result=convert(schema);
  if(result.type!=='object'||!result.properties)throw new ModelError('MODEL_ADAPTER_ERROR');
  return result;
}
export function openAIRequest(messages,schema,model,env={}) {
  const input=messages.map(m=>{
    if(!['system','user','assistant'].includes(m.role))throw new ModelError('MODEL_ADAPTER_ERROR');
    if(!m.parts)return {role:m.role,content:m.content};
    return {role:m.role,content:m.parts.map(p=>{
      if(typeof p.text==='string')return {type:'input_text',text:p.text};
      if(p.inlineData?.data&&/^image\/(png|jpeg|webp)$/.test(p.inlineData.mimeType))return {type:'input_image',image_url:`data:${p.inlineData.mimeType};base64,${p.inlineData.data}`};
      throw new ModelError('MODEL_ADAPTER_ERROR');
    })};
  });
  const body={model,input,store:false,max_output_tokens:outputLimit(env),text:{format:{type:'json_schema',name:'cmo_output',strict:true,schema:openAISchema(schema)}}};
  if(env.CMO_OPENAI_REASONING_EFFORT)body.reasoning={effort:env.CMO_OPENAI_REASONING_EFFORT};
  return body;
}
export function parseOpenAIReply(data) {
  if(!data||typeof data!=='object'||Array.isArray(data))throw new ModelError('MODEL_INVALID_RESPONSE');
  const raw=data.usage||{},usage={input_tokens:token(raw.input_tokens),output_tokens:token(raw.output_tokens),cached_input_tokens:token(raw.input_tokens_details?.cached_tokens)};
  const response_id=typeof data.id==='string'&&/^resp_[\w-]{1,200}$/.test(data.id)?data.id:null;
  const parts=(data.output||[]).filter(i=>i.type==='message').flatMap(i=>i.content||[]);
  const text=parts.filter(p=>p.type==='output_text'&&typeof p.text==='string').map(p=>p.text).join('');
  if(parts.some(p=>p.type==='refusal'))throw new ModelError('MODEL_REFUSAL',{usage,response_id});
  if(data.status!=='completed')throw new ModelError('MODEL_INCOMPLETE',{usage,response_id,raw_output:text.slice(0,100000)||null,finish_reason:typeof data.incomplete_details?.reason==='string'?data.incomplete_details.reason:null});
  if(!text)throw new ModelError('MODEL_EMPTY_OUTPUT',{usage,response_id});
  if(text.length>100000)throw new ModelError('MODEL_INVALID_RESPONSE',{usage,response_id});
  return {text,usage,response_id};
}
async function openAIReply(env,data,messages,config) {
  const send=env.MODEL_FETCH||globalThis.fetch.bind(globalThis);
  const body=openAIRequest(messages,data.provider_schema||data.schema||data.gemini_schema,config.model,env);
  let response;
  try{response=await send('https://api.openai.com/v1/responses',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(60000),headers:{'Content-Type':'application/json',Authorization:'Bearer '+env.OPENAI_API_KEY},body:JSON.stringify(body)});}
  catch(e){throw new ModelError(['TimeoutError','AbortError'].includes(e.name)?'MODEL_TIMEOUT':'MODEL_NETWORK_ERROR',{model:config.model});}
  if(!response.ok)throw new ModelError('MODEL_HTTP_'+response.status,{model:config.model,provider_error:await providerError(response,env.OPENAI_API_KEY)});
  try{const raw=await response.text();if(new TextEncoder().encode(raw).length>250000)throw Error();return {...parseOpenAIReply(JSON.parse(raw)),model:config.model};}
  catch(e){if(e instanceof ModelError){e.model=config.model;throw e;}throw new ModelError('MODEL_INVALID_RESPONSE',{model:config.model});}
}
