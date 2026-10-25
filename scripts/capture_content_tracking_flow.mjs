// Capture public product facts and current policies; no publication or performance writes.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out=path.resolve(process.argv[2]||path.join(root,'var/deploy/content-tracking-e2e-20261012'));
fs.mkdirSync(out,{recursive:true});
const base='https://cmo-agent-workbench.jip-search.workers.dev',pid='5683076446';
const password=JSON.parse(fs.readFileSync(path.join(root,'var/deploy/cloudflare-secrets.json'))).WORKBENCH_PASSWORD;
const login=await fetch(base+'/auth/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({password})});
assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];
async function call(p,b){const r=await fetch(base+p,{method:b===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:b===undefined?undefined:JSON.stringify(b)});assert.equal(r.status,200,p);return r.json();}
function save(n,v){fs.writeFileSync(path.join(out,n+'.json'),JSON.stringify(v,null,2));}
const pairs=await Promise.all(['domain/settings','harness/settings','content/settings','health','collector/status','service/profile','tracking'].map(async p=>[p,await call('/'+p)]));
for(const [p,v] of pairs)save({'domain/settings':'domain','harness/settings':'harness','content/settings':'content-policy','collector/status':'capture','service/profile':'profile',tracking:'production-before'}[p]||p,v);
const meta=pairs.find(([p])=>p==='collector/status')[1].active;
const preview=await call('/content/preview',{target_type:'product',product_id:pid,brief:{channel:'blog',goal:'introduce',tone:'calm',focus:'확인된 소재와 형태를 담백하게 소개',audience:'선물을 고르는 분'},idempotency_key:'isolated-capture-preview'});
save('context-source',await call('/contexts/'+preview.input.context_id));
save('source',await call('/harness/source?context_id='+preview.input.context_id));
save('observations',await call('/products/'+pid+'/observations?from='+meta.start+'&to='+meta.end));
save('content-preview',preview);
console.log(JSON.stringify({status:'captured',product_id:pid,context_id:preview.input.context_id,snapshot_id:meta.snapshot_id,from:meta.start,to:meta.end,production_publications:pairs.find(([p])=>p==='tracking')[1].items.length}));
