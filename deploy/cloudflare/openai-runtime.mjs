import runtime from '../../config/openai-runtime.v1.json' with {type:'json'};

export const OPENAI_MODEL = runtime.model;
export const OPENAI_REASONING_EFFORT = runtime.reasoning_effort;
export function openAIRuntime(env) {
  return {...env, CMO_LLM_PROVIDER:'openai', CMO_LLM_MODEL:OPENAI_MODEL,
    CMO_OPENAI_REASONING_EFFORT:OPENAI_REASONING_EFFORT,
    CMO_REVIEW_PROVIDER:'openai', CMO_REVIEW_MODEL:OPENAI_MODEL,
    CMO_REVIEW_REASONING_EFFORT:OPENAI_REASONING_EFFORT};
}
