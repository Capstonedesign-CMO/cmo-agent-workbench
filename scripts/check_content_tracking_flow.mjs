// Production API handlers + actual product facts + actual Gemini, with isolated SQLite.
// Publication, operating answers, dates and traffic are explicitly test simulations.
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';import {webcrypto,randomBytes} from 'node:crypto';import assert from 'node:assert/strict';
import api from '../deploy/cloudflare/api.mjs';import gateway from '../deploy/cloudflare/gateway.mjs';
import {Store} from '../deploy/cloudflare/storage.mjs';import {publicRedirect,trackingSummary,saveTrackingReview} from '../deploy/cloudflare/tracking.mjs';
globalThis.crypto ||= webcrypto;
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),cloud=path.join(root,'deploy/cloudflare');
const out=path.resolve(process.argv[2]||path.join(root,'var/deploy/content-tracking-e2e-20261012'));
const read=n=>JSON.parse(fs.readFileSync(path.join(out,n+'.json'))),save=(n,v)=>fs.writeFileSync(path.join(out,n+'.json'),JSON.stringify(v,null,2));
const source=read('context-source'),pid=source.product.product_id,meta=read('capture').active,domain=read('domain'),harness=read('harness'),health=read('health'),marketing=read('source').source;
const dbFile=path.join(out,'isolated-'+Date.now()+'.sqlite'),c=new DatabaseSync(dbFile);c.exec('PRAGMA foreign_keys=ON');
for(const f of fs.readdirSync(path.join(cloud,'migrations')).filter(f=>f.endsWith('.sql')).sort())c.exec(fs.readFileSync(path.join(cloud,'migrations',f),'utf8'));
function stmt(sql,args=[]){return {bind:(...v)=>stmt(sql,v),all:async()=>({results:c.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(c.prepare(sql).run(...args).changes)}})};}
const binding={prepare:sql=>stmt(sql),async batch(items){c.exec('BEGIN');try{const r=[];for(const s of items)r.push(await s.run());c.exec('COMMIT');return r;}catch(e){c.exec('ROLLBACK');throw e;}}},db=new Store(binding);
const original=JSON.parse(fs.readFileSync(path.join(cloud,'.cloud-data/analysis.json'))),data={...original,as_of:meta.as_of,contexts:{[pid]:source},marketing_sources:{[pid]:marketing}};
c.prepare('INSERT INTO domain_policy_state VALUES (?,?,?)').run('active',domain.revision,JSON.stringify(domain));
c.prepare('INSERT INTO harness_policy_state VALUES (?,?,?)').run('active',harness.revision,JSON.stringify(harness));
const contentPolicy=read('content-policy');c.prepare('INSERT INTO content_policy_state VALUES (?,?,?)').run('active',contentPolicy.revision,JSON.stringify(contentPolicy));
c.prepare('INSERT INTO collector_snapshots VALUES (?,?,?)').run(meta.id,'published',JSON.stringify(meta));
c.prepare('INSERT INTO collector_products VALUES (?,?,?)').run(meta.id,pid,JSON.stringify({context:source,observations:read('observations'),marketing_source:marketing}));
c.prepare('INSERT INTO collector_active VALUES (?,?)').run('imwood',meta.id);
const profile=read('profile');c.prepare('UPDATE stores SET name=?,store_url=?,brand_profile_json=?,updated_at=? WHERE store_id=?').run(profile.name,profile.store_url,JSON.stringify(profile.brand_profile_json),profile.updated_at,'imwood');
const env={DB:binding,GEMINI_API_KEY:JSON.parse(fs.readFileSync(path.join(root,'var/deploy/gemini-secrets.json'))).GEMINI_API_KEY,CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:health.llm_model,CMO_LLM_FALLBACK_MODEL:health.llm_fallback_model,CMO_PUBLIC_ORIGIN:'https://isolated.test',CMO_TRACKING_SECRET:randomBytes(32).toString('hex'),ASSETS:{fetch:async url=>{const n=new URL(url).pathname.slice(1);if(n==='analysis.json')return Response.json(data);if(n==='marketing-sources.json')return Response.json({[pid]:marketing});const p=path.join(cloud,'.cloud-data',n);return fs.existsSync(p)?new Response(fs.readFileSync(p)):new Response('',{status:404});}}};
const report={status:'running',scope:'actual product and real Gemini; publication, traffic, time and operating answers simulated in isolated SQLite',product:source.product,source_snapshot:meta.snapshot_id,source_period:{start:meta.start,end:meta.end},db_file:dbFile,checks:[],models:[]};
function passed(name,detail){report.checks.push({name,status:'passed',detail});save('report',report);console.log(JSON.stringify({stage:name,status:'passed',detail}));}
async function call(p,b,expected=200){const r=await api.fetch(new Request('https://isolated.test'+p,b===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}),env);const v=await r.json();assert.equal(r.status,expected,p+' '+JSON.stringify(v));return v;}
const request=(id,ip='192.0.2.1',headers={},method='GET')=>new Request('https://isolated.test/r/'+id,{method,headers:{'User-Agent':'Mozilla/5.0 Safari/605.1.15','CF-Connecting-IP':ip,...headers}});
try{
 const conditions={goal:'이전에 게시한 상품 소개 문안과 링크 반응을 확인해 다음 상품 안내를 개선',marketing_goal:'awareness',fulfillment_capacity:'enough',inventory_status:'adequate',available_actions:['detail','title_thumbnail'],ad_budget_flexibility:'none',advertising_budget_won:'0',promotion_active:false,notes:'통합 테스트용 가상 운영 답변입니다. 가격·할인·증정은 변경하지 않고 상품명과 상세 안내만 수정 가능합니다. 게시 날짜와 클릭은 테스트에서 재현한 값이며 실제 고객 반응이나 구매 효과가 아닙니다.'};
 const before=await call('/mvp/products/'+pid+'/context',{seller_conditions:conditions,include_past_cases:true});save('before-context',before);save('before-preview',await call('/output/preview',{context_id:before.context_id}));
 assert.ok(!before.analysis.channel_response);assert.equal(before.past_cases.length,0);
 console.log(JSON.stringify({stage:'real_gemini_content',status:'running'}));
 const body={target_type:'product',product_id:pid,brief:{channel:'blog',goal:'introduce',tone:'calm',focus:'확인된 소재와 형태를 담백하게 소개',audience:'선물을 고르는 분'},idempotency_key:'isolated-tracking-content'};
 const g=await call('/content/generations',body);save('content-generation',g);assert.equal(g.provider,'gemini');assert.equal(g.status,'completed',JSON.stringify(g.validation));assert.equal(g.validation.status,'passed');assert.ok(g.result.body.includes(g.input.tracking.url));
 assert.equal((await call('/content/generations',body)).id,g.id);report.models.push({stage:'content',model:g.model,attempts:g.attempts.length});
 const id=g.input.tracking.link_id;
 assert.equal((await publicRedirect(db,env,request(id),id)).status,302);assert.equal(c.prepare('SELECT COALESCE(sum(qualified_clicks),0) n FROM tracking_daily').get().n,0);c.prepare('DELETE FROM tracking_daily').run();
 passed('content_generation',{generation:g.id,version:g.current_version_id,model:g.model,validation:g.validation.status,link:id,destination:g.input.tracking.destination_url,draft_clicks:0});
 // Replay two completed windows without creating any actual external post.
 c.prepare('UPDATE tracking_links SET created_at=? WHERE link_id=?').run('2026-09-24T00:00:00+09:00',id);
 const pubBody={version_id:g.current_version_id,url:'https://blog.naver.com/cmo_test_not_published/1',posted_at:'2026-09-25T09:00:00+09:00',confirmed:true,idempotency_key:'isolated-tracking-publish'};
 const p=await call('/content/generations/'+g.id+'/publications',pubBody);save('publication',p);assert.equal((await call('/content/generations/'+g.id+'/publications',pubBody)).id,p.id);
 assert.equal(c.prepare('SELECT tracking_ref FROM publications').get().tracking_ref,id);
 await call('/content/generations/'+g.id+'/publications',{...pubBody,url:'https://blog.naver.com/cmo_test_not_published/2',idempotency_key:'isolated-second-publish'},409);
 await assert.rejects(()=>saveTrackingReview(db,p.id,{note:'too early',idempotency_key:'isolated-early-review'},'2026-09-28T00:00:00Z'),e=>e.status===409);
 passed('publication',{id:p.id,version:p.version_id,confirmation:p.confirmation,simulated:true,duplicate_blocked:409,premature_review_blocked:409});
 const traffic=[];
 async function hit(date,ip,headers={},method='GET',label='normal'){const r=await publicRedirect(db,env,request(id,ip,headers,method),id,date);assert.equal(r.status,302);traffic.push({time:date,kind:label,status:r.status});}
 for(let i=0;i<8;i++)await hit('2026-09-26T01:00:00Z','192.0.2.'+(i+1));
 for(let i=0;i<12;i++)await hit('2026-10-03T01:00:00Z','192.0.2.'+(i+1));
 await hit('2026-10-03T01:01:00Z','192.0.2.1',{},'GET','repeat');
 await hit('2026-10-03T01:02:00Z','192.0.2.1',{'User-Agent':'facebookexternalhit/1.1'},'GET','bot');
 await hit('2026-10-03T01:03:00Z','192.0.2.1',{},'HEAD','head');
 await hit('2026-10-03T01:04:00Z','192.0.2.1',{Purpose:'prefetch'},'GET','prefetch');
 // Also exercise public gateway -> production API redirect route (HEAD cannot add clicks).
 const gw=await gateway.fetch(request(id,'192.0.2.1',{},'HEAD'),{API:{fetch:r=>api.fetch(r,env)}});assert.equal(gw.status,302);assert.equal(new URL(gw.headers.get('Location')).pathname,'/imwood/products/5708432887');
 save('traffic-replay',traffic);
 const summary=await call('/tracking');save('tracking-summary',summary);const item=summary.items[0];
 assert.equal(item.metric.previous,'8');assert.equal(item.metric.recent,'12');assert.equal(item.metric.change_percent,'50.000000');assert.equal(item.clicks,20);assert.equal(item.requests,25);assert.equal(item.repeats,1);assert.equal(item.excluded,4);assert.equal(item.status,'ready');
 assert.doesNotMatch(JSON.stringify(c.prepare('SELECT * FROM tracking_dedup').all()),/192\.0\.2|Safari/);
 passed('click_aggregation',{requests:item.requests,qualified_clicks:item.clicks,repeats:item.repeats,excluded:item.excluded,previous:item.metric.previous,recent:item.metric.recent,change_percent:item.metric.change_percent,period:item.period,next_check:item.next_check});
 const rb={note:'통합 테스트에서 재현한 링크 클릭입니다. 실제 게시·실제 유입·구매 기여도·문안 개선 효과가 아닙니다.',idempotency_key:'isolated-tracking-review'};
 const review=await call('/tracking/publications/'+p.id+'/review',rb);save('review',review);assert.equal((await call('/tracking/publications/'+p.id+'/review',rb)).case.id,review.case.id);assert.equal(review.case.case.review_status,'reviewed');
 passed('review',{review:review.review.id,case:review.case.id,channel_observations:c.prepare('SELECT count(*) n FROM channel_observations').get().n,comparisons:c.prepare('SELECT count(*) n FROM metric_comparisons').get().n});
 const next=await call('/mvp/products/'+pid+'/context',{seller_conditions:conditions,include_past_cases:true});save('next-context',next);assert.equal(next.analysis.channel_response.items[0].metric.recent,'12');assert.ok(next.past_cases.some(v=>v.case_id===review.case.id));
 const preview=await call('/output/preview',{context_id:next.context_id});save('next-preview',preview);assert.ok(JSON.stringify(preview.messages).includes(review.case.id));assert.ok(JSON.stringify(preview.messages).includes(g.result.title));assert.ok(preview.prompt_budget.within_limit);
 passed('next_input',{context_id:next.context_id,case_id:review.case.id,metric_ref:'/analysis/channel_response/items/0/metric',previous:'8',recent:'12',prompt_bytes:preview.prompt_budget.bytes,content_excerpt_in_prompt:true});
 console.log(JSON.stringify({stage:'real_gemini_next_decision',status:'running'}));
 const decision=await call('/generations',{context_id:next.context_id});save('next-generation',decision);save('next-attempts',await call('/generations/'+decision.generation_id+'/attempts'));
 report.models.push({stage:'next_decision',model:decision.model,attempts:decision.attempt_count});
 assert.equal(decision.provider,'gemini');assert.equal(decision.status,'completed',JSON.stringify({error:decision.error_code,validation:decision.validation}));
 const cited=JSON.stringify(decision.result).includes('/analysis/channel_response');
 report.next_decision_uses_tracking=cited;report.next_decision_type=decision.result.type;
 passed('next_decision',{id:decision.generation_id,model:decision.model,validation:decision.validation.status,type:decision.result.type,uses_tracking:cited,proposals:decision.result.proposals?.map(p=>({title:p.title,target:p.execution_plan?.target,replacement_text:p.execution_plan?.replacement_text}))});
 const tables=['stores','products','contexts','content_generations','content_attempts','content_draft_versions','content_versions','content_publications','publications','tracking_links','tracking_daily','channel_observations','performance_reviews','metric_comparisons','cases','context_cases','runtime_links','decisions','decision_targets','executions','generations','generation_attempts','proposals'];
 const rows={};for(const t of tables)rows[t]=c.prepare('SELECT * FROM '+t).all();save('table-rows',rows);report.table_counts=Object.fromEntries(Object.entries(rows).map(([t,r])=>[t,r.length]));
 const lineage=c.prepare(`SELECT l.link_id,l.generation_id,l.publication_id,p.content_version_id,p.execution_id,e.decision_id,r.id review_id,k.id case_id,cc.context_id FROM tracking_links l JOIN publications p ON p.publication_id=l.publication_id JOIN executions e ON e.id=p.execution_id JOIN performance_reviews r ON r.execution_id=e.id JOIN cases k ON k.performance_review_id=r.id JOIN context_cases cc ON cc.case_id=k.id WHERE cc.context_id=?`).all(next.context_id);assert.equal(lineage.length,1);report.lineage=lineage[0];
 assert.equal(c.prepare('PRAGMA foreign_key_check').all().length,0);assert.equal(c.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 passed('database_lineage',{linked_tables:tables.length,foreign_key_errors:0,integrity:'ok',lineage:report.lineage});report.status='passed';save('report',report);
}catch(e){report.status='failed';report.error=e.message;save('report',report);console.error(JSON.stringify({status:'failed',error:e.message}));process.exitCode=1;}finally{c.close();}
