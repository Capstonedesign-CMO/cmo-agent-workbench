import test from 'node:test';import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';import fs from 'node:fs';
import {comparisonInput,modelRequest,parseScores,fingerprint,scoreProduct,startComparison,comparisonStatus,MODELS,jevScore,rankScores,scoreResult} from '../mvp-v2-compare.mjs';
const act=id=>({id,name:id,what:'확인된 문제 점검',not_for:'미확인 조건',case_ids:['E01'],conditions:['검색어 확인'],execution_target_description:'광고 설정',follow_up:{description:'비용·구매 확인'}});
const product=()=>({product_id:'SYNTHETIC',name:'테스트 원목 소품',price:10000,sale_status:'SALE',catalog_version:'0.5',action_catalog_version:'0.3+local',source:{snapshot_id:'test'},cases:[{id:'E01',name:'지출 대비 구매 0',reason:'1만원 지출·구매 0건',evidence_refs:['SYNTH-AD']}],weekly:[1,2,1],metrics:{paid_quantity:{previous:10,recent:5}},ad_period:{recent:{cost:10000,purchase_conversions:0}},actions:[act('AD02'),act('AD05')],comparison_candidates:['AD07','AD05','AD02','CH07','OB02'].map(act),comparison_context:{detail_text:'확인된 원목 소품 설명'}});
const jevAnswer=score=>{const probabilities={'0':0,'1':0,'2':0,'3':0},lo=Math.floor(score),hi=Math.ceil(score);if(lo===hi)probabilities[lo]=1;else{probabilities[lo]=hi-score;probabilities[hi]=score-lo;}return {type:'score',score,probabilities};};
const reply=(provider,ids)=>provider==='jev'?{model:'jev-1.13.0',answers:Object.fromEntries(ids.map((id,i)=>[id,jevAnswer(3-i*.4)])),usage:{input_tokens:200,output_tokens:30}}:{model:MODELS.gpt,status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({scores:Object.fromEntries(ids.map((id,i)=>[id,i===0?.05:3-i*.11]))})}]}],usage:{input_tokens:200,output_tokens:30}};
function database(){const c=new DatabaseSync(':memory:');c.exec(fs.readFileSync(new URL('../mvp-v2-compare.sql',import.meta.url),'utf8'));return {prepare(sql){let args=[];return {bind(...a){args=a;return this;},async first(){return c.prepare(sql).get(...args)||null;},async run(){const r=c.prepare(sql).run(...args);return {meta:{changes:r.changes}};}};},close(){c.close();}};}
test('both model requests share the exact same facts and entire catalog-bound pool, without code ordering or private fields',()=>{
 const p=product();p.customer_email='never-send';p.raw_order_id='never-send';const input=comparisonInput(p),j=modelRequest('jev',input),g=modelRequest('gpt',input);
 assert.deepEqual(JSON.parse(g.input[1].content),j.state);assert.equal(j.state.candidates.length,5);assert.deepEqual(j.state.candidates.map(a=>a.id),['AD02','AD05','AD07','CH07','OB02']);
 assert.ok(!JSON.stringify(input).includes('never-send'));assert.ok(!Object.hasOwn(input,'actions'));assert.equal(g.store,false);
});
test('reject incomplete, extra, missing, nonfinite and out-of-range scores; never silently substitute code',()=>{
 const ids=['AD02','AD05'];for(const provider of ['jev','gpt']){assert.equal(Object.keys(parseScores(provider,reply(provider,ids),ids)).length,2);assert.throws(()=>parseScores(provider,reply(provider,['OTHER']),ids));}
 const j=reply('jev',ids);j.answers.AD02.score=NaN;assert.throws(()=>parseScores('jev',j,ids));j.answers.AD02.score=4;assert.throws(()=>parseScores('jev',j,ids));
 const g=reply('gpt',ids);g.status='incomplete';assert.throws(()=>parseScores('gpt',g,ids));
});
test('fingerprint changes with source evidence, candidate definitions, product context and provider',async()=>{
 const p=product(),k=await fingerprint(p,'jev');assert.notEqual(k,await fingerprint(p,'gpt'));
 for(const mutate of [x=>x.name+=' 변경',x=>x.cases[0].reason+=' 변경',x=>x.comparison_candidates[0].what+=' 변경',x=>x.source.snapshot_id='next']){const q=structuredClone(p);mutate(q);assert.notEqual(k,await fingerprint(q,'jev'));}
});
test('scores are locally ranked into at most four original previews; HTTP failures have no retries',async()=>{
 for(const provider of ['jev','gpt']){let calls=0;const p=product(),ids=comparisonInput(p).candidates.map(x=>x.id),result=await scoreProduct(p,provider,{OPENAI_API_KEY:'test-only',OPENCODE_API_KEY:'test-only',MODEL_FETCH:async(_,r)=>{calls++;assert.equal(r.redirect,'manual');return Response.json(reply(provider,ids));}});assert.equal(calls,1);assert.equal(result.action_ids.length,4);assert.ok(result.action_ids.every(id=>ids.includes(id)));assert.equal(result.model_called,true);}
 let calls=0;await assert.rejects(scoreProduct(product(),'jev',{OPENCODE_API_KEY:'test-only',MODEL_FETCH:async()=>{calls++;return new Response('',{status:429});}}));assert.equal(calls,1);
});
test('atomic persistent reservation deduplicates concurrent tabs and persists final result across later reads',async()=>{
 const db=database(),p=product(),tasks=[];let calls=0;const env={DB:db,OPENCODE_API_KEY:'test-only',MODEL_FETCH:async()=>{calls++;return Response.json(reply('jev',comparisonInput(p).candidates.map(a=>a.id)));}},ctx={waitUntil(t){tasks.push(t);}};
 const [a,b]=await Promise.all([startComparison(p,'jev',env,ctx),startComparison(p,'jev',env,ctx)]);assert.equal(a.status,'pending');assert.ok(['pending','completed'].includes(b.status));assert.equal(tasks.length,1);await Promise.all(tasks);assert.equal(calls,1);
 const c=await startComparison(p,'jev',env,ctx);assert.equal(c.status,'completed');assert.equal(c.cached,true);assert.equal(calls,1);assert.equal((await comparisonStatus(db,await fingerprint(p,'jev'))).action_ids.length,4);db.close();
});
test('a failed paid response is saved; refreshing never makes an automatic retry',async()=>{
 const db=database(),p=product(),tasks=[];let calls=0;const env={DB:db,OPENAI_API_KEY:'test-only',MODEL_FETCH:async()=>{calls++;return new Response('',{status:502});}},ctx={waitUntil(t){tasks.push(t);}};
 await startComparison(p,'gpt',env,ctx);await Promise.all(tasks);const r=await startComparison(p,'gpt',env,ctx);assert.equal(r.status,'failed');assert.equal(calls,1);db.close();
});


