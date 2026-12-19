import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {DatabaseSync} from 'node:sqlite';import {webcrypto} from 'node:crypto';
import {contentBody} from '../kakao-content.mjs';
import {KAKAO_CONTENT_PROFILE} from '../content-kakao-policy.mjs';
import api from '../api.mjs';import gateway from '../gateway.mjs';import {Store,sameContext} from '../storage.mjs';import {publicRedirect,trackingSummary,addTrackingContext,saveTrackingReview,trackingDestination,contentDestination,resolvedContentDestination} from '../tracking.mjs';import {checkContent} from '../content.mjs';import {makeContext,messages,referenceCatalog} from '../core.mjs';
globalThis.crypto ||= webcrypto;
test('old archived Context accepts absent optional tracking analysis without ignoring actual observations',()=>{const old={analysis:{orders:{}},created_at:'old'},fresh={analysis:{orders:{},channel_response:null},created_at:'new'};assert.equal(sameContext(old,fresh),true);fresh.analysis.channel_response={items:[{metric:{recent:'2'}}]};assert.equal(sameContext(old,fresh),false);});
function setup(){const c=new DatabaseSync(':memory:');c.exec('PRAGMA foreign_keys=ON');for(const f of fs.readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort())c.exec(fs.readFileSync('migrations/'+f,'utf8'));
 const stmt=(sql,args=[])=>({bind:(...v)=>stmt(sql,v),all:async()=>({results:c.prepare(sql).all(...args)}),run:async()=>{const before=c.prepare('SELECT total_changes() n').get().n;c.prepare(sql).run(...args);return {meta:{changes:c.prepare('SELECT total_changes() n').get().n-before}};}});
 const binding={prepare:sql=>stmt(sql),async batch(items){c.exec('BEGIN');try{const r=[];for(const x of items)r.push(await x.run());c.exec('COMMIT');return r;}catch(e){c.exec('ROLLBACK');throw e;}}};
 const env={DB:binding,CMO_PUBLIC_ORIGIN:'https://test.example',CMO_TRACKING_SECRET:'local-tracking-test-secret-1234567890',ASSETS:{fetch:async u=>{const p='.cloud-data'+new URL(u).pathname;return fs.existsSync(p)?Response.json(JSON.parse(fs.readFileSync(p,'utf8'))):new Response('',{status:404});}}};
 const call=async(p,b)=>{const r=await api.fetch(new Request('https://test.example'+p,b===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}),env);return {status:r.status,value:await r.json()};};return {c,db:new Store(binding),env,call};}
