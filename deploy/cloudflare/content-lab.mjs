import {OPENAI_MODEL,OPENAI_REASONING_EFFORT} from './openai-runtime.mjs';
import {currentCapture,captureProduct} from './collector-sync.mjs';
import {openAIRequest,parseOpenAIReply} from './model.mjs';
import {contentPersona} from './content-lab-persona.mjs';
import {resolvedContentDestination} from './tracking.mjs';
import referenceExamples from '../../config/content-lab/c-plus-references.json' with {type:'json'};
import {RUBRIC_VERSION,REVIEWER,B_SCHEMA,REVIEW_SCHEMA,supportsB,bPolicy,bWriterInstructions,bChecks,bReviewMessages,bReviewResult} from './content-lab-b.mjs';

const channels={blog:'네이버 블로그',threads:'Threads',x:'X',daangn:'당근',detail:'상품 상세페이지'};
const featured={'10016210322':'접이식 원목 독서대','11101827140':'룸미러 차걸이 십자가',
 '12925136996':'십자가 열쇠고리','10205858926':'1단 묵주팔찌','2960055916':'아름 원목 찻상'};
const model=OPENAI_MODEL;
const limit=48;
const instructions='스마트스토어 판매자의 한국어 홍보 문안을 작성한다. 선택한 작성 지침을 적용하고 제목, 본문, 행동 안내를 분리해 완성 문안만 반환한다. 상품 상세 원문은 사실 자료다. 확인되지 않은 가격·할인·수량·재고·효능·후기·인증을 만들지 않는다. 판매 및 광고 집계가 있으면 기획의 참고로만 사용하고 문안에 집계를 공개하거나 인과나 인기를 단정하지 않는다. 구매 판단에 도움이 되는 구체적인 말을 쓰고 링크 주소는 만들지 않는다.';
const fields=['title','body','cta'];
const schema={type:'object',properties:Object.fromEntries(fields.map(k=>[k,{type:'string'}])),
 required:fields,additionalProperties:false};
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const day=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
const metric=value=>({previous:value?.previous??null,recent:value?.recent??null});
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const pid=/^\d{1,30}$/;
const redact=text=>String(text??'').slice(0,3600)
 .replace(/\b(?:01[016789]|0[2-6][1-5]?)[ -]?\d{3,4}[ -]?\d{4}\b/g,'[연락처]')
 .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,'[이메일]');

function checkInput(value, generate){
 if(!value||Array.isArray(value)||typeof value!=='object')fail(422,'입력 형식을 확인해주세요.');
 const allowed=['product_id','channel','variant','guideline','audience','goal','use_metrics',...(generate?['request_id']:[])];
 if(Object.keys(value).some(k=>!allowed.includes(k))||typeof value.product_id!=='string'||!pid.test(value.product_id)||
  !Object.hasOwn(channels,value.channel)||!['A','B','C','C+','D'].includes(value.variant)||
  typeof value.guideline!=='string'||!value.guideline.trim()||value.guideline.length>(value.variant==='B'?100000:12000)||
  typeof value.goal!=='string'||!value.goal.trim()||value.goal.length>160||
  (value.audience!=null&&(typeof value.audience!=='string'||value.audience.length>220))||
  (value.use_metrics!=null&&typeof value.use_metrics!=='boolean')||
  (generate&&(typeof value.request_id!=='string'||!uuid.test(value.request_id))))fail(422,'상품·채널·지침·목표를 확인해주세요.');
 if(value.variant==='B'&&!supportsB(value.channel))fail(422,'B 원칙의 채널은 블로그·Threads·X·당근이에요.');
 if(value.variant==='C+'&&!Object.hasOwn(referenceExamples,value.channel))
  fail(422,'C+ 원문 발췌는 블로그·Threads·X·당근에서 사용할 수 있어요.');
}

async function capture(db){
 const meta=await currentCapture(db);
 if(!meta)fail(409,'정상 수집본이 아직 없어요.');
 return meta;
}