test('native Worker fetch keeps its global receiver and never forwards credentials on redirects',async()=>{
 const original=globalThis.fetch,p=product(),ids=comparisonInput(p).candidates.map(a=>a.id);let calls=0;
 try{globalThis.fetch=async function(_,r){assert.equal(this,globalThis);assert.equal(r.redirect,'manual');calls++;return Response.json(reply('jev',ids));};
 const result=await scoreProduct(p,'jev',{OPENCODE_API_KEY:'test-only'});assert.equal(result.status,'completed');assert.equal(calls,1);
 }finally{globalThis.fetch=original;}
});


test('Jev preserves native continuous scores instead of modal grades or rounding',()=>{
 assert.equal(jevScore({score:1.95,probabilities:{'0':.35,'1':0,'2':0,'3':.65}}),1.95);
 assert.equal(jevScore({score:1.5,probabilities:{'0':0,'1':.5,'2':.5,'3':0}}),1.5);
 assert.throws(()=>jevScore({score:2,probabilities:{'0':0,'1':0,'2':.2,'3':.2}}));
 const ids=['AD02','AD05'],jev=parseScores('jev',{model:'jev-1.13.0',answers:{AD02:jevAnswer(2.05),AD05:jevAnswer(2.45)}},ids);assert.deepEqual(rankScores(jev,ids),['AD05','AD02']);
 assert.deepEqual(rankScores({AD05:2.451,AD02:2.449}),['AD05','AD02']);assert.deepEqual(rankScores({AD05:2.45,AD02:2.45}),['AD02','AD05']);
});
test('cached Jev probabilities restore precise ranking without another call or time rewrite',()=>{
 const old={status:'completed',model_called:true,model:MODELS.jev,scores:{AD05:2,AD02:2},provider_scores:{AD05:{expected_score:2.45,probabilities:jevAnswer(2.45).probabilities},AD02:{expected_score:2.05,probabilities:jevAnswer(2.05).probabilities}},seconds:.619,created_at:'original-time',grading_version:'common-ordinal-0-3.v1'};
 const updated=scoreResult(old);assert.equal(updated.scoring_version,'continuous-0-3.v1');assert.equal(updated.seconds,old.seconds);assert.equal(updated.created_at,old.created_at);assert.deepEqual(updated.action_ids,['AD05','AD02']);assert.deepEqual(updated.scores,{AD05:2.45,AD02:2.05});assert.deepEqual(updated.tied_groups,[]);assert.equal(updated.grading_version,undefined);
});
test('GPT accepts decimal values on the same anchors; its new request cannot reuse old integer-only cache',async()=>{
 const input=comparisonInput(product()),r=modelRequest('gpt',input);assert.deepEqual(r.text.format.schema.properties.scores.properties.AD02,{type:'number',minimum:0,maximum:3});
 const raw=reply('gpt',['AD02','AD05']);assert.equal(parseScores('gpt',raw,['AD02','AD05']).AD02,.05);
 const p=product(),oldBody=JSON.stringify({version:'mvp-v2-score.2',provider:'gpt',model:MODELS.gpt,catalog:p.catalog_version,action_catalog:p.action_catalog_version,snapshot:p.source.snapshot_id,input});
 const oldHash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(oldBody)))].map(x=>x.toString(16).padStart(2,'0')).join('');assert.notEqual(await fingerprint(p,'gpt'),oldHash);
});