const ua='Mozilla/5.0 Safari/605.1.15';
const request=(id,headers={},method='GET')=>new Request('https://test.example/r/'+id,{method,headers:{'User-Agent':ua,'CF-Connecting-IP':'192.0.2.1',...headers}});
test('Kakao evidence relay fixes the model and response budget and stays off the public API',async()=>{
 const f=setup();
 let forwarded=0;
 const env={...f.env,OPENAI_API_KEY:'mock',MODEL_FETCH:async(url,options)=>{
  forwarded++;
  assert.equal(url,'https://api.openai.com/v1/responses');
  const requestBody=JSON.parse(options.body);
  assert.equal(requestBody.store,false);
  assert.equal(requestBody.max_output_tokens,1024);
  assert.deepEqual(requestBody.text.format.schema.properties.evidence_ids.items.enum,[1]);
  return Response.json({status:'completed'});
 }};
 const path='/internal/kakao/evidence',body=JSON.stringify({input:'테스트 근거',ids:[1],max_output_tokens:100000});
 const requestTo=host=>new Request('https://'+host+path,{method:'POST',body});
 assert.equal((await api.fetch(requestTo('cmo-internal'),env)).status,200);
 assert.equal((await api.fetch(requestTo('test.example'),env)).status,404);
 assert.equal(forwarded,1);
});
test('Kakao writing and independent review both use Sol even with old deployment variables',async()=>{
 const f=setup(),models=[];
 f.c.prepare("UPDATE stores SET store_url=? WHERE store_id='imwood'").run('https://smartstore.naver.com/imwood');
 const env={...f.env,CMO_LLM_PROVIDER:'openai',CMO_LLM_MODEL:'gpt-5-mini',OPENAI_API_KEY:'mock',
  CMO_REVIEW_PROVIDER:'gemini',CMO_REVIEW_MODEL:'gemini-3.1-flash-lite',CMO_REVIEW_MAX_OUTPUT_TOKENS:'4096',
  MODEL_FETCH:async(url,request)=>{
   assert.equal(url,'https://api.openai.com/v1/responses');
   const payload=JSON.parse(request.body),input=JSON.parse(payload.input.at(-1).content);
   if(Object.hasOwn(payload.text.format.schema.properties,'title')){
    assert.ok(payload.input[0].content.includes('# D · 파소나 상세페이지 문안'));
    assert.ok(payload.input[0].content.includes('[제작가이드] 칼선이 뭐죠?!'));
    assert.equal(input.style_profile,null);
   }
   models.push(payload.model);
   const {product_name,landing_url}=input.facts;
   const draft={title:product_name,body:product_name+'\n'+landing_url,hashtags:[],claims:[{text:product_name,source_ref:'product_name',source_quote:product_name}],warnings:[]};
   const reviewed=Object.fromEntries(Object.keys(payload.text.format.schema.properties).map(key=>[key,key==='findings'?[]:true]));
   const result=Object.hasOwn(payload.text.format.schema.properties,'title')?draft:reviewed;
   assert.equal(payload.model,'gpt-6.1-sol');
   assert.equal(payload.reasoning.effort,'low');
   return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}]});
  }};
 const r=await api.fetch(new Request('https://cmo-internal/content/pilot/generations',{
  method:'POST',body:JSON.stringify(contentBody({id:'sol-review',product_id:'1001',channel:'blog'})),
 }),env);
 assert.equal(r.status,200);
 const draft=await r.json();
 assert.equal(draft.status,'completed',JSON.stringify(draft.validation));
 assert.equal(draft.policy.profile_id,KAKAO_CONTENT_PROFILE);
 assert.equal(draft.policy.settings.version,KAKAO_CONTENT_PROFILE);
 const shared=(await f.call('/content/settings')).value;
 assert.notEqual(shared.settings.version,KAKAO_CONTENT_PROFILE);
 assert.ok(shared.settings.style_playbook);
 const preview=(await f.call('/content/pilot/preview',contentBody({id:'kakao-preview',product_id:'1001',channel:'x'}))).value;
 assert.equal(preview.policy.profile_id,KAKAO_CONTENT_PROFILE);
 assert.ok(preview.messages[0].content.includes('Issue V: CONTRA TEMPS'));
 assert.ok(!preview.messages[0].content.includes('[제작가이드] 칼선이 뭐죠?!'));
 const external=await api.fetch(new Request('https://test.example/content/pilot/generations',{
  method:'POST',body:JSON.stringify(contentBody({id:'sol-public-pilot',product_id:'1001',channel:'blog'})),
 }),env);
 const externalDraft=await external.json();
 assert.equal(externalDraft.status,'completed');
 assert.equal(externalDraft.policy.profile_id,preview.policy.profile_id);
 assert.deepEqual(models,['gpt-6.1-sol','gpt-6.1-sol','gpt-6.1-sol','gpt-6.1-sol']);
});
async function draft(f,key='track-draft-01',target='product'){const r=await f.call('/content/generations',{target_type:target,product_id:target==='product'?'1001':null,brief:{channel:'blog',goal:'introduce',store_facts:target==='store'?'원목 공방':'',landing_url:'https://smartstore.naver.com/imwood/products/2001?foo=bar'},idempotency_key:key});assert.equal(r.status,200,JSON.stringify(r.value));assert.equal(r.value.status,'completed',JSON.stringify(r.value));return r.value;}
async function publish(f,g,key='track-publication-01',posted='2026-09-02T00:00:00+09:00'){const link=g.input.tracking;f.c.prepare('UPDATE tracking_links SET created_at=? WHERE link_id=?').run('2026-09-01T00:00:00+09:00',link.link_id);const r=await f.call('/content/generations/'+g.id+'/publications',{version_id:g.current_version_id,url:'https://blog.naver.com/example/1',posted_at:posted,confirmed:true,idempotency_key:key});assert.equal(r.status,200,JSON.stringify(r.value));return r.value;}

