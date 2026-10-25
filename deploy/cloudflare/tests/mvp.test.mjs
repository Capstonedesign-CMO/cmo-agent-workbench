import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('MVP shows validation reasons, escapes model text and offers no execution on failures', () => {
  const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
  const functionBody=source.slice(source.indexOf('function generationFailure('),source.indexOf('function contentHome('));
  const context=vm.createContext({esc:s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')});
  vm.runInContext(functionBody,context);
  const html=context.generationFailure({status:'validation_failed',validation:{issues:[{
    code:'UNKNOWN_REFERENCE',message:'현재 Context에 없는 연결값 <script>',path:'/result/observations/1/context_refs/0'}]}});
  assert.match(html,/근거 연결 오류/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/\/result\/observations\/1\/context_refs\/0/);
  assert.match(html,/조건 수정/);
  assert.doesNotMatch(html,/data-live-choice|<script>/);
  const failed=context.generationFailure({status:'provider_failed',error_code:'MODEL_HTTP_503'});
  assert.match(failed,/MODEL_HTTP_503/);
  assert.match(failed,/같은 조건으로 다시 시도/);
  assert.match(failed,/조건을 다시 입력하지 않고/);
  assert.doesNotMatch(failed,/data-live-choice/);
});

test('retry uses the saved Context instead of resetting seller conditions',async()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const code=source.slice(source.indexOf('async function retryGeneration('),source.indexOf('function choiceDialog('));
 const calls=[];const saved={context_id:'ctx_saved'},done={generation_id:'g_new',context_id:'ctx_saved',status:'completed'};
 const state={screen:'decision-result',current:{context_id:'ctx_saved',status:'provider_failed'},answers:{capacity:'0',needs:'keep'}};
 const context=vm.createContext({state,liveContext:saved,$:()=>({innerHTML:''}),loading:()=>'',CMOGeneration:{run:async(c,options)=>{calls.push({c,options});state.current=done;return done;}},refreshLiveRecords:async()=>{},render:()=>{},toast:()=>{}});
 vm.runInContext(code,context);await context.retryGeneration();
 assert.equal(calls.length,1);assert.equal(calls[0].c,saved);assert.equal(calls[0].options.fresh,true);
 assert.equal(state.answers.capacity,'0');assert.equal(state.answers.needs,'keep');assert.equal(state.current.status,'completed');

});


test('execution plan rendering distinguishes checks from changes and escapes quoted source', () => {
  const ctx = vm.createContext({window: {}});
  vm.runInContext(fs.readFileSync('../../src/cmo_context/web/execution-plan.js', 'utf8'), ctx);
  const proposal = {parameters: {price_won: '35000'}, execution_plan: {mode: 'change', target: '주문 제작 안내 문단',
    current_text: '<img src=x onerror=alert(1)>', replacement_text: '이 상품은 주문 후 제작합니다.',
    checks_before_execution: [], completion_check: '저장된 문구 확인', record_fields: ['실제 변경 문구'],
    follow_up_metric_refs: ['/analysis/orders/initial_quantity']}};
  const html = ctx.window.CMOExecutionPlan.render(proposal, {analysis: {orders: {initial_quantity: {label: '최초 주문 수량'}}}});
  assert.match(html, /이 문구로 변경/);assert.match(html, /완료 기준/);assert.match(html, /최초 주문 수량/);
  assert.match(html, /&lt;img/);assert.doesNotMatch(html, /<img src=x/);assert.match(html, /35000원/);
  proposal.execution_plan.mode = 'check';proposal.execution_plan.replacement_text = null;
  const check = ctx.window.CMOExecutionPlan.render(proposal, null);
  assert.match(check, /수정 전 확인 작업/);assert.doesNotMatch(check, /이 문구로 변경/);
  assert.match(ctx.window.CMOExecutionPlan.render({}, null), /이전 규격/);
});


test('MVP catalog renders even when question settings and model health are unavailable',async()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const question=source.slice(source.indexOf('async function loadLiveQuestions('),source.indexOf('const liveProduct='));
 const startup=source.slice(source.indexOf('function storeLoading(){'),source.indexOf('function overview('))+source.slice(source.indexOf('async function liveInit(){'),source.lastIndexOf('liveInit();'));
 const app={innerHTML:''},state={screen:''},products=[],calls=[];let rendered=0;
 const ctx=vm.createContext({state,PRODUCTS:products,$:()=>app,header:()=>{},render:()=>{rendered++;},esc:String,
   CMOQuestions:{refresh:async()=>{throw Error('운영 질문 기준을 불러오지 못했습니다');}},
   liveApi:async route=>{calls.push(route);if(route==='/health')throw Error('offline');if(route==='/mvp/catalog')return {items:[{product_id:'1',product_ref:'N1',name:'실제 상품',metrics:{paid_quantity:{previous:'2',recent:'1'}}}]};throw Error('unexpected '+route);}});
 vm.runInContext("let liveQuestionsReady=false,liveQuestionsError='',liveQuestionsLoading=null,liveCatalog=null,liveHealth=null;"+question+startup,ctx);
 await ctx.liveInit();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(rendered,1);assert.equal(products[0].id,'1');assert.equal(state.screen,'overview');
 assert.deepEqual(calls.sort(),['/health','/mvp/catalog']);assert.doesNotMatch(app.innerHTML,/자료 연결 확인/);
 assert.equal(vm.runInContext('liveQuestionsReady',ctx),false);assert.match(vm.runInContext('liveQuestionsError',ctx),/운영 질문/);
});

