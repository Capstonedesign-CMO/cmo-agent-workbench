import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
const source=fs.readFileSync('../../src/cmo_context/web/mvp/generation.js','utf8');
function harness(fetch){const actions=[],state={screen:'overview',current:null};const c={window:{},state,liveRecordData:{generations:[]},records:[],liveContext:null,legacyProduct:id=>({id}),navigate:view=>{state.screen=view;actions.push(view);},render:()=>actions.push('render'),toast:t=>actions.push(t),document:{querySelector:()=>null},setInterval,clearInterval,setTimeout,clearTimeout,AbortController,TextDecoder,Uint8Array,Response,fetch,Date,console};vm.createContext(c);vm.runInContext(source,c);return {c,actions,api:c.window.CMOGeneration};}
test('client merges split Korean chunks, shares one POST and preserves navigation away',async()=>{
 let controller,calls=0;const response=new Response(new ReadableStream({start(c){controller=c;}}),{headers:{'Content-Type':'application/x-ndjson'}}),h=harness(async()=>{calls++;return response;}),context={context_id:'ctx_test',product:{product_id:'p'}};
 const one=h.api.run(context),two=h.api.run(context);const encode=new TextEncoder(),pending={generation_id:'g',product_id:'p',status:'pending',created_at:new Date().toISOString(),progress:{stage:'generating'}};
 const line=encode.encode(JSON.stringify({type:'started',record:pending})+'\n');controller.enqueue(line.slice(0,19));controller.enqueue(line.slice(19));await new Promise(setImmediate);assert.equal(h.c.state.screen,'decision-result');assert.equal(calls,1);
 h.c.state.screen='catalog';const done={...pending,status:'completed',progress:null,result:{type:'proposals',proposals:[{title:'한글 실행안'}]}};const final=encode.encode(JSON.stringify({type:'result',record:done})+'\n');for(let i=0;i<final.length;i+=7)controller.enqueue(final.slice(i,i+7));controller.close();
 await Promise.all([one,two]);assert.equal(h.c.state.screen,'catalog');assert.equal(h.c.liveRecordData.generations.length,1);assert.equal(h.c.liveRecordData.generations[0].result.proposals[0].title,'한글 실행안');assert.equal(calls,1);assert.equal(h.actions.filter(x=>x==='decision-result').length,1);
});
test('JSON errors are displayed without silently replaying a paid POST',async()=>{let calls=0;const h=harness(async()=>{calls++;return Response.json({detail:'입력 크기 제한'},{status:422});});await assert.rejects(h.api.run({context_id:'ctx'}),/입력 크기 제한/);assert.equal(calls,1);assert.equal(h.c.state.screen,'overview');});
function fastHarness(fetch){
 const h=harness(fetch);h.c.queueMicrotask=queueMicrotask;h.c.esc=s=>s;
 h.c.setTimeout=(fn,ms)=>setTimeout(fn,ms===4000?5:ms===12000?20:ms===300000?2000:ms);
 return h;
}
const pending=()=>({generation_id:'g',context_id:'ctx',product_id:'p',status:'pending',created_at:new Date().toISOString()});
test('saved result replaces a stuck but still open stream without a second POST',async()=>{
 const p=pending();let posts=0,gets=0;
 const h=fastHarness(async(url,init)=>{if(init.method==='POST'){posts++;return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(JSON.stringify({type:'started',record:p})+'\n'));}}),{headers:{'Content-Type':'application/x-ndjson'}});}gets++;return Response.json({...p,status:'completed',result:{type:'proposals'}});});
 const record=await h.api.run({context_id:'ctx'});assert.equal(record.status,'completed');assert.equal(h.c.state.current.status,'completed');assert.equal(posts,1);assert.equal(gets,1);
});
test('a transient status outage recovers by GET and never repeats model generation',async()=>{
 const p=pending();let posts=0,gets=0;
 const h=fastHarness(async(url,init)=>{if(init.method==='POST'){posts++;return Response.json(p);}if(++gets===1)throw Error('offline');return Response.json({...p,status:'completed'});});
 assert.equal((await h.api.run({context_id:'ctx'})).status,'completed');assert.equal(posts,1);assert.equal(gets,2);
});
test('repeated status failures stop the spinner and expose a read-only recovery button',async()=>{
 const p=pending();let posts=0,gets=0;
 const h=fastHarness(async(url,init)=>{if(init.method==='POST'){posts++;return Response.json(p);}gets++;throw Error('offline');});
 await assert.rejects(h.api.run({context_id:'ctx'}),/연결이 끊겨/);
 const panel=h.api.panel(p);assert.match(panel,/aria-busy="false"/);assert.match(panel,/저장된 결과 확인/);assert.doesNotMatch(panel,/generation-spinner/);assert.equal(posts,1);assert.equal(gets,3);
});
test('reopening a pending record resumes status reads without generating again',async()=>{
 const p=pending();let callback,gets=0;
 const h=fastHarness(async(url,init)=>{assert.equal(init.method,undefined);gets++;return Response.json({...p,status:'completed'});});
 h.c.state.current=p;h.c.state.screen='decision-result';h.c.document.querySelector=selector=>selector==='#generation-reconnect'?{addEventListener:(type,fn)=>callback=fn}:null;
 h.api.bind();await new Promise(r=>setTimeout(r,30));assert.equal(gets,1);assert.equal(h.c.state.current.status,'completed');
});