test('registered destinations only, known channel IDs and preserved params; gateway exposes only opaque GET/HEAD',async()=>{
 assert.equal(trackingDestination('https://evil.example/x'),null);assert.equal(trackingDestination('https://smartstore.naver.com.evil.example/x'),null);assert.equal(trackingDestination('https://u:p@smartstore.naver.com/x'),null);assert.equal(contentDestination({product:{channel_product_ids:[]}}, {store_url:'https://smartstore.naver.com/imwood'},null),null);
 assert.equal(contentDestination({product:{channel_product_ids:['2001']}},{store_url:'https://smartstore.naver.com/imwood'},null),'https://smartstore.naver.com/imwood/products/2001');
 let forwarded;const env={API:{fetch:async r=>{forwarded=r;return new Response('',{status:302,headers:{Location:'https://smartstore.naver.com/imwood'}});}}};
 const id='a'.repeat(32),r=await gateway.fetch(request(id,{Cookie:'secret',Authorization:'secret'}),env);assert.equal(r.status,302);assert.equal(forwarded.headers.get('Cookie'),null);assert.equal(forwarded.headers.get('Authorization'),null);
 assert.equal((await gateway.fetch(request(id,{},'POST'),env)).status,405);assert.equal((await gateway.fetch(new Request('https://test.example/tracking'),{...env,WORKBENCH_PASSWORD:'not-a-short-password-for-test'})).status,401);
 const f=setup();assert.equal((await publicRedirect(f.db,f.env,request('b'.repeat(32)),'b'.repeat(32))).status,404);
});

test('generation link is idempotent and mandatory; drafts do not create publication or click counts',async()=>{
 const f=setup(),g=await draft(f),id=g.input.tracking.link_id,again=await draft(f);assert.equal(again.id,g.id);assert.equal(f.c.prepare('SELECT count(*) n FROM tracking_links').get().n,1);assert.ok(g.result.body.includes(g.input.tracking.url));
 const noLink=checkContent({...g.result,body:g.result.body.replace(g.input.tracking.url,'')},g.input,g.policy.settings);assert.ok(noLink.issues.some(i=>i.code==='TRACKING_LINK_REQUIRED'));
 const r=await publicRedirect(f.db,f.env,request(id),id);assert.equal(r.status,302);const target=new URL(r.headers.get('Location'));assert.equal(target.searchParams.get('foo'),'bar');assert.equal(target.searchParams.get('utm_source'),'blog');assert.equal(target.searchParams.get('utm_content'),id);assert.equal(f.c.prepare('SELECT sum(qualified_clicks) n FROM tracking_daily').get().n,0);assert.equal(f.c.prepare('SELECT count(*) n FROM publications').get().n,0);assert.equal((await trackingSummary(f.db)).items.length,0);
});

test('Kakao content uses the selected channel and collected product link before proceeding to publication and clicks',async()=>{
 const f=setup();
 f.env.OPENAI_API_KEY='mock';
 f.env.MODEL_FETCH=async(url,request)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  const payload=JSON.parse(request.body),input=JSON.parse(payload.input.at(-1).content);
  assert.equal(payload.model,'gpt-6.1-sol');
  const properties=payload.text.format.schema.properties;
  const name=input.facts.product_name;
  const result=Object.hasOwn(properties,'title')?
   {title:name,body:name+'\n'+input.facts.landing_url,hashtags:[],claims:[{text:name,source_ref:'product_name',source_quote:name}],warnings:[]}:
   Object.fromEntries(Object.keys(properties).map(k=>[k,k==='findings'?[]:true]));
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}]});
 };
 f.c.prepare("UPDATE stores SET store_url=? WHERE store_id='imwood'").run('https://smartstore.naver.com/imwood');
 const pid='1001';
 const body=contentBody({id:'pilot-track-canonical',product_id:pid,channel:'blog'});
 const path='/content/pilot/generations';
 assert.equal((await f.call(path,{...body,brief:{...body.brief,landing_url:'https://smartstore.naver.com/other/products/123'}})).status,422);
 const secret=f.env.CMO_TRACKING_SECRET; delete f.env.CMO_TRACKING_SECRET;
 assert.equal((await f.call(path,body)).status,503);
 assert.equal(f.c.prepare('SELECT count(*) n FROM content_generations').get().n,0);
 f.env.CMO_TRACKING_SECRET=secret;
 const result=await f.call(path,body);
 assert.equal(result.status,200,JSON.stringify(result.value));
 const g=result.value,link=g.input.tracking;
 assert.equal(g.status,'completed');
 assert.equal(link.product_id,pid);
 assert.equal(link.channel,'blog');
 assert.match(link.destination_url,/^https:\/\/smartstore\.naver\.com\/imwood\/products\/\d+$/);
 assert.ok(g.result.body.includes(link.url));
 assert.equal((await f.call(path,body)).value.id,g.id);
 const second=await f.call(path,{...body,idempotency_key:'pilot-track-second-post'});
 assert.notEqual(second.value.input.tracking.link_id,link.link_id);
 await publish(f,g,'pilot-track-publication');
 const click=await publicRedirect(f.db,f.env,request(link.link_id),link.link_id,'2026-09-03T01:00:00Z');
 assert.equal(click.status,302);
 assert.equal((await trackingSummary(f.db,'imwood',pid,'2026-09-04T00:00:00Z')).items[0].clicks,1);
});

