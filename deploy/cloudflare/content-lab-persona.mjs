import {OPENAI_MODEL,OPENAI_REASONING_EFFORT} from './openai-runtime.mjs';
import panel from '../../config/content-lab/persona-panel.json' with {type:'json'};
import {trackingDestination} from './tracking.mjs';
import {personaVector} from './content-evaluation-vector.mjs';

const model=OPENAI_MODEL;
const protocol='sol-persona-v1';
const batchSize=6;
const maxTokens=192;
const metricIds=['opening','link'];
const linkMetrics=['test_link','actual_link'];
const testUrl='https://cmo.example/p';
const metricsFor=spec=>spec.mode==='link_only'?linkMetrics:metricIds;
const channels={blog:'네이버 블로그',threads:'Threads',x:'X',daangn:'당근',detail:'상품 상세페이지'};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};

function requests(db) {
 return {
  one:(sql,...params)=>db.prepare(sql).bind(...params).first(),
  all:async(sql,...params)=>(await db.prepare(sql).bind(...params).all()).results,
  run:(sql,...params)=>db.prepare(sql).bind(...params).run(),
  statement:(sql,...params)=>db.prepare(sql).bind(...params),
 };
}

function publicPost({id,variant,product_name,source_end,snapshot_id,created_at,copy}) {
 return {id,variant,product_name,source_end,snapshot_id,created_at,
  label:(copy?.title||copy?.body||'').split('\n',1)[0].slice(0,110)};
}

