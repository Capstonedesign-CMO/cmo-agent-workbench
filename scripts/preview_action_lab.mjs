// Local-only lab. Allowlisted files, no provider keys, store requests or business DB.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {loadSnapshot} from './action_lab_snapshot.mjs';
import {compile,buildDecisionRequest,DEFAULT_SETTINGS} from '../src/cmo_context/web/action-lab/engine.mjs';
import {OPERATORS,DESIGN_REFERENCES} from '../src/cmo_context/web/action-lab/catalog.mjs';
import {checkSeoPreview,SEO_SOURCES,SEO_CHECKS,SEO_VERSION} from '../src/cmo_context/web/action-lab/seo-checklist.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const web=path.join(root,'src/cmo_context/web/action-lab'),out=path.join(root,'var/action-lab');
const allowed=new Set(['index.html','style.css','app.mjs','engine.mjs','catalog.mjs','seo-checklist.mjs','seo-view.mjs','seo.css']);
export function createLabServer({snapshot=loadSnapshot(root),recordDir=out}={}) {
  fs.mkdirSync(recordDir,{recursive:true});
  const ledger=path.join(recordDir,'experiments.json');
  function records(){if(!fs.existsSync(ledger))return [];const v=JSON.parse(fs.readFileSync(ledger,'utf8'));if(!Array.isArray(v))throw Error('실험 기록 파일 형식이 올바르지 않습니다.');return v;}
  function evaluate(settings,query){const started=performance.now(),plan=compile(snapshot,settings),compile_ms=performance.now()-started;return {...plan,seo:checkSeoPreview(snapshot,plan,query),measurement:{...plan.measurement,compile_ms}};}
  const server=http.createServer(async(req,res)=>{
    const respond=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
    try {
      const route=new URL(req.url,'http://localhost').pathname;
      if(req.method==='GET') {
        if(route==='/action-lab/bootstrap')return respond(200,{snapshot,operators:OPERATORS,design_references:DESIGN_REFERENCES,seo_sources:SEO_SOURCES,seo_checks:SEO_CHECKS,seo_version:SEO_VERSION,defaults:DEFAULT_SETTINGS,plan:evaluate(DEFAULT_SETTINGS)});
        if(route==='/action-lab/experiments')return respond(200,{records:records()});
        if(route==='/action-lab/decision-request')return respond(200,buildDecisionRequest(snapshot));
        let name=route==='/action-lab'||route==='/action-lab/'?'index.html':route.replace(/^\/action-lab\//,'');
        if(allowed.has(name)) {
          const type=name.endsWith('.html')?'text/html':name.endsWith('.css')?'text/css':'text/javascript';
          res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
            'Content-Security-Policy':"default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
          return res.end(fs.readFileSync(path.join(web,name)));
        }
        return respond(404,{detail:'실험 화면 경로가 아닙니다.'});
      }
      if(req.method!=='POST'||!['/action-lab/preview','/action-lab/experiments'].includes(route))return respond(405,{detail:'허용되지 않은 요청입니다.'});
      const origin=req.headers.origin;
      if(origin && origin!==`http://${req.headers.host}`)return respond(403,{detail:'다른 페이지에서 실험 기록을 변경할 수 없습니다.'});
      if(!req.headers['content-type']?.startsWith('application/json'))return respond(415,{detail:'JSON 요청만 허용합니다.'});
      let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>16384){return respond(413,{detail:'실험 설정이 너무 큽니다.'});}}
      let body;try{body=JSON.parse(raw);}catch{return respond(400,{detail:'설정을 읽을 수 없습니다.'});}
      if(!body||body.snapshot_digest!==snapshot.digest)return respond(409,{detail:'상품 자료가 바뀌었어요. 화면을 다시 불러와 주세요.'});
      const plan=evaluate(body.settings,body.seo_query);
      if(route==='/action-lab/preview')return respond(200,{plan});
      const record={id:randomUUID(),created_at:new Date().toISOString(),...plan};
      const all=[record,...records()].slice(0,100),temp=ledger+'.tmp';fs.writeFileSync(temp,JSON.stringify(all,null,2));fs.renameSync(temp,ledger);
      return respond(201,{record});
    }catch(e){return respond(400,{detail:e.message});}
  });
  return server;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const port=Number(process.env.CMO_ACTION_LAB_PORT||8799);
  const server=createLabServer();server.on('error',e=>{console.error(e.message);process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>console.log(`Action lab: http://127.0.0.1:${port}/action-lab\nLocal records: ${out}`));
}
