import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {contentLab} from '../content-lab.mjs';

function fixture() {
 const sql=new DatabaseSync(':memory:');
 for(const filename of ['content-lab.sql','content-lab-persona.sql']){
  sql.exec(readFileSync(new URL('../'+filename,import.meta.url),'utf8'));
 }
 const storage={
  prepare(query){
   const statement=sql.prepare(query);
   return {bind(...params){return {
    first:async()=>statement.get(...params),
    all:async()=>({results:statement.all(...params)}),
    run:async()=>({meta:statement.run(...params)}),
    execute:()=>statement.run(...params),
   };}};
  },
  async batch(statements){
   sql.exec('BEGIN');
   try{const results=statements.map(statement=>statement.execute());sql.exec('COMMIT');return results;}
   catch(error){sql.exec('ROLLBACK');throw error;}
  },
 };
 const now=new Date().toISOString();
 const insert=sql.prepare("INSERT INTO content_lab_runs VALUES (?,?,?,?,'completed',?)");
 const post=(variant,overrides={})=>{
  const id=crypto.randomUUID();
  insert.run(id,now,now.slice(0,10),'hash',JSON.stringify({
   id,variant,product_id:'100',product_name:'독서대',channel:'blog',snapshot_id:'capture',source_end:'2026-11-04',created_at:now,
   goal:'링크 방문',audience:'책 읽는 사람',use_metrics:false,
   guideline:'문안 테스트 입력에는 포함하지 않음',
   copy:{title:variant+' 제목',body:variant+'의 문안',cta:'더 보기'},...overrides,
  }));
  return id;
 };
 const calls=[];
 const env={WORKBENCH_RUNS:storage,OPENAI_API_KEY:'mock',CONTENT_PERSONA_FETCH:async(url,options)=>{
  calls.push(JSON.parse(options.body));
  return Response.json({usage:{prompt_tokens:200,completion_tokens:20},
   choices:[{message:{content:'{"decision":"click"}'}}]});
 }};
 const request=async(route,body)=>{
  const res=await contentLab(new Request('https://private/content/lab/persona/'+route,body===undefined?{}:
   {method:'POST',body:JSON.stringify(body)}),env);
  return {status:res.status,data:await res.json()};
 };
 return {post,calls,request,sql,env};
}

test('persona compares saved copies with matched readers and persists both judgments',async()=>{
 const {post,calls,request}=fixture();
 const a=post('A'),b=post('B');
 const inputs={post_ids:[a,b],personas:20,budget_cents:100,id:crypto.randomUUID()};
 const listed=await request('posts?product_id=100&channel=blog');
 assert.equal(listed.data.items.length,2);
 assert.ok(!listed.data.items[0].copy);
 const quote=await request('quote',inputs);
 assert.equal(quote.data.count,80);
 assert.equal(calls.length,0);
 assert.equal((await request('start',inputs)).data.processed,0);
 assert.equal((await request('start',inputs)).data.processed,0);
 assert.equal((await request('start',{...inputs,budget_cents:101})).status,409);
 let result;
 do{
  result=(await request('step',{id:inputs.id})).data;
 }while(result.status==='ready');
 assert.equal(result.status,'completed');
 assert.equal(calls.length,80);
 assert.equal(result.valid,80);
 assert.deepEqual(result.scores[a],{opening:{yes:20,n:20},link:{yes:20,n:20}});
 assert.deepEqual(result.scores[b],result.scores[a]);
 assert.deepEqual(result.evaluation_vectors[a].values,[1,1]);
 assert.deepEqual((await request('tests/'+inputs.id)).data.evaluation_vectors[a],result.evaluation_vectors[a]);
 assert.equal(calls[0].messages[0].content.split('\n\n')[0],calls[1].messages[0].content.split('\n\n')[0]);
 assert.match(calls[0].messages[0].content,/A 제목$/);
 assert.doesNotMatch(calls[0].messages[0].content,/링크 방문|작성|A의 문안/);
 assert.match(calls[2].messages[0].content,/A의 문안/);
 assert.equal((await request('tests/'+inputs.id)).data.valid,80);
 assert.equal((await request('step',{id:inputs.id})).data.valid,80);
 assert.equal(calls.length,80);
});

