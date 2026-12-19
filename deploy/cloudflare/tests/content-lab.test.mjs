import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {contentLab} from '../content-lab.mjs';
import gateway,{sessionCookie} from '../gateway.mjs';

const productId='10016210322';
function d1(sql) {
 return {prepare(q){const stmt=sql.prepare(q);return {bind(...args){return {
  all:async()=>({results:stmt.all(...args)}),first:async()=>stmt.get(...args)||null,
  run:async()=>({meta:stmt.run(...args)}),
 };},all:async()=>({results:stmt.all()})};}};
}
function fixture() {
 const sql=new DatabaseSync(':memory:');
 sql.exec(`CREATE TABLE collector_snapshots (id TEXT, body TEXT);
  CREATE TABLE stores (store_id TEXT,store_url TEXT);
  CREATE TABLE collector_active (store_id TEXT, snapshot_id TEXT);
  CREATE TABLE collector_products (product_id TEXT, snapshot_id TEXT, body TEXT);`);
 sql.prepare('INSERT INTO collector_active VALUES (?,?)').run('imwood','local');
 sql.prepare('INSERT INTO collector_snapshots VALUES (?,?)').run('local',JSON.stringify({
  id:'local',snapshot_id:'source-local',end:'2026-11-04',collected_at:'2026-11-05',product_ids:[productId],
  ad_inventory:[{landing_urls:['https://smartstore.naver.com/imwood']}],
 }));
 sql.prepare('INSERT INTO collector_products VALUES (?,?,?)').run(productId,'local',JSON.stringify({
  context:{product:{name:'원목 독서대',detail_text:'접이식, 문의 010-1111-2222',price:'1000',channel_product_ids:['2001']},periods:{recent:{start:'2026-10-08',end:'2026-11-04'}},
   analysis:{orders:{initial_quantity:{previous:'2',recent:'3'}},advertising:{status:'partial'}}},
  private_order_id:'never forward',
 }));
 return {sql,DB:d1(sql)};
}

test('shared content lab pins live source, minimizes preview data and stores each generation once',async()=>{
 const {sql,DB}=fixture();
 const storage=new DatabaseSync(':memory:');
 storage.exec(readFileSync(new URL('../content-lab.sql',import.meta.url),'utf8'));
 const calls=[];
 const env={DB,WORKBENCH_RUNS:d1(storage),OPENAI_API_KEY:'mock-test-key',CONTENT_LAB_FETCH:async(url,options)=>{
  calls.push(JSON.parse(options.body));
  return Response.json({status:'completed',usage:{input_tokens:123,output_tokens:30},
   output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({title:'독서대',body:'접어 둘 수 있어요.',cta:'상세 보기'})}]}]});
 }};
 const request=(route,body)=>contentLab(new Request('https://private/content/lab/'+route,body?{method:'POST',body:JSON.stringify(body)}:{}),env);
 const setup=await (await request('setup')).json();
 assert.equal(setup.products[0].product_id,productId);
 assert.equal(setup.snapshot.recent.end,'2026-11-04');
 const product=await (await request('products/'+productId)).json();
 assert.equal(product.product_url,'https://smartstore.naver.com/imwood/products/2001');
 assert.equal(product.analytics.ad_clicks,null);
 assert.doesNotMatch(product.facts.detail,/010-1111-2222/);
 const base={product_id:productId,channel:'blog',variant:'D',guideline:'독서 장면부터',goal:'방문'};
 const preview=await (await request('preview',base)).json();
 assert.ok(!JSON.parse(preview.messages[1].content).analytics);
 assert.doesNotMatch(JSON.stringify(preview),/private_order_id/);
 assert.doesNotMatch(JSON.stringify(preview),/smartstore\.naver\.com/);
 const input={...base,request_id:crypto.randomUUID(),use_metrics:true};
 const result=await request('generate',input);
 assert.equal(result.status,200);
 const output=await result.json();
 assert.equal(output.copy.title,'독서대');
 assert.equal(output.product_url,product.product_url);
 assert.equal((await request('generate',input)).status,200);
 assert.equal((await request('generate',{...input,goal:'다른 목표'})).status,409);
 assert.equal(calls.length,1);
 assert.equal(JSON.parse(calls[0].input[1].content).analytics.paid_quantity.recent,'3');
 const runs=await (await request('runs')).json();
 assert.equal(runs.items[0].variant,'D');
 const saved=await (await request('runs/'+input.request_id)).json();
 assert.equal(saved.product_url,product.product_url);
 storage.prepare("UPDATE content_lab_runs SET body=json_remove(body,'$.product_url') WHERE id=?").run(input.request_id);
 assert.equal((await (await request('runs/'+input.request_id)).json()).product_url,product.product_url);
 assert.equal(saved.guideline,'독서 장면부터');
 assert.equal(saved.snapshot_id,'source-local');
 assert.equal(saved.state,'completed');
 const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
 for(let i=0;i<47;i++)storage.prepare("INSERT INTO content_lab_runs VALUES (?,?,?,?,'failed','{}')").run('cap-'+i,today,today,'cap');
 assert.equal((await request('generate',{...base,request_id:crypto.randomUUID()})).status,429);
 assert.equal(calls.length,1);
 sql.close();
 storage.close();
});

