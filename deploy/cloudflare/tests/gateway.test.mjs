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
