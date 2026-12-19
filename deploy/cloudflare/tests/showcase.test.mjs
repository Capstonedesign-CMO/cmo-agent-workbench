import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import worker from '../showcase.mjs';
import {validV2Ticket} from '../mvp-v2-auth.mjs';
const origin='https://cmo-showcase.example';
const secret='showcase-test-key-not-a-real-secret-12345';
const get=(path,init)=>new Request(origin+path,init);

test('direct home has no login, workbench navigation, or MVP branding',async()=>{
 const html=await fs.readFile(new URL('../showcase-public/index.html',import.meta.url),'utf8');
 const app=await fs.readFile(new URL('../showcase-public/assets/app.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(html,/mvp|workbench|password|접속 코드/i);
 assert.doesNotMatch(app,/\/mvp-v2|workbench|\bMVP\b/);
 const response=await worker.fetch(get('/'),{ASSETS:{fetch:async()=>new Response(html,{headers:{'Content-Type':'text/html'}})}});
 assert.equal(response.status,200);
 assert.match(await response.text(),/크모 · 아임우드/);
 assert.equal(response.headers.get('X-Robots-Tag'),'noindex, nofollow');
});
test('only overview and finite product comparisons reach the internal service',async()=>{
 const requests=[];
 const env={MVP_V2_SERVICE_KEY:secret,CMO_API:{fetch:async r=>{requests.push(r);assert.equal(await validV2Ticket(r.headers.get('X-CMO-V2-Ticket'),secret),true);return Response.json({status:'completed'});}}};
 for(const path of ['/workbench','/auth/login','/mvp-v2','/content/lab/','/api/admin','/api/overview/extra']) assert.equal((await worker.fetch(get(path),env)).status,404);
 assert.equal(requests.length,0);
 const response=await worker.fetch(get('/api/overview',{headers:{'X-CMO-V2-Ticket':'untrusted','Cookie':'secret=browser'}}),env);
 assert.equal(response.status,200);
 assert.equal(new URL(requests[0].url).pathname,'/mvp-v2/overview');
 assert.equal(requests[0].headers.get('Cookie'),null);
 assert.equal(response.headers.get('X-CMO-V2-Ticket'),null);
 assert.equal((await worker.fetch(get('/api/compare?product_id=4800085791&provider=jev'),env)).status,200);
 for(const q of ['provider=jev','product_id=123&provider=evil','product_id=123&provider=gpt&extra=x','product_id=123&provider=gpt&provider=jev']) assert.equal((await worker.fetch(get('/api/compare?'+q),env)).status,400);
});
test('model request accepts only same-origin, bounded product and provider JSON',async()=>{
 let calls=0;
 const env={MVP_V2_SERVICE_KEY:secret,CMO_API:{fetch:async r=>{calls++;assert.deepEqual(await r.json(),{product_id:'4800085791',provider:'jev'});return Response.json({status:'pending'},{status:202});}}};
 const init={method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({product_id:'4800085791',provider:'jev'})};
 assert.equal((await worker.fetch(get('/api/compare',{...init,headers:{...init.headers,Origin:'https://other.example'}}),env)).status,403);
 assert.equal((await worker.fetch(get('/api/compare',{...init,body:'{'}),env)).status,400);
 assert.equal((await worker.fetch(get('/api/compare',{...init,body:'x'.repeat(513)}),env)).status,413);
 assert.equal((await worker.fetch(get('/api/overview',init),env)).status,405);
 assert.equal(calls,0);
 assert.equal((await worker.fetch(get('/api/compare',init),env)).status,202);
 assert.equal(calls,1);
});
test('guide media supports byte ranges and stays outside the API service',async()=>{
 let assetRequest;
 const env={ASSETS:{fetch:async request=>{
   assetRequest=request;
   return new Response(new Uint8Array([1,2,3]),{status:206,headers:{'Content-Type':'video/mp4','Content-Range':'bytes 0-2/100','Accept-Ranges':'bytes'}});
 }},CMO_API:{fetch(){assert.fail('guide must not call the API');}}};
 const response=await worker.fetch(get('/guide/owner-guide-1.5x.mp4',{headers:{Range:'bytes=0-2','If-Range':'media-tag',Cookie:'private-cookie'}}),env);
 assert.equal(new URL(assetRequest.url).pathname,'/guide/owner-guide-1.5x.mp4');
 assert.equal(assetRequest.headers.get('Range'),'bytes=0-2');
 assert.equal(assetRequest.headers.get('If-Range'),'media-tag');
 assert.equal(assetRequest.headers.get('Cookie'),null);
 assert.equal(response.status,206);
 assert.equal(response.headers.get('Content-Range'),'bytes 0-2/100');
 assert.equal((await response.arrayBuffer()).byteLength,3);
 assert.equal((await worker.fetch(get('/guide/owner-guide-1.5x.mp4',{method:'POST'}),env)).status,405);
 assert.equal((await worker.fetch(get('/guide/../private.mp4'),env)).status,404);
});
test('both guide entry URLs resolve to the player and its assets exist',async()=>{
 const seen=[];
 const env={ASSETS:{fetch:async request=>{seen.push(new URL(request.url).pathname);return new Response('guide');}}};
 for(const path of ['/guide','/guide/'])assert.equal((await worker.fetch(get(path),env)).status,200);
 assert.deepEqual(seen,['/guide/index.html','/guide/index.html']);
 const html=await fs.readFile(new URL('../showcase-public/guide/index.html',import.meta.url),'utf8');
 assert.match(html,/id="guide" controls playsinline/);
 assert.match(html,/src="\/guide\/owner-guide-1\.5x\.mp4"/);
 assert.doesNotMatch(html,/file:\/\//);
 for(const file of ['style.css','player.mjs','cover.jpg','owner-guide-1.5x.mp4'])await fs.access(new URL('../showcase-public/guide/'+file,import.meta.url));
});
test('media fallback serves byte ranges when the asset binding returns the full body',async()=>{
 const env={ASSETS:{fetch:async()=>new Response(new Uint8Array([0,1,2,3,4,5,6,7]),{headers:{'Content-Type':'video/mp4','Content-Length':'8',ETag:'"guide"'}})}};
 const check=async(range,expected)=>{
   const r=await worker.fetch(get('/guide/owner-guide-1.5x.mp4',{headers:{Range:range}}),env);
   assert.equal(r.status,206);assert.equal(r.headers.get('Accept-Ranges'),'bytes');
   assert.deepEqual([...new Uint8Array(await r.arrayBuffer())],expected);
 };
 await check('bytes=0-1',[0,1]);await check('bytes=4-',[4,5,6,7]);await check('bytes=-2',[6,7]);
 const invalid=await worker.fetch(get('/guide/owner-guide-1.5x.mp4',{headers:{Range:'bytes=8-9'}}),env);
 assert.equal(invalid.status,416);assert.equal(invalid.headers.get('Content-Range'),'bytes */8');
 const changed=await worker.fetch(get('/guide/owner-guide-1.5x.mp4',{headers:{Range:'bytes=0-1','If-Range':'"older-guide"'}}),env);
 assert.equal(changed.status,200);assert.equal((await changed.arrayBuffer()).byteLength,8);
});
test('the media manifest supplies the length when the binding omits Content-Length',async()=>{
 const manifest=JSON.parse(await fs.readFile(new URL('../showcase-guide-media.json',import.meta.url),'utf8'));
 const stat=await fs.stat(new URL('../showcase-public/guide/owner-guide-1.5x.mp4',import.meta.url));
 assert.equal(manifest.bytes,stat.size);
 const env={ASSETS:{fetch:async()=>new Response(new Uint8Array([0,1,2,3]))}};
 const r=await worker.fetch(get('/guide/owner-guide-1.5x.mp4',{headers:{Range:'bytes=0-1'}}),env);
 assert.equal(r.status,206);assert.equal(r.headers.get('Content-Range'),`bytes 0-1/${manifest.bytes}`);
 assert.deepEqual([...new Uint8Array(await r.arrayBuffer())],[0,1]);
});