test('catalog loading failure offers a working retry',async()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const startup=source.slice(source.indexOf('function storeLoading(){'),source.indexOf('function overview('))+source.slice(source.indexOf('async function liveInit(){'),source.lastIndexOf('liveInit();'));
 const app={innerHTML:''},button={},state={},products=[];let requests=0,rendered=0;
 const ctx=vm.createContext({state,PRODUCTS:products,$:id=>id==='#reload-catalog'?button:app,header:()=>{},render:()=>{rendered++;},esc:String,loadLiveQuestions:()=>{},
   liveApi:async route=>{if(route==='/health')return {};if(++requests===1)throw Error('temporary 503');return {items:[]};}});
 vm.runInContext('let liveCatalog=null,liveHealth=null;'+startup,ctx);await ctx.liveInit();
 assert.match(app.innerHTML,/다시 불러오기/);assert.equal(rendered,0);await button.onclick();assert.equal(rendered,1);
});

test('brief form cannot generate until analysis and question criteria are loaded',async()=>{
 const ctx=vm.createContext({window:{},Map,String,Number,Date,
  liveApi:async()=>{throw Error('질문 요청 실패');},bread:()=>'',shortName:()=>'',steps:()=>''});
 vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/product-detail.js','utf8'),ctx);
 const detail=ctx.window.CMOProductDetail;
 assert.match(detail.render({id:'1'},''),/brief-reload/);
 assert.doesNotMatch(detail.render({id:'1'},''),/analysis-form|type="submit"/);
 await assert.rejects(detail.load('1'),/질문 요청 실패/);
 assert.doesNotMatch(detail.render({id:'1'},''),/analysis-form|type="submit"/);
});

test('plain-text service errors show a readable message instead of a JSON parsing error',async()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const ctx=vm.createContext({fetch:async()=>new Response('',{status:503}),setTimeout:fn=>fn()});
 vm.runInContext(source.slice(source.indexOf('async function liveApi('),source.indexOf('async function loadLiveQuestions(')),ctx);
 await assert.rejects(ctx.liveApi('/mvp/catalog'),/서버가 잠시 응답하지 않습니다/);
});

test('advertising-ranked cards show click evidence and observed zero is not missing',()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const code=source.slice(source.indexOf('function prioritySummary('),source.indexOf('const livePhoto='));
 const ctx=vm.createContext({fmt:v=>String(v)});vm.runInContext(code,ctx);
 const row={selection:{low_baseline:true,suppressed_signals:[]},signals:[{code:'AD_CLICKS_DOWN'}],metrics:{paid_quantity:{previous:'0',recent:'0',change_percent:null},ad_clicks:{previous:'20',recent:'10',change_percent:'-50'}}};
 assert.equal(ctx.prioritySummary(row,'최초 주문 수량').label,'광고 클릭');
 assert.equal(ctx.prioritySummary(row,'최초 주문 수량').value,'-50%');
 assert.equal(ctx.prioritySummary(row,'최초 주문 수량').badge,'광고 반응 점검');
 row.signals=[];assert.equal(ctx.prioritySummary(row,'최초 주문 수량').value,'0 → 0개');
 row.selection.low_baseline=false;row.metrics.paid_quantity={previous:'10',recent:'5',change_percent:'-50'};
 row.signals=[{code:'AD_CLICKS_DOWN'}];assert.equal(ctx.prioritySummary(row,'최초 주문 수량').label,'최초 주문 수량');
 row.selection.suppressed_signals=['ORDER_QUANTITY_DOWN'];assert.equal(ctx.prioritySummary(row,'최초 주문 수량').label,'광고 클릭');
});