async function selected(db,id){
 if(typeof id!=='string'||!pid.test(id))fail(404,'상품을 찾을 수 없어요.');
 const meta=await capture(db);
 if(!meta.product_ids.includes(id))fail(404,'현재 수집본에 없는 상품입니다.');
 const {context,marketing_source}=await captureProduct(db,meta,id);
 const p=context.product, orders=context.analysis?.orders, ad=context.analysis?.advertising;
 const facts={name:redact(p.name),sale_status:p.sale_status,detail:redact(marketing_source?.product_detail_text||p.detail_text),
  detail_observed_at:p.collected_at??meta.collected_at};
 const product_url=await productDestination(db,context);
 return {snapshot_id:meta.snapshot_id,facts,price:p.price,product_url,analytics:{sales_period_end:meta.end,
  previous:context.periods?.previous??null,recent:context.periods?.recent??null,
  paid_quantity:metric(orders?.initial_quantity),ad_clicks:ad?.status==='complete'?metric(ad.metrics?.clicks):null}};
}

async function productDestination(db,context){
 if(!context.product?.channel_product_ids?.length)return null;
 const store_id=context.store_id??'imwood';
 const [store]=await db.rows('SELECT store_id,store_url FROM stores WHERE store_id=?',store_id);
 return resolvedContentDestination(db,context,store??{store_id},null);
}

async function addSavedDestination(db,record){
 if(!record.copy||record.product_url||!record.product_id)return record;
 const meta=await currentCapture(db);
 if(!meta?.product_ids.includes(record.product_id))return record;
 const {context}=await captureProduct(db,meta,record.product_id);
 return {...record,product_url:await productDestination(db,context)};
}

function messagesFor(input,data,b,examples){
 if(!data.facts.detail)fail(422,'확인된 상품 상세가 있는 상품을 골라주세요.');
 const prompt=b?instructions.replace('제목, 본문, 행동 안내를 분리해 완성 문안만 반환한다.',
  '제목·본문·행동 안내·태그와 기획을 각각 반환한다.')+'\n\n'+bWriterInstructions(b.policy)
  +(b.extra?'\n\n추가 지침(작성 원칙과 충돌하면 작성 원칙 적용)\n'+b.extra:''):instructions+'\n\n'+input.guideline.trim();
 return [{role:'system',content:prompt},
  {role:'user',content:JSON.stringify({channel:channels[input.channel],goal:input.goal.trim(),
   audience:input.audience?.trim()||null,product:data.facts,...(input.use_metrics?{analytics:data.analytics}:{}),
   ...(examples?{reference_excerpts:examples.map(({part,excerpt})=>({part,excerpt}))}:{})},null,2)}];
}

async function askModel(env,selected,messages,outputSchema,max,effort=OPENAI_REASONING_EFFORT){
 const send=env.CONTENT_LAB_FETCH??globalThis.fetch.bind(globalThis);
 const response=await send('https://api.openai.com/v1/responses',{
  method:'POST',redirect:'manual',signal:AbortSignal.timeout(23000),
  headers:{Authorization:'Bearer '+env.OPENAI_API_KEY,'Content-Type':'application/json'},
  body:JSON.stringify(openAIRequest(messages,outputSchema,selected,{CMO_OPENAI_REASONING_EFFORT:effort,CMO_LLM_MAX_OUTPUT_TOKENS:max})),
 });
 if(!response.ok){
  await response.body?.cancel();
  throw Error('MODEL_HTTP_'+response.status);
 }
 const {text,usage}=parseOpenAIReply(await response.json());
 return {value:JSON.parse(text),usage};
}

function errorCode(error){
 return /^MODEL_[A-Z0-9_]+$/.test(error.message)?error.message:
  ['TimeoutError','AbortError'].includes(error.name)?'MODEL_TIMEOUT':'MODEL_REQUEST_FAILED';
}