async function selection(db,input,resolvePost) {
 const {post_ids,personas,budget_cents,mode='guidelines'}=input;
 const linkOnly=mode==='link_only';
 if(!['guidelines','link_only'].includes(mode)||!Array.isArray(post_ids)||
  (linkOnly?post_ids.length!==1:post_ids.length<2||post_ids.length>5)||
  post_ids.some(id=>typeof id!=='string'||!uuid.test(id))||new Set(post_ids).size!==post_ids.length||
  ![20,100].includes(personas)||!Number.isInteger(budget_cents)||budget_cents<25||budget_cents>300){
  fail(422,linkOnly?'링크 비교는 문안 한 개를 골라주세요.':'문안 2~5개, 페르소나 수, 예산 상한을 확인해주세요.');
 }
 const posts=await Promise.all(post_ids.map(async id=>{
  const row=await db.one("SELECT body FROM content_lab_runs WHERE state='completed' AND id=?",id);
  return row && JSON.parse(row.body);
 }));
 if(posts.some(post=>!post?.copy?.body))fail(422,'저장된 완료 문안만 평가할 수 있어요.');
 posts.sort((a,b)=>a.variant.localeCompare(b.variant));
 const first=posts[0];
 if(posts.some(post=>post.product_id!==first.product_id||post.channel!==first.channel||
  post.snapshot_id!==first.snapshot_id||post.goal!==first.goal||post.audience!==first.audience||
  Boolean(post.use_metrics)!==Boolean(first.use_metrics))){
  fail(422,'같은 상품·채널·수집본·대상 독자·목표·집계 설정으로 생성한 문안을 골라주세요.');
 }
 if(new Set(posts.map(post=>post.variant)).size!==posts.length)fail(422,'지침 버전마다 문안을 하나씩 골라주세요.');
 let linkSpec;
 if(linkOnly){
  const record=await resolvePost(first);
  const actualUrl=trackingDestination(record.product_url);
  if(!actualUrl||!/^\/[a-z0-9_-]+\/products\/\d+$/i.test(new URL(actualUrl).pathname))
   fail(422,'이 문안의 실제 스마트스토어 상품 주소를 확인할 수 없어요.');
  const {title,body,cta,hashtags}=record.copy;
  if(/https?:\/\//i.test([title,body,cta,...(hashtags??[])].join(' ')))
   fail(422,'문안에 주소가 이미 들어 있어요. 주소가 없는 문안을 골라주세요.');
  linkSpec={mode,links:{test_link:testUrl,actual_link:actualUrl}};
 }
 const count=posts.length*personas*metricIds.length;
 return {protocol:linkOnly?'sol-persona-link-v1':protocol,model,personas,count,channel:first.channel,budget_cents,product_name:first.product_name,
  ...linkSpec,
  estimate_micro:count*650,
  posts:posts.map(post=>({...publicPost(post),copy:post.copy}))};
}

export function prompt(spec,index) {
 const post=spec.posts[index%spec.posts.length];
 const questionIndex=Math.floor(index/spec.posts.length);
 const personIndex=Math.floor(questionIndex/metricIds.length), slot=questionIndex%metricIds.length;
 const person=panel[personIndex];
 const linkOnly=spec.mode==='link_only';
 const metric=metricsFor(spec)[linkOnly?(slot+personIndex)%2:slot];
 const opening=metric==='opening', channel=channels[spec.channel];
 const {title,body,cta,hashtags}=post.copy;
 const titleFirst=['blog','daangn','detail'].includes(spec.channel) && title;
 const firstLine=body.trim().split(/(?<=[.!?。？！])\s+|\n/,1)[0];
 const lead=titleFirst||firstLine;
 const url=linkOnly?spec.links[metric]:testUrl;
 const exposure=opening?lead:[title,body,cta,url,...(Array.isArray(hashtags)?[hashtags.join(' ')]:[])].filter(Boolean).join('\n\n');
 const question=opening
  ? `${channel}에서 이 ${titleFirst?'제목을':'첫 문장을'} 보고 게시글을 열어볼 것 같아?`
  : `${channel}에서 이 게시글을 봤어. 상품 링크를 클릭할 것 같아?`;
 const choices=(linkOnly?personIndex:personIndex+slot)%2===0?['click','skip']:['skip','click'];
 const request={model:spec.model,messages:[{role:'user',content:`너는 ${person.age}세 ${person.role}이야. ${question}\n\n${exposure}`}],
  reasoning_effort:OPENAI_REASONING_EFFORT,service_tier:'default',store:false,max_completion_tokens:maxTokens,
  response_format:{type:'json_schema',json_schema:{name:'click_answer',strict:true,schema:{type:'object',
   properties:{decision:{type:'string',enum:choices}},required:['decision'],additionalProperties:false}}}};
 const payload=JSON.stringify(request);
 // A UTF-8 byte bound with message framing headroom and the full output allowance.
 const reserve=Math.ceil((new TextEncoder().encode(payload).length+256)*2.5)+maxTokens*10;
 return {index,post_id:post.id,persona_id:person.id,metric,payload,reserve};
}

export async function vote(job,env) {
 const {index,post_id,persona_id,metric}=job;
 const row={index,post_id,persona_id,metric,decision:null,cost_micro:job.reserve};
 try {
  const send=env.CONTENT_PERSONA_FETCH??globalThis.fetch.bind(globalThis);
  const response=await send('https://api.openai.com/v1/chat/completions',{
   method:'POST',redirect:'manual',signal:AbortSignal.timeout(15000),
   headers:{Authorization:'Bearer '+env.OPENAI_API_KEY,'Content-Type':'application/json'},body:job.payload,
  });
  if(!response.ok){await response.body?.cancel();return {...row,error:'HTTP_'+response.status};}
  const data=await response.json(), {prompt_tokens,completion_tokens}=data.usage??{};
  if(Number.isInteger(prompt_tokens)&&prompt_tokens>=0&&Number.isInteger(completion_tokens)&&completion_tokens>=0){
   row.cost_micro=Math.ceil(prompt_tokens*2.5)+completion_tokens*10;
   row.usage={prompt_tokens,completion_tokens};
  }
  const decision=JSON.parse(data.choices?.[0]?.message?.content??'null')?.decision;
  return ['click','skip'].includes(decision)?{...row,decision}:{...row,error:'INVALID_VOTE'};
 }catch{return {...row,error:'UNCONFIRMED_VOTE'};}
}

function metadata(spec) {
 return {...spec,posts:spec.posts.map(({copy,...post})=>post)};
}

async function testResult(db,row) {
 if(!row)fail(404,'저장된 평가를 찾을 수 없어요.');
 const spec=JSON.parse(row.spec);
 const batches=await db.all('SELECT body FROM content_lab_persona_batches WHERE test_id=? ORDER BY first_idx',row.id);
 const scores=Object.fromEntries(spec.posts.map(post=>[post.id,
  Object.fromEntries(metricsFor(spec).map(metric=>[metric,{yes:0,n:0}]))]));
 const pairs=new Map();
 let settled=0,valid=0;
 for(const batch of batches){
  for(const ballot of JSON.parse(batch.body)){
   settled++;
   if(!ballot.decision)continue;
   valid++;
   const metric=scores[ballot.post_id][ballot.metric];
   metric.n++;
   if(ballot.decision==='click')metric.yes++;
   if(spec.mode==='link_only'){
    const pair=pairs.get(ballot.persona_id)??{};
    pair[ballot.metric]=ballot.decision;
    pairs.set(ballot.persona_id,pair);
   }
  }
 }
 const inFlight=Boolean(row.reserved_micro&&row.lease_until>Date.now());
 const processed=inFlight?settled:row.cursor;
 const next= row.cursor<spec.count?prompt(spec,row.cursor).reserve:0;
 const remaining=row.budget_micro-row.accounted_micro-row.reserved_micro;
 const status=inFlight?'running':row.cursor===spec.count?'completed':
  remaining<next?'budget_reached':'ready';
 const comparison={n:0,actual_only:0,test_only:0};
 for(const pair of pairs.values()){
  if(!pair.test_link||!pair.actual_link)continue;
  comparison.n++;
  if(pair.test_link!==pair.actual_link)comparison[pair.actual_link==='click'?'actual_only':'test_only']++;
 }
 return {...metadata(spec),id:row.id,started_at:row.started_at,scores,valid,processed,status,
  ...(spec.mode!=='link_only'?{evaluation_vectors:Object.fromEntries(Object.entries(scores).map(([id,value])=>[id,personaVector(value)]))}:{}),
  ...(spec.mode==='link_only'?{comparison}:{}),
  failed:processed-valid,accounted_micro:row.accounted_micro+(inFlight?0:row.reserved_micro)};
}

async function step(db,storage,row,env,ctx) {
 if(!row)fail(404,'저장된 평가를 찾을 수 없어요.');
 if(!env.OPENAI_API_KEY)fail(503,'페르소나 평가 모델 연결을 확인해주세요.');
 const now=Date.now();
 const get=()=>db.one('SELECT * FROM content_lab_persona_tests WHERE id=?',row.id);
 const spec=JSON.parse(row.spec);
 if(row.lease_until>now||row.cursor>=spec.count)return testResult(db,row);

 const base=row.cursor, lease=now+45000, jobs=[];
 let reserved=0;
 const remaining=row.budget_micro-row.accounted_micro-row.reserved_micro;
 for(let i=base;i<Math.min(base+batchSize,spec.count);i++){
  const job=prompt(spec,i);
  if(reserved+job.reserve>remaining)break;
  reserved+=job.reserve;
  jobs.push(job);
 }
 if(!jobs.length)return testResult(db,row);

 // Advancing the cursor at reservation time means an interrupted request cannot be sent twice.
 const claimed=await db.run(`UPDATE content_lab_persona_tests
  SET cursor=?,lease_until=?,accounted_micro=accounted_micro+reserved_micro,reserved_micro=?
  WHERE id=? AND cursor=? AND lease_until<=? AND accounted_micro+reserved_micro+?<=budget_micro`,
  base+jobs.length,lease,reserved,row.id,base,now,reserved);
 if(!claimed.meta.changes)return testResult(db,await get());

 const work=(async()=>{
  const votes=await Promise.all(jobs.map(job=>vote(job,env)));
  await storage.batch([
   db.statement(`INSERT INTO content_lab_persona_batches (test_id,first_idx,body)
    SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM content_lab_persona_tests WHERE id=? AND lease_until=?)`,
    row.id,base,JSON.stringify(votes),row.id,lease),
   db.statement(`UPDATE content_lab_persona_tests SET reserved_micro=0,lease_until=0,accounted_micro=accounted_micro+?
    WHERE id=? AND lease_until=?`,votes.reduce((sum,item)=>sum+item.cost_micro,0),row.id,lease),
  ]);
 })();
 ctx?.waitUntil(work.catch(()=>{}));
 await work;
 return testResult(db,await get());
}

export async function contentPersona(route,request,env,ctx,resolvePost) {
 if(!env.WORKBENCH_RUNS)fail(503,'콘텐츠 실행 기록 저장소를 확인해주세요.');
 const db=requests(env.WORKBENCH_RUNS), url=new URL(request.url);
 if(request.method==='GET'){
  if(route==='posts'){
   const product=url.searchParams.get('product_id'),channel=url.searchParams.get('channel');
   if(!/^\d{1,30}$/.test(product??'')||!Object.hasOwn(channels,channel))fail(422,'상품과 채널을 선택해주세요.');
   const rows=await db.all(`SELECT body FROM content_lab_runs WHERE state='completed'
    AND json_extract(body,'$.product_id')=? AND json_extract(body,'$.channel')=? ORDER BY started_at DESC LIMIT 40`,product,channel);
   return {items:rows.map(row=>publicPost(JSON.parse(row.body))),ready:Boolean(env.OPENAI_API_KEY)};
  }
  if(route==='tests'){
   const rows=await db.all('SELECT id,started_at,spec FROM content_lab_persona_tests ORDER BY started_at DESC LIMIT 20');
   return {items:rows.map(row=>({...metadata(JSON.parse(row.spec)),id:row.id,started_at:row.started_at}))};
  }
  const id=route.split('/')[1];
  if(route.startsWith('tests/')&&uuid.test(id)&&route==='tests/'+id)
   return testResult(db,await db.one('SELECT * FROM content_lab_persona_tests WHERE id=?',id));
 }
 if(request.method==='POST'&&['quote','start','step'].includes(route)){
  const raw=await request.text();
  if(raw.length>1024)fail(413,'평가 요청이 너무 길어요.');
  let input;
  try{input=JSON.parse(raw);}catch{fail(400,'평가 요청을 확인해주세요.');}
  if(!input||Array.isArray(input)||typeof input!=='object')fail(400,'평가 요청을 확인해주세요.');
  if(route==='quote')return metadata(await selection(db,input,resolvePost));
  if(typeof input.id!=='string'||!uuid.test(input.id))fail(422,'평가 번호를 확인해주세요.');
  const get=()=>db.one('SELECT * FROM content_lab_persona_tests WHERE id=?',input.id);
  if(route==='step')return step(db,env.WORKBENCH_RUNS,await get(),env,ctx);
  if(!env.OPENAI_API_KEY)fail(503,'페르소나 평가 모델 연결을 확인해주세요.');
  const spec=await selection(db,input,resolvePost);
  await db.run(`INSERT OR IGNORE INTO content_lab_persona_tests (id,started_at,spec,budget_micro)
   VALUES (?,?,?,?)`,input.id,new Date().toISOString(),JSON.stringify(spec),spec.budget_cents*10000);
  const row=await get();
  if(row.spec!==JSON.stringify(spec))fail(409,'같은 평가 번호에 조건이 달라요.');
  return testResult(db,row);
 }
 fail(404,'페르소나 평가 경로를 확인해주세요.');
}
