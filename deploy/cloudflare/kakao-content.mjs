const CONTENT_TIMEOUT_MS = 10 * 60_000;
export const contentChannels = new Map([
  ['blog', '네이버 블로그'], ['threads', 'Threads'], ['x', 'X'], ['daangn', '당근 소식'],
]);
const jobIdPattern = /^[a-f0-9-]{36}$/;
const selectJob = 'SELECT * FROM kakao_content_jobs WHERE id=?';
const CALLBACK_LIFETIME_MS = 5 * 60_000;

export function kakaoDraftCallback(payload, now = Date.now()) {
  const request = payload?.userRequest;
  if (request?.params?.surface === 'BuilderBotTest' || typeof request?.callbackUrl !== 'string') return null;
  if (!safeCallbackUrl(request.callbackUrl, payload.bot?.id)) return null;
  return {url: request.callbackUrl, expiresAt: now + CALLBACK_LIFETIME_MS};
}

function safeCallbackUrl(value, botId) {
  if (!/^[a-zA-Z0-9]+$/.test(botId || '') || typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    return url.origin === 'https://bot-api.kakao.com' && !url.username && !url.password && !url.hash &&
      url.pathname.startsWith('/v1/bots/' + botId + '/');
  } catch {
    return false;
  }
}

export async function postDraftCallback(callback, botId, response, fetcher = fetch) {
  if (!safeCallbackUrl(callback?.url, botId) || !Number.isFinite(callback.expiresAt) ||
      callback.expiresAt <= Date.now()) return false;
  const result = await fetcher(callback.url, {
    method: 'POST',
    redirect: 'error',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(response),
    signal: AbortSignal.timeout(5000),
  });
  if (!result.ok) {
    await result.body?.cancel();
    return false;
  }
  return (await result.json()).status === 'SUCCESS';
}

export function contentBody(job) {
  return {
    target_type: 'product',
    product_id: job.product_id,
    brief: {channel: job.channel, goal: 'introduce'},
    idempotency_key: 'kakao-content-' + job.id,
  };
}

export function draftText(result) {
  return [result.title, result.body, result.hashtags?.join(' ')].filter(Boolean).join('\n\n');
}

export function draftPages(text) {
  const pages = [];
  let points = [...text];
  while (points.length > 900) {
    let split = points.slice(0, 900).findLastIndex(char => /\s/u.test(char));
    if (split <= 0) split = 900;
    pages.push(points.slice(0, split).join('').trim());
    points = points.slice(split);
  }
  const tail = points.join('').trim();
  if (tail) pages.push(tail);
  return pages;
}

function expired(job) {
  return ['queued', 'running'].includes(job.status) && Date.now() - Date.parse(job.created_at) > CONTENT_TIMEOUT_MS;
}

export function kakaoDrafts(db, queue, actor, callback) {
  const find = async id => {
    if (id === undefined) return db.prepare('SELECT * FROM kakao_content_jobs WHERE actor_hash=? ORDER BY rowid DESC LIMIT 1').bind(actor).first();
    return jobIdPattern.test(id ?? '') ? db.prepare(selectJob+' AND actor_hash=?').bind(id,actor).first() : null;
  };
  return {
    canSend: Boolean(callback && queue),
    async start(selection) {
      if (!queue || !callback) return null;
      const existing = await find(selection.id);
      if (existing) return expired(existing)?{...existing,status:'failed'}:existing;
      const now = Date.now(), cutoff = new Date(now - CONTENT_TIMEOUT_MS).toISOString();
      const insert = await db.prepare(`
        INSERT INTO kakao_content_jobs(id,actor_hash,product_id,channel,created_at,status)
        SELECT ?,?,?,?,?,'queued'
        WHERE NOT EXISTS (
          SELECT 1 FROM kakao_content_jobs
          WHERE actor_hash=? AND status IN ('queued','running') AND created_at>?
        ) ON CONFLICT(id) DO NOTHING
      `).bind(selection.id, actor, selection.product_id, selection.channel, new Date(now).toISOString(), actor, cutoff).run();
      if (!insert.meta?.changes) return find();
      try {
        await queue.send({id: selection.id, callback}, {delaySeconds: 5});
      } catch {
        await db.prepare("UPDATE kakao_content_jobs SET status='failed' WHERE id=? AND status='queued'").bind(selection.id).run();
      }
      const job = await find(selection.id);
      return {...job, callbackScheduled: job?.status === 'queued'};
    },
    async get(id) {
      const job = await find(id);
      return job && expired(job) ? {...job, status: 'failed'} : job;
    },
  };
}

export async function runKakaoDraft(db, id, generate) {
  if (!jobIdPattern.test(id ?? '')) return;
  const job = await db.prepare(selectJob).bind(id).first();
  if (!job || job.status !== 'queued') return;
  const isExpired = expired(job);
  const claim = await db.prepare('UPDATE kakao_content_jobs SET status=? WHERE id=? AND status=?')
    .bind(isExpired ? 'failed' : 'running', id, 'queued').run();
  if (!claim.meta?.changes || isExpired) return;
  let status = 'failed', output = null;
  try {
    const generated = await generate(job);
    if (generated.status === 'completed' && typeof generated.result?.body === 'string' && generated.result.body.trim()) {
      const {title,body,hashtags} = generated.result;
      output = JSON.stringify({result:{title,body,hashtags},sample:generated.sample===true});
      status = 'done';
    }
  } catch (error) {
    console.error('KAKAO_CONTENT_FAILED', error.name);
  }
  await db.prepare("UPDATE kakao_content_jobs SET status=?,output=? WHERE id=? AND status='running'")
    .bind(status, output, id).run();
  return {...job, status, output};
}

export async function generateKakaoContent(job, env) {
  if (env.KAKAO_DEV_PILOT === '1') {
    if (env.KAKAO_DEV_CONTENT_SAMPLE !== '1' || env.DB || env.CONTENT_API) throw Error('Development content isolation');
    const product=devDecisionOverview().qa_products.find(p=>p.product_id===job.product_id);
    if(!product||!contentChannels.has(job.channel))throw Error('Unknown development product');
    const input={
      target_type:'product',
      facts:{product_name:product.name,store_name:'크모 개발용',sale_status:product.sale_status},
      brief:{...contentBody(job).brief,verified_offer:'',landing_url:''},
      brand_style:{},visual_notes:null,source_notes:['가상의 상품명으로 채널 형식과 작성 흐름을 시험합니다.'],
    };
    const modelEnv={...env,CMO_LLM_PROVIDER:'openai',CMO_LLM_MODEL:'gpt-5-mini',CMO_LLM_MAX_OUTPUT_TOKENS:'2048'};
    const response=await modelReply(modelEnv,{provider_schema:providerSchema(schema,input)},contentMessages(input,policy),input);
    const result=JSON.parse(response.text);
    return {status:checkContent(result,input,policy).status==='passed'?'completed':'validation_failed',sample:true,result};
  }
  if (!env.CONTENT_API) throw Error('Missing content service');
  const response = await env.CONTENT_API.fetch('https://cmo-internal/content/pilot/generations', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(contentBody(job)),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('Content service failed');
  }
  return response.json();
}
import {contentMessages,checkContent,providerSchema} from './content.mjs';
import {modelReply} from './model.mjs';
import {devDecisionOverview} from './kakao-dev-data.mjs';
import schema from './.cloud-data/content-schema.json' with {type:'json'};
import policy from '../../config/content.v1.json' with {type:'json'};