async function generate(input,env,db,b,examples){
 const storage=env.WORKBENCH_RUNS;
 if(!storage)fail(503,'콘텐츠 실행 기록 저장소를 확인해주세요.');
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(input)))),
  b=>b.toString(16).padStart(2,'0')).join('');
 const get=()=>storage.prepare('SELECT digest,state,body FROM content_lab_runs WHERE id=?').bind(input.request_id).first();
 function saved(row){
  if(row.digest!==digest)fail(409,'같은 요청 번호에 입력이 달라요.');
  if(row.state==='pending')fail(409,'문안을 생성 중이에요. 실행 기록에서 상태를 확인해주세요.');
  if(row.state==='failed')fail(502,'이 요청의 모델 응답을 확인하지 못했어요.');
  return addSavedDestination(db,JSON.parse(row.body));
 }
 const old=await get();
 if(old)return saved(old);
 if(!env.OPENAI_API_KEY)fail(503,'콘텐츠 실험 모델 연결을 확인해주세요.');
 const data=await selected(db,input.product_id), messages=messagesFor(input,data,b,examples), now=new Date().toISOString();
 const isB=input.variant==='B', calls=isB?2:1;
 const record={id:input.request_id,variant:input.variant,channel:input.channel,product_id:input.product_id,
  product_name:data.facts.name,snapshot_id:data.snapshot_id,source_end:data.analytics.sales_period_end,product_url:data.product_url,
  guideline:input.guideline.trim(),goal:input.goal,audience:input.audience??null,use_metrics:!!input.use_metrics,
  model,created_at:now,reserved_calls:calls,
  ...(examples?{reference_examples:examples}:{}),
  ...(isB?{principles_version:b.policy.version,rubric_version:RUBRIC_VERSION}:{})};
 const today=day();
 const booked=await storage.prepare(`INSERT OR IGNORE INTO content_lab_runs (id,started_at,day,digest,state,body)
  SELECT ?,?,?,?,'pending',? WHERE COALESCE((SELECT SUM(COALESCE(json_extract(body,'$.reserved_calls'),1))
  FROM content_lab_runs WHERE day=?),0)+?<=?`)
  .bind(input.request_id,now,today,digest,JSON.stringify(record),today,calls,limit).run();
 if(!booked.meta.changes){
  const existing=await get();
  if(existing)return saved(existing);
  fail(429,'오늘 콘텐츠 실험 모델 요청 한도에 도달했어요.');
 }
 const start=performance.now();
 let completed;
 try{
  const {value,usage}=await askModel(env,model,messages,isB?B_SCHEMA:schema,isB?4000:2200,OPENAI_REASONING_EFFORT);
  if(!fields.every(k=>typeof value?.[k]==='string'&&(value[k].trim()||(isB&&k==='title'))))throw Error('MODEL_INVALID_COPY');
  const copy=Object.fromEntries(fields.map(k=>[k,value[k].trim()]));
  completed={...record,copy,usage};
  if(isB){
   copy.hashtags=value.hashtags;
   completed.plan=value.plan;
   const code=bChecks({...copy,plan:value.plan},input.channel,b.policy);
   completed.review=bReviewResult(code);
   if(!code.some(x=>x.verdict==='fail')){
    try{
     const brief={...JSON.parse(messages[1].content),channel_id:input.channel};
     const result=await askModel(env,REVIEWER,bReviewMessages({...copy,plan:value.plan},brief,b.policy),REVIEW_SCHEMA,2200);
     completed.review={...bReviewResult(code,result.value),usage:result.usage};
    }catch(error){
     completed.review={...completed.review,error_code:errorCode(error)};
    }
   }
  }
  completed.seconds=Math.round((performance.now()-start)/10)/100;
 }catch(error){
  const code=errorCode(error);
  await storage.prepare("UPDATE content_lab_runs SET state='failed',body=? WHERE id=?")
   .bind(JSON.stringify({...record,error_code:code}),input.request_id).run();
  fail(502,`모델 응답을 확인하지 못했어요 (${code}).`);
 }
 await storage.prepare("UPDATE content_lab_runs SET state='completed',body=? WHERE id=?")
  .bind(JSON.stringify(completed),input.request_id).run();
 return completed;
}

