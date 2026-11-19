import test from 'node:test';import assert from 'node:assert/strict';
import gateway,{sessionCookie} from '../gateway.mjs';
const password='chat-test-session-secret-at-least-24-chars',origin='https://test.example';
test('chat page, API and write origin share the existing session boundary',async()=>{
 const env={WORKBENCH_PASSWORD:password,ASSETS:{fetch:async r=>new Response(new URL(r.url).pathname)},MVP_V2_SERVICE_KEY:'chat-test-separate-service-key-32-characters',MVP_V2_API:{fetch:async r=>{assert.ok(r.headers.get('X-CMO-V2-Ticket'));assert.equal(r.headers.get('Cookie'),null);return new Response('{"events":[]}');}}};
 assert.match(await(await gateway.fetch(new Request(origin+'/chat-mvp'),env)).text(),/접속 코드/);
 assert.equal((await gateway.fetch(new Request(origin+'/mvp-v2/chat/events'),env)).status,401);
 const cookie='__Host-cmo-session='+await sessionCookie(password);
 const page=await gateway.fetch(new Request(origin+'/chat-mvp',{headers:{Cookie:cookie}}),env);assert.equal(await page.text(),'/workbench-assets/chat-mvp/index.html');
 assert.equal((await gateway.fetch(new Request(origin+'/mvp-v2/chat/events',{headers:{Cookie:cookie}}),env)).status,200);
 const request=src=>new Request(origin+'/mvp-v2/chat/events',{method:'POST',headers:{Cookie:cookie,Origin:src,'Content-Type':'application/json'},body:'{}'});
 assert.equal((await gateway.fetch(request('https://other.example'),env)).status,403);
 assert.equal((await gateway.fetch(request(origin),env)).status,200);
});
