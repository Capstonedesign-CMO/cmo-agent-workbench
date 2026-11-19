// Read-only local preview. Explicit local 52-product fixture; no model or store calls.
import fs from 'node:fs';import http from 'node:http';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {buildMvpV2} from '../deploy/cloudflare/mvp-v2.mjs';
const R=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),W=path.join(R,'src/cmo_context/web');
const read=n=>JSON.parse(fs.readFileSync(path.join(R,'var/mvp-v2',n+'.json'),'utf8'));
const source=()=>{const catalog=read('catalog'),records=read('records'),file=path.join(R,'var/mvp-v2/forecast/bundle.json');if(fs.existsSync(file)){const bundle=JSON.parse(fs.readFileSync(file));if(bundle.snapshot_id===catalog.snapshot_id)for(const r of records)r.prophet_forecast=bundle.records.find(f=>f.product_id===r.product.product_id);}return buildMvpV2(catalog,records);};
const server=http.createServer((req,res)=>{const u=new URL(req.url,'http://localhost'),send=(status,body,type='application/json; charset=utf-8')=>{res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(body);};
try{if(req.method!=='GET')return send(405,'{}');if(u.pathname==='/mvp-v2/overview')return send(200,JSON.stringify(source()));
let name=u.pathname==='/mvp-v2'?'mvp-v2/index.html':u.pathname==='/workbench'?'index.html':u.pathname.replace(/^\/workbench-assets\//,'');const file=path.resolve(W,decodeURIComponent(name));if(!file.startsWith(W+path.sep)||!fs.statSync(file).isFile())return send(404,'{}');const ext=path.extname(file);send(200,fs.readFileSync(file),ext==='.html'?'text/html; charset=utf-8':ext==='.css'?'text/css':'text/javascript');}catch{return send(404,'{}');}});
server.listen(Number(process.env.CMO_MVP_V2_PORT||8800),'127.0.0.1',()=>console.log('MVP ver2: http://127.0.0.1:8800/mvp-v2'));
