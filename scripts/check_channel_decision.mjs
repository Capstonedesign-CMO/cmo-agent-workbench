// Actual product facts; isolated DB; all publications and clicks below are simulations.
import fs from 'node:fs';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';import {webcrypto} from 'node:crypto';import assert from 'node:assert/strict';
import api from '../deploy/cloudflare/api.mjs';import {Store} from '../deploy/cloudflare/storage.mjs';import {trackingSummary} from '../deploy/cloudflare/tracking.mjs';
globalThis.crypto ||= webcrypto;
const root=process.cwd(),sourceDir=path.join(root,'var/deploy/content-tracking-e2e-20261012'),out=path.join(root,'var/deploy/channel-decision-20261012');fs.mkdirSync(out,{recursive:true});
const read=n=>JSON.parse(fs.readFileSync(path.join(sourceDir,n+'.json'))),save=(n,v)=>fs.writeFileSync(path.join(out,n+'.json'),JSON.stringify(v,null,2));
const dbFile=path.join(out,'isolated-'+Date.now()+'.sqlite');fs.copyFileSync(read('report').db_file,dbFile);const c=new DatabaseSync(dbFile);c.exec('PRAGMA foreign_keys=ON');
const stmt=(sql,args=[])=>({bind:(...v)=>stmt(sql,v),all:async()=>({results:c.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(c.prepare(sql).run(...args).changes)}})});
const binding={prepare:sql=>stmt(sql),async batch(items){c.exec('BEGIN');try{const r=[];for(const s of items)r.push(await s.run());c.exec('COMMIT');return r;}catch(e){c.exec('ROLLBACK');throw e;}}};
const source=read('context-source'),pid=source.product.product_id,cloud=path.join(root,'deploy/cloudflare'),data={...JSON.parse(fs.readFileSync(path.join(cloud,'.cloud-data/analysis.json'))),contexts:{[pid]:source},marketing_sources:{[pid]:read('source').source}};
const env={DB:binding,CMO_LLM_PROVIDER:'mock',CMO_PUBLIC_ORIGIN:'https://isolated.test',ASSETS:{fetch:async u=>{const name=new URL(u).pathname.slice(1);if(name==='analysis.json')return Response.json(data);if(name==='marketing-sources.json')return Response.json(data.marketing_sources);const p=path.join(cloud,'.cloud-data',name);return fs.existsSync(p)?new Response(fs.readFileSync(p)):new Response('',{status:404});}}};
const call=async(p,b)=>{const r=await api.fetch(new Request('https://isolated.test'+p,{method:b===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)}),env),v=await r.json();assert.equal(r.status,200,JSON.stringify({p,v}));return v;};
const report={status:'running',db_file:dbFile,product_id:pid,product_name:source.product.name,simulation:'Actual product facts; test seller goal, publications and click counts; no external posts or production writes'};
try{
 for(let n=0;n<3;n++)for(const channel of ['blog','threads']){
  const g=await call('/content/generations',{target_type:'product',product_id:pid,brief:{channel,goal:'introduce',tone:'calm',audience:'세례 선물을 고르는 분',focus:'확인된 원목 소재와 형태를 소개'},idempotency_key:'paired-channel-'+n+'-'+channel});assert.equal(g.status,'completed',JSON.stringify(g.validation));
  c.prepare('UPDATE tracking_links SET created_at=? WHERE link_id=?').run('2026-09-01T00:00:00+09:00',g.input.tracking.link_id);
  const p=await call('/content/generations/'+g.id+'/publications',{version_id:g.current_version_id,url:channel==='blog'?'https://blog.naver.com/cmo_test_not_published/'+n:'https://www.threads.net/@cmo_test_not_published/post/'+n,posted_at:'2026-09-'+String(n+3).padStart(2,'0')+'T09:00:00+09:00',confirmed:true,idempotency_key:'paired-publication-'+n+'-'+channel});
  const d='2026-09-'+String(n+4).padStart(2,'0');c.prepare('INSERT INTO tracking_daily(link_id,date,qualified_clicks,requests,updated_at) VALUES (?,?,?,?,?)').run(g.input.tracking.link_id,d,channel==='blog'?12:4,channel==='blog'?12:4,new Date().toISOString());
 }
 const summary=await trackingSummary(new Store(binding),'imwood',pid);save('tracking',summary);assert.equal(summary.comparisons[pid].priority_channel,'blog');
 const context=await call('/mvp/products/'+pid+'/context',{seller_conditions:{...read('next-context').seller_conditions,goal:'같은 상품의 채널 반응을 비교해서 다음 콘텐츠 시험에 집중할 채널과 바로 게시할 문구를 제안',notes:'분리 DB 검증용 가상 목표·게시·클릭입니다. 실제 판매 성과가 아닙니다. 할인·혜택·유료 광고는 변경하지 않습니다.'},include_past_cases:true});save('context',context);
 const preview=await call('/output/preview',{context_id:context.context_id});save('preview',preview);assert.ok(preview.prompt_budget.within_limit,JSON.stringify(preview.prompt_budget));report.prompt_bytes=preview.prompt_budget.bytes;report.comparison=context.analysis.channel_response.comparison;
 if(process.argv.includes('--gemini')){
  env.CMO_LLM_PROVIDER='gemini';env.CMO_LLM_MODEL=read('health').llm_model;env.GEMINI_API_KEY=JSON.parse(fs.readFileSync(path.join(root,'var/deploy/gemini-secrets.json'))).GEMINI_API_KEY;
  console.log(JSON.stringify({stage:'gemini_decision',status:'running',prompt_bytes:report.prompt_bytes}));
  const g=await call('/generations',{context_id:context.context_id});save('generation',g);save('attempts',await call('/generations/'+g.generation_id+'/attempts'));report.generation={id:g.generation_id,status:g.status,validation:g.validation,model:g.model,type:g.result?.type,proposals:g.result?.proposals};assert.equal(g.status,'completed',JSON.stringify(g.validation));assert.ok(g.result.proposals?.some(p=>p.action_code==='CREATE_CHANNEL_CONTENT'));assert.equal(g.validation.status,'passed');
 }
 assert.deepEqual(c.prepare('PRAGMA foreign_key_check').all(),[]);report.status='passed';save('report',report);console.log(JSON.stringify({status:report.status,db_file:dbFile,priority_channel:report.comparison.priority_channel,prompt_bytes:report.prompt_bytes,generation:report.generation?.status}));
}catch(e){report.status='failed';report.error=e.message;save('report',report);console.error(e.message);process.exitCode=1;}finally{c.close();}