test('persona rejects mixed snapshots and duplicate variants',async()=>{
 const {post,request}=fixture();
 const a=post('A');
 for(const b of [post('A'),post('B',{snapshot_id:'older'}),post('B',{audience:null})]){
  assert.equal((await request('quote',{post_ids:[a,b],personas:100,budget_cents:100})).status,422);
 }
});

test('the full comparison accepts five guideline variants, including C and C+',async()=>{
 const {post,request,calls}=fixture();
 const variants=['A','B','C','C+','D'];
 const result=await request('quote',{post_ids:variants.map(variant=>post(variant)),personas:20,budget_cents:100});
 assert.equal(result.status,200);
 assert.equal(result.data.count,200);
 assert.deepEqual(result.data.posts.map(post=>post.variant),variants);
 assert.equal(calls.length,0);
});

test('link comparison sends the same copy and reader with only the URL changed',async()=>{
 const {post,calls,request,env}=fixture();
 const actual='https://smartstore.naver.com/imwood/products/2001';
 const testUrl='https://cmo.example/p';
 const a=post('A',{product_url:actual});
 const input={post_ids:[a],mode:'link_only',personas:20,budget_cents:25,id:crypto.randomUUID()};
 const fake=env.CONTENT_PERSONA_FETCH;
 env.CONTENT_PERSONA_FETCH=async(url,options)=>{
  const response=await (await fake(url,options)).json();
  if(!options.body.includes(actual))response.choices[0].message.content='{"decision":"skip"}';
  return Response.json(response);
 };
 const quote=(await request('quote',input)).data;
 assert.equal(quote.count,40);
 assert.deepEqual(quote.links,{test_link:testUrl,actual_link:actual});
 assert.equal(calls.length,0);
 assert.equal((await request('start',input)).status,200);
 let result;
 do{
  result=(await request('step',{id:input.id})).data;
 }while(result.status==='ready');
 assert.equal(result.status,'completed');
 assert.equal(calls.length,40);
 for(let i=0;i<calls.length;i+=2){
  const first=JSON.stringify(calls[i]), second=JSON.stringify(calls[i+1]);
  assert.notEqual(first.includes(actual),second.includes(actual));
  assert.equal(first.replace(actual,testUrl),second.replace(actual,testUrl));
 }
 assert.deepEqual(result.scores[a],{test_link:{yes:0,n:20},actual_link:{yes:20,n:20}});
 assert.deepEqual(result.comparison,{n:20,actual_only:20,test_only:0});
 const wrong=post('B',{product_url:'https://example.com/product'});
 assert.equal((await request('quote',{...input,post_ids:[wrong]})).status,422);
});

test('concurrent steps reserve once and stop within the approved budget on unconfirmed requests',async()=>{
 const {post,request,env}=fixture();
 const inputs={post_ids:[post('A'),post('B')],personas:100,budget_cents:25,id:crypto.randomUUID()};
 let release;
 const hold=new Promise(resolve=>{release=resolve;});
 let calls=0;
 env.CONTENT_PERSONA_FETCH=async()=>{calls++;await hold;throw new Error('mock interrupted');};
 await request('start',inputs);
 const first=request('step',{id:inputs.id});
 const next=await request('step',{id:inputs.id});
 assert.equal(next.data.status,'running');
 assert.equal(calls,6);
 release();
 let result=(await first).data;
 assert.equal(result.failed,6);
 do{
  result=(await request('step',{id:inputs.id})).data;
 }while(result.status==='ready');
 assert.equal(result.status,'budget_reached');
 assert.equal(result.failed,calls);
 assert.ok(result.accounted_micro<=250000);
});

test('an expired reservation is charged and never resubmitted',async()=>{
 const {post,request,sql,calls}=fixture();
 const id=crypto.randomUUID();
 await request('start',{post_ids:[post('A'),post('B')],personas:20,budget_cents:25,id});
 sql.prepare('UPDATE content_lab_persona_tests SET cursor=6,reserved_micro=30000,lease_until=1 WHERE id=?').run(id);
 const result=(await request('step',{id})).data;
 assert.equal(result.processed,12);
 assert.equal(result.valid,6);
 assert.equal(result.failed,6);
 assert.equal(result.accounted_micro,34200);
 assert.equal(calls.length,6);
});