test('gateway protects decision and content experiment pages and forwards lab only over the signed service binding',async()=>{
 const password='test-password-long-enough-for-cookie', seen=[];
 const env={WORKBENCH_PASSWORD:password,MVP_V2_SERVICE_KEY:'test-ticket-secret-longer-than-thirty-two',
  ASSETS:{fetch:async r=>new Response(new URL(r.url).pathname)},
  MVP_V2_API:{fetch:async r=>{seen.push(r);return Response.json({ok:true});}},
 };
 const get=(path,headers)=>gateway.fetch(new Request('https://workbench.test'+path,{headers}),env);
 assert.match(await (await get('/content/lab')).text(),/접속 코드/);
 assert.equal((await get('/content/lab/runs')).status,401);
 assert.equal((await get('/workbench-assets/content-lab/reports/summary-100.json')).status,401);
 const headers={Cookie:'__Host-cmo-session='+await sessionCookie(password)};
 assert.equal(await (await get('/workbench',headers)).text(),'/workbench-assets/workspace/index.html');
 assert.equal(await (await get('/workbench/content-experiments',headers)).text(),'/workbench-assets/content-lab/reports/sol-abcd-100.html');
 assert.equal((await get('/content/lab/runs',headers)).status,200);
 assert.ok(seen[0].headers.has('X-CMO-V2-Ticket'));
 assert.ok(!seen[0].headers.has('Cookie'));
});

