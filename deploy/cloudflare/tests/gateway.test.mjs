import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import gateway, { sessionCookie, validSession } from "../gateway.mjs";
globalThis.crypto ||= webcrypto;
const password = "local-test-secret-not-for-deployment-123";
const env = {
  WORKBENCH_PASSWORD: password,
  ASSETS: { fetch: async () => new Response("asset") },
  API: { fetch: async () => new Response('{"ok":true}') },
};
const req = (path, options = {}) =>
  new Request("https://test.example" + path, options);
test("private API and assets require session; missing secret fails closed", async () => {
  assert.equal((await gateway.fetch(req("/health"), env)).status, 401);
  for(const path of ["/content/settings","/content/generations","/store/planning","/store/mappings","/collector/status","/collector/products","/collector/snapshots","/mvp/catalog","/mvp/records","/executions","/decisions","/performance-reviews/p/review","/workbench-assets/mvp/live.js"])assert.equal((await gateway.fetch(req(path),env)).status,401);
  assert.equal(
    (await gateway.fetch(req("/material-images/test.jpg"), env)).status,
    401,
  );
  assert.equal((await gateway.fetch(req("/"), {})).status, 503);
});
test("login origin, signed cookie and API forwarding", async () => {
  const request = {
    method: "POST",
    headers: {
      Origin: "https://test.example",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password }),
  };
  assert.equal(
    (
      await gateway.fetch(
        req("/auth/login", {
          ...request,
          headers: { ...request.headers, Origin: "https://other.example" },
        }),
        env,
      )
    ).status,
    403,
  );
  const response = await gateway.fetch(req("/auth/login", request), env);
  assert.equal(response.status, 200);
  const cookie = response.headers.get("Set-Cookie").split(";")[0];
  assert.match(
    response.headers.get("Set-Cookie"),
    /HttpOnly; Secure; SameSite=Strict/,
  );
  assert.equal(
    await validSession(req("/", { headers: { Cookie: cookie } }), password),
    true,
  );
  assert.equal(
    (await gateway.fetch(req("/health", { headers: { Cookie: cookie } }), env))
      .status,
    200,
  );
  for (const path of ["/store/planning","/store/mappings","/harness/settings","/harness/tests"]) assert.equal((await gateway.fetch(req(path,{headers:{Cookie:cookie}}),env)).status,200);
  assert.equal(
    (
      await gateway.fetch(
        req("/runtime.json", { headers: { Cookie: cookie } }),
        env,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await gateway.fetch(
        req("/generations", {
          method: "POST",
          headers: { Cookie: cookie, "Content-Type": "application/json" },
          body: "{}",
        }),
        env,
      )
    ).status,
    403,
  );
});
test("expired or tampered sessions fail", async () => {
  const expired = await sessionCookie(
    password,
    Math.floor(Date.now() / 1000) - 30000,
  );
  assert.equal(
    await validSession(
      req("/", { headers: { Cookie: "__Host-cmo-session=" + expired } }),
      password,
    ),
    false,
  );
  const token = await sessionCookie(password);
  assert.equal(
    await validSession(
      req("/", {
        headers: { Cookie: "__Host-cmo-session=" + token + "tampered" },
      }),
      password,
    ),
    false,
  );
});

test('MVP ver2 uses the same session but an isolated read-only service binding',async()=>{
 assert.equal((await gateway.fetch(req('/mvp-v2/overview'),env)).status,401);
 assert.match(await (await gateway.fetch(req('/mvp-v2'),env)).text(),/접속 코드/);
 const cookie='__Host-cmo-session='+await sessionCookie(password);let routed=false;
 const e={...env,MVP_V2_SERVICE_KEY:'separate-test-only-v2-service-key-1234567890',MVP_V2_API:{fetch:async r=>{routed=true;assert.equal(r.headers.get('Cookie'),null);assert.ok(r.headers.get('X-CMO-V2-Ticket'));return new Response('{"version":"v2"}');}}};
 const response=await gateway.fetch(req('/mvp-v2/overview',{headers:{Cookie:cookie}}),e);assert.equal(response.status,200);assert.ok(routed);
 let assetPath='';const page=await gateway.fetch(req('/mvp-v2',{headers:{Cookie:cookie}}),{...e,ASSETS:{fetch:async r=>{assetPath=new URL(r.url).pathname;return new Response('v2 page');}}});assert.equal(page.status,200);assert.equal(assetPath,'/workbench-assets/mvp-v2/index.html');
 assert.equal((await gateway.fetch(req('/mvp-v2/overview',{method:'POST',headers:{Cookie:cookie,Origin:'https://test.example','Content-Type':'application/json'},body:'{}'}),e)).status,405);
});


test('v2 paid comparison requires session and same origin, forwards only its signed internal ticket',async()=>{
 const cookie='__Host-cmo-session='+await sessionCookie(password);let calls=0;
 const e={...env,MVP_V2_SERVICE_KEY:'separate-test-only-v2-service-key-1234567890',MVP_V2_API:{fetch:async r=>{calls++;assert.equal(r.method,'POST');assert.equal(r.headers.get('Cookie'),null);assert.equal(r.headers.get('Authorization'),null);assert.ok(r.headers.get('X-CMO-V2-Ticket'));assert.deepEqual(await r.json(),{product_id:'TEST',provider:'jev'});return Response.json({status:'pending'},{status:202});}}};
 const request=(cookieValue,origin)=>req('/mvp-v2/compare',{method:'POST',headers:{Cookie:cookieValue,Origin:origin,'Content-Type':'application/json',Authorization:'must-not-forward'},body:JSON.stringify({product_id:'TEST',provider:'jev'})});
 assert.equal((await gateway.fetch(request('', 'https://test.example'),e)).status,401);
 assert.equal((await gateway.fetch(request(cookie, 'https://foreign.example'),e)).status,403);assert.equal(calls,0);
 assert.equal((await gateway.fetch(request(cookie,'https://test.example'),e)).status,202);assert.equal(calls,1);
});
