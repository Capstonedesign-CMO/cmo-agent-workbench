// Isolated browser preview. Writes only a separate SQLite file; never contacts production.
import http from 'node:http';import fs from 'node:fs';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';import {webcrypto} from 'node:crypto';
import api from '../deploy/cloudflare/api.mjs';
globalThis.crypto ||= webcrypto;
const root=process.cwd(),cloud=path.join(root,'deploy/cloudflare'),saved=path.join(root,'var/deploy/lifecycle-e2e-20261011'),out=path.join(root,'var/deploy/proposal-flow-20261011');fs.mkdirSync(out,{recursive:true});
const read=n=>JSON.parse(fs.readFileSync(path.join(saved,n+'.json'),'utf8')),source=read('context-source'),pid=source.product.product_id;
const originDB=JSON.parse(fs.readFileSync(path.join(saved,'report.json'),'utf8')).db_file;
const dbFile=path.join(out,'preview.sqlite');if(!fs.existsSync(dbFile))fs.copyFileSync(originDB,dbFile);const c=new DatabaseSync(dbFile);c.exec('PRAGMA foreign_keys=ON');
function stmt(sql,args=[]){return {bind:(...v)=>stmt(sql,v),all:async()=>({results:c.prepare(sql).all(...args)}),run:async()=>{const before=c.prepare('SELECT total_changes() n').get().n;c.prepare(sql).run(...args);return {meta:{changes:c.prepare('SELECT total_changes() n').get().n-before}};}};}
const binding={prepare:sql=>stmt(sql),async batch(items){c.exec('BEGIN');try{const r=[];for(const item of items)r.push(await item.run());c.exec('COMMIT');return r;}catch(e){c.exec('ROLLBACK');throw e;}}};
const original=JSON.parse(fs.readFileSync(path.join(cloud,'.cloud-data/analysis.json'),'utf8'));
const env={DB:binding,CMO_LLM_PROVIDER:'mock',ASSETS:{fetch:async url=>{const n=new URL(url).pathname.slice(1),file=path.join(cloud,'.cloud-data',n);if(n==='analysis.json')return Response.json(original);return fs.existsSync(file)?new Response(fs.readFileSync(file)):new Response('',{status:404});}}};
const template=read('generation'),context=read('initial-context'),records={generations:[],decisions:[],executions:[]};let count=0;
const hold={...template,generation_id:'gen_preview_hold',status:'completed',provider:'화면 테스트',model:'분리된 DB',product_id:pid,result:{type:'hold',message:'수정 가능한 곳만 알려주시면 이어서 제안할게요.',required_information:['상품명과 상세 설명 중 어떤 곳을 수정할 수 있나요?']}};
const finished={...template,generation_id:'gen_preview_proposal',provider:'기존 실제 Gemini 응답',product_id:pid};
for(const g of [hold,finished]){c.prepare('INSERT OR IGNORE INTO generations VALUES (?,?,?)').run(g.generation_id,g.context_id,JSON.stringify(g));}
const copyExample=structuredClone(finished);copyExample.generation_id='gen_preview_copy';copyExample.provider='UI 테스트 예시';copyExample.model='복사·적용 흐름 확인용';
const p=copyExample.result.proposals[0];p.action_code='UPDATE_PRODUCT_DESCRIPTION';p.title='차량·탁상 사용 안내 문구 추가';p.reason='화면 테스트용 변경안입니다. 실제 생성 품질 평가에는 사용하지 않습니다.';p.execution_plan.mode='change';p.execution_plan.target="상세 설명 → '차량용 & 탁상용 십자가입니다.' 문단 바로 아래";p.execution_plan.replacement_text=p.execution_plan.current_text+'\n\n[사용 안내]\n차량과 탁상에 두고 사용할 수 있는 원목 십자가입니다.';
p.execution_plan.checks_before_execution=['기존 상품 안내가 그대로 남아 있는지 확인합니다.'];p.execution_plan.completion_check='지정한 문단 아래에 새 안내가 표시되고 기존 안내가 유지됩니다.';
c.prepare('INSERT OR IGNORE INTO generations VALUES (?,?,?)').run(copyExample.generation_id,copyExample.context_id,JSON.stringify(copyExample));
records.generations=[copyExample,hold];
const catalog=read('catalog');catalog.items=catalog.items.filter(p=>p.product_id===pid);
async function call(route,body){const r=await api.fetch(new Request('http://isolated.test'+route,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),env);return [r.status,await r.json()];}
// Keep saved zeros while exposing a single unknown editing-permission question.
let [status,d]=await call('/mvp/products/'+pid+'/brief');if(status!==200)throw Error(JSON.stringify(d));
await call('/mvp/products/'+pid+'/brief',{revision:d.seller_state.revision,seller_conditions:{...context.seller_conditions,available_actions:null}});
const log=[];
http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://localhost'),route=url.pathname;let body;if(req.method==='POST'){let text='';for await(const chunk of req)text+=chunk;body=JSON.parse(text);}
let result,status=200;
if(route==='/mvp/catalog')result=catalog;
else if(route==='/mvp/records'){const [s,real]=await call(route);status=s;result={...real,generations:records.generations,decisions:real.decisions.filter(d=>d.generation_id.startsWith('gen_preview_')),executions:real.executions.filter(d=>d.generation_id.startsWith('gen_preview_'))};}
else if(route==='/generations'&&req.method==='POST'){const g=finished;records.generations=[g,...records.generations.filter(x=>x.generation_id!==g.generation_id)];result=g;}
else if(route.startsWith('/generations/gen_preview_'))result=route.endsWith('hold')?hold:route.endsWith('copy')?copyExample:finished;
else if(route==='/mvp'||route.startsWith('/workbench-assets/')){const name=route==='/mvp'?'mvp/index.html':route.replace('/workbench-assets/',''),file=path.join(root,'src/cmo_context/web',name);if(!file.startsWith(path.join(root,'src/cmo_context/web')+'/'))throw Error('invalid path');let content=fs.readFileSync(file);if(route==='/mvp')content=Buffer.from(content.toString().replace('<main id="app">','<p style="padding:8px;text-align:center;background:#fff4d8">분리된 DB의 화면 테스트 · 실제 적용 기록이 아닙니다</p><main id="app">'));res.setHeader('Content-Type',({'js':'text/javascript','html':'text/html','css':'text/css','png':'image/png','jpg':'image/jpeg'})[name.split('.').pop()]||'application/octet-stream');res.end(content);return;}
else{[status,result]=await call(req.url,body);}
log.push({route,method:req.method,status});fs.writeFileSync(path.join(out,'requests.json'),JSON.stringify(log,null,2));res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(result));
}catch(e){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({detail:e.message}));}}).listen(8797,'127.0.0.1',()=>console.log('Isolated UI: http://127.0.0.1:8797/mvp'));