test('restored B uses the full attached principles, a separate rubric reviewer and code-first checks',async()=>{
 const {sql,DB}=fixture(),storage=new DatabaseSync(':memory:');
 storage.exec(readFileSync(new URL('../content-lab.sql',import.meta.url),'utf8'));
 const calls=[];
 const copy={title:'',body:'독서대 각도를 맞춰보세요.',cta:'상세에서 규격을 보세요.',hashtags:[],
  plan:{reader:'책을 읽는 독자',desire:'책 받치기',doubts:['각도','높이','크기'],selected_doubts:['각도'],
   hooks:['a','b','c'].map(angle=>({angle,text:'독서대',evidence:'접이식',promise:'각도'})),
   chosen_hook:'a',cta_check_item:'규격'}};
 const env={DB,WORKBENCH_RUNS:d1(storage),OPENAI_API_KEY:'mock-key',CONTENT_LAB_FETCH:async(url,options)=>{
  const body=JSON.parse(options.body);calls.push(body);
  const fields=body.text.format.schema.properties;
  assert.equal(body.model,'gpt-6.1-sol');
  assert.equal(body.reasoning.effort,'low');
  const output=!Object.hasOwn(fields,'title')?
   Object.fromEntries(Object.entries(fields).map(([id,p])=>[id,{verdict:p.properties.verdict.enum[0],reason:'근거'}])):copy;
  return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:50},
    output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(output)}]}]});
 }};
 const request=(route,body)=>contentLab(new Request('https://private/content/lab/'+route,
  body?{method:'POST',body:JSON.stringify(body)}:{}),env);
 const input={product_id:productId,channel:'x',variant:'B',guideline:'추가 조정',goal:'상품 보기'};
 const preview=await (await request('preview',input)).json();
 assert.match(preview.messages[0].content,/content-principles-0\.3-draft/);
 assert.ok(preview.messages[0].content.length>30000);
 const control=await (await request('preview',{...input,variant:'A'})).json();
 assert.doesNotMatch(control.messages[0].content,/content-principles-0\.3-draft/);
 assert.equal((await request('preview',{...input,channel:'detail'})).status,422);
 const result=await request('generate',{...input,request_id:crypto.randomUUID()});
 assert.equal(result.status,200);
 const saved=await result.json();
 assert.equal(saved.review.status,'reviewed');
 assert.equal(saved.review.rubric_version,'content-evaluation-0.2-draft');
 assert.match(calls[1].input[0].content,/content-evaluation-0\.2-draft/);
 assert.equal(saved.reserved_calls,2);
 const changed=JSON.parse(readFileSync(new URL('../../../config/content-lab/b-principles.json',import.meta.url),'utf8'));
 changed.version='B-edited-test';
 changed.channels.x.format.recommended_weighted_max=999;
 const editedInput={...input,guideline:JSON.stringify(changed)};
 const editedPreview=await (await request('preview',editedInput)).json();
 assert.match(editedPreview.messages[0].content,/"version":"B-edited-test"/);
 assert.doesNotMatch(editedPreview.messages[0].content,/"version":"content-principles-0\.3-draft"/);
 assert.equal((await request('preview',{...input,guideline:'{invalid'})).status,422);
 copy.title='X에서 쓰지 않는 제목';
 const rejected=await (await request('generate',{...editedInput,request_id:crypto.randomUUID()})).json();
 assert.equal(rejected.review.status,'failed');
 assert.equal(rejected.principles_version,'B-edited-test');
 assert.match(rejected.review.code[0].reason,/999/);
 assert.equal(calls.length,3);
 storage.close();sql.close();
});

test('C+ adds only the two selected-channel excerpts and saves their sources',async()=>{
 const {DB}=fixture(),storage=new DatabaseSync(':memory:');
 storage.exec(readFileSync(new URL('../content-lab.sql',import.meta.url),'utf8'));
 const calls=[];
 const env={DB,WORKBENCH_RUNS:d1(storage),OPENAI_API_KEY:'mock-key',CONTENT_LAB_FETCH:async(url,options)=>{
  calls.push(JSON.parse(options.body));
  return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:50},
   output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({title:'독서대',body:'책을 받쳐요.',cta:'자세히 보기'})}]}]});
 }};
 const request=(route,body)=>contentLab(new Request('https://private/content/lab/'+route,
  body?{method:'POST',body:JSON.stringify(body)}:{}),env);
 const input={product_id:productId,channel:'blog',variant:'C',guideline:'같은 지침으로 작성',goal:'상품 보기'};
 const c=await (await request('preview',input)).json();
 const plus=await (await request('preview',{...input,variant:'C+'})).json();
 const {reference_excerpts,...sameInput}=JSON.parse(plus.messages[1].content);
 assert.equal(plus.messages[0].content,c.messages[0].content);
 assert.deepEqual(sameInput,JSON.parse(c.messages[1].content));
 assert.equal(reference_excerpts.length,2);
 assert.match(reference_excerpts[0].excerpt,/칼선/);
 assert.equal(plus.reference_examples[0].source_url,'https://blog.naver.com/withmaking/224324780974');
 const setup=await (await request('setup')).json();
 assert.deepEqual(setup.reference_examples.blog,plus.reference_examples);
 const x=await (await request('preview',{...input,variant:'C+',channel:'x'})).json();
 assert.match(JSON.parse(x.messages[1].content).reference_excerpts[0].excerpt,/pre-order/);
 assert.equal((await request('preview',{...input,variant:'C+',channel:'detail'})).status,422);
 const run=await (await request('generate',{...input,variant:'C+',request_id:crypto.randomUUID()})).json();
 assert.equal(calls.length,1);
 assert.deepEqual(JSON.parse(calls[0].input[1].content).reference_excerpts,reference_excerpts);
 assert.deepEqual(run.reference_examples,plus.reference_examples);
});