test('atomic publication lineage, bots, HEAD, prefetch and fixed-window duplicates; original identifiers never stored',async()=>{
 const f=setup(),g=await draft(f),p=await publish(f,g),id=g.input.tracking.link_id,t='2026-09-03T01:00:00Z';
 const link=f.c.prepare('SELECT * FROM tracking_links').get();assert.equal(link.publication_id,p.id);assert.equal(link.status,'active');assert.equal(f.c.prepare('SELECT tracking_ref FROM publications').get().tracking_ref,id);
 for(const req of [request(id),request(id),request(id,{'User-Agent':'facebookexternalhit/1.1'}),request(id,{},'HEAD'),request(id,{Purpose:'prefetch'})])assert.equal((await publicRedirect(f.db,f.env,req,id,t)).status,302);
 const daily=f.c.prepare('SELECT * FROM tracking_daily').get();assert.equal(daily.requests,5);assert.equal(daily.qualified_clicks,1);assert.equal(daily.repeats,1);assert.equal(daily.excluded,3);
 const dedup=f.c.prepare('SELECT * FROM tracking_dedup').all();assert.equal(dedup.length,1);assert.doesNotMatch(JSON.stringify(dedup),/192\.0\.2|Safari/);
 const rejected=await f.call('/content/generations/'+g.id+'/publications',{version_id:g.current_version_id,url:'https://blog.naver.com/example/2',posted_at:p.posted_at,confirmed:true,idempotency_key:'second-publication-key'});assert.equal(rejected.status,409);assert.equal(f.c.prepare('SELECT count(*) n FROM publications').get().n,1);assert.deepEqual(f.c.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('two observed windows → channel observations → comparison → reviewed case → next Context prompt',async()=>{
 const f=setup(),g=await draft(f),p=await publish(f,g),id=g.input.tracking.link_id;
 await publicRedirect(f.db,f.env,request(id),id,'2026-09-03T01:00:00Z');
 await publicRedirect(f.db,f.env,request(id),id,'2026-09-10T01:00:00Z');await publicRedirect(f.db,f.env,request(id,{'CF-Connecting-IP':'192.0.2.2'}),id,'2026-09-10T01:00:00Z');
 const s=await trackingSummary(f.db,'imwood','1001','2026-09-17T01:00:00Z');assert.equal(s.items[0].metric.previous,'1');assert.equal(s.items[0].metric.recent,'2');assert.equal(s.items[0].metric.change_percent,'100.000000');assert.equal(s.items[0].next_check,'2026-09-17');
 const b={note:'다음 문안을 확인할게요. 구매 기여도는 확인하지 않았습니다.',idempotency_key:'tracking-review-test'};const saved=await saveTrackingReview(f.db,p.id,b);assert.equal(saved.review.source,'tracking_link');assert.equal(saved.case.case.review_status,'reviewed');assert.equal(saved.case.case.observed_changes.channel_clicks,'100.000000');assert.equal((await saveTrackingReview(f.db,p.id,b)).case.id,saved.case.id);
 assert.equal(f.c.prepare('SELECT count(*) n FROM channel_observations').get().n,2);assert.equal(f.c.prepare('SELECT count(*) n FROM metric_comparisons').get().n,1);
 const base=JSON.parse(fs.readFileSync('.cloud-data/analysis.json'));const enriched=await addTrackingContext(f.db,base,'1001');const c=await makeContext(enriched,'1001',{seller_conditions:{goal:'홍보 문안 개선'},include_past_cases:true,past_cases:[saved.case.case]},true);assert.ok(c.analysis.channel_response);assert.ok(referenceCatalog(c).includes('/analysis/channel_response/items/0/metric'));assert.ok(c.analysis.channel_response.items[0].content_excerpt.body);assert.equal(c.past_cases[0].case_id,saved.case.id);assert.ok(c.evidence.some(e=>e.evidence_id==='E_TRACKING_'+id));const prompt=messages(c,base);assert.ok(prompt[0].content.includes('analysis.channel_response'));assert.ok(prompt[1].content.includes(id));assert.doesNotMatch(JSON.stringify(c),/192\.0\.2|Safari/);assert.deepEqual(f.c.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('late publication and no secret cannot fabricate history or human clicks; recording failure still redirects',async()=>{
 const f=setup(),g=await draft(f),p=await publish(f,g),id=g.input.tracking.link_id;f.c.prepare('UPDATE tracking_links SET created_at=?').run('2026-09-15T00:00:00+09:00');
 const s=await trackingSummary(f.db,'imwood',null,'2026-09-17T00:00:00Z');assert.equal(s.items[0].period.before_start,'2026-09-16');assert.equal(s.items[0].metric.previous,null);
 await assert.rejects(()=>saveTrackingReview(f.db,p.id,{note:'x',idempotency_key:'too-early-review'},'2026-09-17T00:00:00Z'),e=>e.status===409);
 await publicRedirect(f.db,{...f.env,CMO_TRACKING_SECRET:null},request(id),id,'2026-09-16T01:00:00Z');assert.equal(f.c.prepare('SELECT qualified_clicks FROM tracking_daily').get().qualified_clicks,0);assert.equal((await trackingSummary(f.db,'imwood',null,'2026-10-01T00:00:00Z')).items[0].status,'insufficient');
 f.db.db.batch=async()=>{throw Error('db unavailable');};assert.equal((await publicRedirect(f.db,f.env,request(id),id)).status,302);
});

test('store-wide content observations can be reviewed without a fabricated product Context',async()=>{const f=setup(),g=await draft(f,'store-track-test','store'),p=await publish(f,g,'store-publish-track');const r=await saveTrackingReview(f.db,p.id,{note:'가게 소개 링크의 두 기간을 확인했습니다',idempotency_key:'store-review-track'});assert.equal(r.case.case.product_id,null);assert.deepEqual(f.c.prepare('PRAGMA foreign_key_check').all(),[]);});

 test('missing store URL resolves only a single actual captured shop root, never ambiguous or main roots',async()=>{const f=setup(),store={store_id:'imwood',store_url:null},ctx={product:{channel_product_ids:['2001']}},meta={ad_inventory:[{landing_urls:['https://smartstore.naver.com/imwood']},{landing_urls:['https://smartstore.naver.com/main/products/2001']}]};f.c.prepare("INSERT INTO collector_snapshots VALUES (?,'published',?)").run('capture-url',JSON.stringify(meta));f.c.prepare('INSERT INTO collector_active VALUES (?,?)').run('imwood','capture-url');assert.equal(await resolvedContentDestination(f.db,ctx,store,null),'https://smartstore.naver.com/imwood/products/2001');meta.ad_inventory.push({landing_urls:['https://smartstore.naver.com/another']});f.c.prepare('UPDATE collector_snapshots SET body=? WHERE id=?').run(JSON.stringify(meta),'capture-url');assert.equal(await resolvedContentDestination(f.db,ctx,store,null),null);assert.equal(await resolvedContentDestination(f.db,{product:{channel_product_ids:[]}},store,null),null);});

test('Kakao seller confirmation activates its own tracking link without requiring a post URL',async()=>{
 const f=setup(),jobId='44444444-4444-4444-8444-444444444444';
 const generated=await draft(f,'kakao-content-'+jobId);
 const input={operation:'publish',job_id:jobId,product_id:'1001',url:'',posted_at:'2026-09-02T00:00:00+09:00'};
 const request=()=>new Request('https://cmo-internal/internal/kakao/content-record',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
 const a=await api.fetch(request(),f.env),first=await a.json();assert.equal(a.status,200,JSON.stringify(first));assert.equal(first.publication.url_available,false);
 assert.equal(f.c.prepare('SELECT status FROM tracking_links WHERE generation_id=?').get(generated.id).status,'active');
 const b=await api.fetch(request(),f.env);assert.equal((await b.json()).publication.id,first.publication.id);
 assert.equal(f.c.prepare('SELECT COUNT(*) n FROM content_publications').get().n,1);
 const denied=await api.fetch(new Request('https://test.example/internal/kakao/content-record',{method:'POST',body:JSON.stringify(input)}),f.env);assert.equal(denied.status,404);
});