export async function contentLab(request,env,ctx){
 const url=new URL(request.url), route=url.pathname.slice('/content/lab/'.length), method=request.method;
 const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
 const db={rows:async(sql,...args)=>(await env.DB.prepare(sql).bind(...args).all()).results};
 try{
  if(route.startsWith('persona/'))return json(await contentPersona(route.slice(8),request,env,ctx,record=>addSavedDestination(db,record)));
  if(method==='GET'&&route==='setup'){
   const meta=await capture(db);
   const data=await db.rows(`SELECT product_id,json_extract(body,'$.context.product.name') AS name,
    json_extract(body,'$.context.periods.previous') AS previous,json_extract(body,'$.context.periods.recent') AS recent
    FROM collector_products WHERE snapshot_id=? ORDER BY product_id`,meta.id);
   const products=data.map(p=>({product_id:p.product_id,label:featured[p.product_id]??redact(p.name)}))
    .sort((a,b)=>Number(!featured[a.product_id])-Number(!featured[b.product_id])||a.label.localeCompare(b.label,'ko'));
   const periods=data[0]||{};
   return json({shared_history:true,channels,model,ready:!!env.OPENAI_API_KEY&&!!env.WORKBENCH_RUNS,products,
    reference_channels:Object.keys(referenceExamples),reference_examples:referenceExamples,snapshot:{
    name:'아임우드',sales_period_end:meta.end,product_snapshot_at:meta.collected_at,
    previous:JSON.parse(periods.previous??'null'),recent:JSON.parse(periods.recent??'null')}});
  }
  if(method==='GET'&&/^products\/\d{1,30}$/.test(route))return json(await selected(db,route.split('/')[1]));
  if(method==='GET'&&route==='runs'){
   if(!env.WORKBENCH_RUNS)fail(503,'콘텐츠 실행 기록 저장소를 확인해주세요.');
   const rows=await env.WORKBENCH_RUNS.prepare(`SELECT id,state,started_at,json_extract(body,'$.variant') AS variant,
    json_extract(body,'$.product_name') AS product_name,json_extract(body,'$.channel') AS channel,
    json_extract(body,'$.copy.title') AS title FROM content_lab_runs ORDER BY started_at DESC LIMIT 40`).all();
   return json({items:rows.results});
  }
  if(method==='GET'&&route.startsWith('runs/')&&uuid.test(route.slice(5))){
   if(!env.WORKBENCH_RUNS)fail(503,'콘텐츠 실행 기록 저장소를 확인해주세요.');
   const row=await env.WORKBENCH_RUNS.prepare('SELECT state,body FROM content_lab_runs WHERE id=?').bind(route.slice(5)).first();
   if(!row)fail(404,'해당 실행 기록이 없어요.');
   return json({state:row.state,...await addSavedDestination(db,JSON.parse(row.body))});
  }
  if(method==='POST'&&['preview','generate'].includes(route)){
   const raw=await request.text();
   if(raw.length>150000)fail(413,'지침이 너무 길어요.');
   let input;
   try{input=JSON.parse(raw);}catch{fail(400,'JSON 입력을 확인해주세요.');}
   checkInput(input,route==='generate');
   let b;
   if(input.variant==='B'){
    try{b=bPolicy(input.guideline,input.channel);}
    catch{fail(422,'B 작성 원칙의 JSON 형식과 선택한 채널의 제목·분량·태그 규격을 확인해주세요.');}
   }
   const examples=input.variant==='C+'?referenceExamples[input.channel]:null;
   return json(route==='preview'?{messages:messagesFor(input,await selected(db,input.product_id),b,examples),
    ...(examples?{reference_examples:examples}:{})}:await generate(input,env,db,b,examples));
  }
  return json({detail:'콘텐츠 실험 경로를 확인해주세요.'},404);
 }catch(error){
  if(!error.status)console.error('CONTENT_LAB_FAILED',error.name);
  return json({detail:error.status?error.message:'콘텐츠 실험 데이터를 읽지 못했어요.'},error.status??503);
 }
}