test('temporary read failures recover but model and seller writes are never replayed',async()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const code=source.slice(source.indexOf('async function liveApi('),source.indexOf('async function loadLiveQuestions('));
 for(const [path,body,retry] of [['/mvp/catalog',undefined,true],['/mvp/products/123/context',{seller_conditions:{}},true],['/generations',{context_id:'ctx_saved'},false],['/executions',{state:'executed'},false]]){
  let calls=0;const ctx=vm.createContext({setTimeout:fn=>fn(),fetch:async()=>{calls++;return calls===1?new Response('',{status:503}):Response.json({ok:true});}});
  vm.runInContext(code,ctx);
  if(retry){assert.equal((await ctx.liveApi(path,body)).ok,true);assert.equal(calls,2);}
  else{await assert.rejects(ctx.liveApi(path,body),/서버가 잠시/);assert.equal(calls,1);}
 }
});
test('read retries are bounded and authentication errors fail immediately',async()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const code=source.slice(source.indexOf('async function liveApi('),source.indexOf('async function loadLiveQuestions('));
 for(const [status,expected] of [[503,3],[401,1],[422,1]]){
  let calls=0;const ctx=vm.createContext({setTimeout:fn=>fn(),fetch:async()=>{calls++;return Response.json({detail:'API error'},{status});}});
  vm.runInContext(code,ctx);await assert.rejects(ctx.liveApi('/mvp/catalog'),/API error/);assert.equal(calls,expected);
 }
});
test('connection failure during a read recovers on the next response',async()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const code=source.slice(source.indexOf('async function liveApi('),source.indexOf('async function loadLiveQuestions('));
 let calls=0;const ctx=vm.createContext({setTimeout:fn=>fn(),fetch:async()=>{if(++calls===1)throw new TypeError('network unavailable');return Response.json({ok:true});}});
 vm.runInContext(code,ctx);assert.equal((await ctx.liveApi('/mvp/catalog')).ok,true);assert.equal(calls,2);
});

test('judge response failures offer retry without blaming seller answers; actual quality rejection stays distinct',()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const code=source.slice(source.indexOf('function generationFailure('),source.indexOf('function contentHome('));
 const ctx=vm.createContext({esc:s=>String(s).replace(/</g,'&lt;')});vm.runInContext(code,ctx);
 const unavailable=ctx.generationFailure({status:'validation_failed',validation:{issues:[{code:'QUALITY_REVIEW_UNAVAILABLE',message:'failed',path:'/result'}]}});
 assert.match(unavailable,/판매자 답변 문제가 아니에요/);assert.match(unavailable,/같은 조건으로 다시 시도/);assert.doesNotMatch(unavailable,/data-live-choice/);
 const weak=ctx.generationFailure({status:'validation_failed',validation:{issues:[{code:'WEAK_JUSTIFICATION',message:'개선 효과 근거 부족',path:'/result/proposals/0'}]}});
 assert.match(weak,/실행할 이유·개선 내용이 부족함/);assert.doesNotMatch(weak,/품질 검토 응답 오류|id="retry-generation"/);
});

test('weekly home includes all products and catalog keeps its dedicated analysis route',()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const sandbox=vm.createContext({liveCatalog:{source_mode:'capture',items:[],recent:{days:28,start:'2026-09-15',end:'2026-10-12'},previous:{days:28},product_snapshot_at:'2026-10-12',ranking_basis:'변화'},CMOWeekly:{ready:()=>true,render:()=>'<section>WEEKLY_TASK_ONLY</section>'},CMOStore:{summary:()=>'<p>CATALOG_SUMMARY_ONLY</p>'},esc:String,collectionLabel:()=>null,storeLoading:()=>'',prioritySummary:()=>{}});
 vm.runInContext(source.slice(source.indexOf('function overview('),source.indexOf('function aside(')),sandbox);
 const tasks=sandbox.overview(),catalog=sandbox.overview(true);
 assert.match(tasks,/WEEKLY_TASK_ONLY/);assert.match(tasks,/<table>/);assert.doesNotMatch(tasks,/CATALOG_SUMMARY_ONLY/);assert.match(tasks,/data-nav="catalog"/);
 assert.match(catalog,/<table>|CATALOG_SUMMARY_ONLY/);assert.doesNotMatch(catalog,/WEEKLY_TASK_ONLY/);
 const app=fs.readFileSync('../../src/cmo_context/web/mvp/app.js','utf8');assert.match(app,/catalog:\(\)=>overview\(true\)/);assert.match(app,/back='catalog'/);
});
test('historical metric overflow is one actionable error with same-context retry',()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/mvp/live.js','utf8');
 const ctx=vm.createContext({esc:v=>String(v)});vm.runInContext(source.slice(source.indexOf('function generationFailure('),source.indexOf('function contentHome(')),ctx);
 const html=ctx.generationFailure({status:'validation_failed',validation:{issues:[{code:'SCHEMA_INVALID',path:'/result/proposals/0/execution_plan/follow_up_metric_refs',message:'invalid maxItems'},{code:'SCHEMA_INVALID',path:'/result',message:'invalid required'}]}});
 assert.match(html,/최대 3개/);assert.match(html,/retry-generation/);assert.doesNotMatch(html,/invalid maxItems|invalid required/);
 const separate=ctx.generationFailure({status:'validation_failed',validation:{issues:[{code:'SCHEMA_INVALID',path:'/result/proposals/0/execution_plan/follow_up_metric_refs',message:'다음 확인 지표는 최대 3개여야 합니다.'},{code:'SCHEMA_INVALID',path:'/result',message:'필수 항목이 빠졌습니다: observations'}]}});
 assert.match(separate,/observations/);
});
