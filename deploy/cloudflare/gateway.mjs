import {issueV2Ticket} from './mvp-v2-auth.mjs';
const encoder = new TextEncoder();
const cookieName = "__Host-cmo-session";
const mvpV2CookieName = "__Host-cmo-mvp-v2-session";
const lifetime = 8 * 60 * 60;
const pages = {
  "/": "/workbench-assets/workspace/index.html",
  "/workbench": "/workbench-assets/workspace/index.html",
  "/workbench/archive": "/index.html",
  "/workbench/content-experiments": "/workbench-assets/content-lab/reports/sol-abcd-100.html",
  "/content/lab": "/workbench-assets/content-lab/index.html",
  "/mvp": "/workbench-assets/mvp/index.html",
  "/mvp-v2": "/workbench-assets/mvp-v2/index.html",
  "/mvp-v2/": "/workbench-assets/mvp-v2/index.html",
  "/chat-mvp": "/workbench-assets/chat-mvp/index.html",
};

async function key(password) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
function base64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}
function unbase64(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
export async function sessionCookie(
  password,
  timestamp = Math.floor(Date.now() / 1000),
  scope = "",
) {
  const payload = `${scope ? scope + "." : ""}${timestamp}.${crypto.randomUUID()}`;
  const signature = await crypto.subtle.sign(
    "HMAC",
    await key(password),
    encoder.encode(payload),
  );
  return `${payload}.${base64(signature)}`;
}
export async function validSession(request, password, scope = "") {
  const name = scope === "mvp-v2" ? mvpV2CookieName : cookieName;
  const token = request.headers
    .get("Cookie")
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(name + "="))
    ?.slice(name.length + 1);
  if (!token) return false;
  try {
    const parts = token.split(".");
    if (scope && parts.shift() !== scope) return false;
    const [timestamp, nonce, signature, extra] = parts;
    const age = Date.now() / 1000 - Number(timestamp);
    if (
      extra ||
      !nonce ||
      !signature ||
      !Number.isFinite(age) ||
      age < 0 ||
      age > lifetime
    )
      return false;
    return await crypto.subtle.verify(
      "HMAC",
      await key(password),
      unbase64(signature),
      encoder.encode(`${scope ? scope + "." : ""}${timestamp}.${nonce}`),
    );
  } catch {
    return false;
  }
}
async function equal(a, b) {
  const first = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(a)),
  );
  const second = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(b)),
  );
  let different = 0;
  for (let i = 0; i < first.length; i++) different |= first[i] ^ second[i];
  return different === 0;
}
function reply(
  body,
  status = 200,
  type = "application/json; charset=utf-8",
  extra = {},
) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      ...extra,
    },
  });
}
const login = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CMO Workbench · 접속</title>
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f8fc;color:#182030;font:16px -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo",sans-serif}main{width:min(420px,calc(100% - 40px));padding:42px;background:white;border:1px solid #e5eaf1;border-radius:18px}b{color:#3478f6;font-size:25px}h1{font-size:23px;margin:30px 0 10px}p{color:#586579;line-height:1.6}label{display:block;margin:26px 0 9px;font-size:14px}input,button{width:100%;padding:14px;border-radius:8px;font:inherit}input{border:1px solid #ccd5e3}button{margin-top:14px;border:0;background:#3478f6;color:white;cursor:pointer}#error{color:#bf293b;font-size:14px;min-height:22px}</style>
<main><b>CMO</b><h1>개발 워크벤치</h1><p>접속 코드를 입력해 주세요.</p><form id="login"><label for="password">접속 코드</label><input id="password" name="password" type="password" autocomplete="current-password" required><button>워크벤치 열기</button><p id="error" role="status"></p></form></main>
<script>document.getElementById('login').addEventListener('submit',async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;try{const r=await fetch('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.getElementById('password').value})});if(!r.ok)throw Error('접속 코드를 확인해 주세요.');location.reload();}catch(e){document.getElementById('error').textContent=e.message;b.disabled=false;}});</script></html>`;
const mvpV2Login = login
  .replace('CMO Workbench · 접속', 'CMO · MVP ver2 접속')
  .replace('개발 워크벤치', 'MVP ver2')
  .replace('접속 코드를 입력해 주세요.</p>', '가게 현황과 추천 작업을 확인하려면<br>접속 코드를 입력해 주세요.</p>')
  .replace('워크벤치 열기', 'MVP ver2 열기')
  .replace("fetch('/auth/login'", "fetch('/auth/mvp-v2/login'")
  .replace('location.reload();', "location.assign('/mvp-v2');")
  .replaceAll('#3478f6', '#166446');
const mvpV2Resources = new Set([
  '/mvp-v2', '/mvp-v2/', '/mvp-v2/overview', '/mvp-v2/compare', '/mvp-v2/chat/events',
  '/workbench-assets/mvp-v2/index.html', '/workbench-assets/mvp-v2/app.mjs', '/workbench-assets/mvp-v2/style.css',
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url),
      path = url.pathname;
    if (/^\/r\/[a-f0-9]{32}$/.test(path)) {
      if (!['GET','HEAD'].includes(request.method)) return reply('{}',405);
      const headers=new Headers(request.headers);headers.delete('Cookie');headers.delete('Authorization');
      try { return await env.API.fetch(new Request(request,{headers})); }
      catch { return reply('잠시 후 다시 열어 주세요.',503,'text/plain; charset=utf-8'); }
    }
    if (!env.WORKBENCH_PASSWORD || env.WORKBENCH_PASSWORD.length < 24)
      return reply(JSON.stringify({ detail: "접속 설정이 필요합니다" }), 503);
    if (request.method !== "GET" && request.method !== "HEAD") {
      if (request.headers.get("Origin") !== url.origin)
        return reply(
          JSON.stringify({ detail: "다른 사이트의 요청은 허용하지 않습니다" }),
          403,
        );
      if (!request.headers.get("Content-Type")?.startsWith("application/json"))
        return reply(JSON.stringify({ detail: "JSON 요청만 지원합니다" }), 415);
      if (Number(request.headers.get("Content-Length") || 0) > 1_100_000)
        return reply(JSON.stringify({ detail: "요청 크기 제한 초과" }), 413);
    }
    if (["/auth/login", "/auth/mvp-v2/login"].includes(path) && request.method === "POST") {
      let data;
      try {
        const raw = await request.text();
        if (raw.length > 2048) throw Error();
        data = JSON.parse(raw);
      } catch {
        return reply("{}", 400);
      }
      if (
        typeof data.password !== "string" ||
        !(await equal(data.password, env.WORKBENCH_PASSWORD))
      )
        return reply("{}", 401);
      const scope = path === '/auth/mvp-v2/login' ? 'mvp-v2' : '';
      return reply("{}", 200, undefined, {
        "Set-Cookie": `${scope ? mvpV2CookieName : cookieName}=${await sessionCookie(env.WORKBENCH_PASSWORD, undefined, scope)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${lifetime}`,
      });
    }
    const authenticated = await validSession(request, env.WORKBENCH_PASSWORD);
    const mvpV2Authenticated = await validSession(request, env.WORKBENCH_PASSWORD, 'mvp-v2');
    if ((path === '/mvp-v2' || path === '/mvp-v2/') && request.method === 'GET' && !mvpV2Authenticated)
      return reply(mvpV2Login, 200, 'text/html; charset=utf-8');
    if (!authenticated && !(mvpV2Authenticated && mvpV2Resources.has(path))) {
      if (Object.hasOwn(pages,path) && request.method === "GET")
        return reply(login, 200, "text/html; charset=utf-8");
      return reply(
        JSON.stringify({ detail: "워크벤치에 먼저 접속해 주세요" }),
        401,
      );
    }
    if (path.startsWith("/_bundle/") || path.startsWith("/."))
      return reply("{}", 404);
    if (
      path.startsWith("/workbench-assets/") ||
      path.startsWith("/ocr-assets/") ||
      path.startsWith("/material-images/") ||
      Object.hasOwn(pages,path)
    ) {
      if (!['GET','HEAD'].includes(request.method)) return reply('{}',405);
      const assetUrl = new URL(url);
      if (Object.hasOwn(pages,path)) assetUrl.pathname=pages[path];
      const asset = await env.ASSETS.fetch(
        new Request(assetUrl, { method: request.method }),
      );
      const headers = new Headers(asset.headers);
      headers.set("Cache-Control", "private, no-store");
      headers.set("X-Robots-Tag", "noindex, nofollow");
      return new Response(asset.body, { status: asset.status, headers });
    }
    if(['/mvp-v2/overview','/mvp-v2/compare','/mvp-v2/chat/events'].includes(path)||path.startsWith('/content/lab/')){
      const allowed=path.startsWith('/content/lab/')
        ? (['/content/lab/preview','/content/lab/generate','/content/lab/persona/quote',
            '/content/lab/persona/start','/content/lab/persona/step'].includes(path)?['POST']:['GET'])
        : ((path.endsWith('/compare')||path.endsWith('/events'))?['GET','POST']:['GET','HEAD']);
      if(!allowed.includes(request.method))return reply('{}',405);
      if(!env.MVP_V2_API||!env.MVP_V2_SERVICE_KEY||env.MVP_V2_SERVICE_KEY.length<32)return reply(JSON.stringify({detail:'MVP ver2 연결 설정이 필요합니다'}),503);
      const headers=new Headers(request.headers);headers.delete('Cookie');headers.delete('Authorization');
      try{headers.set('X-CMO-V2-Ticket',await issueV2Ticket(env.MVP_V2_SERVICE_KEY));const r=await env.MVP_V2_API.fetch(new Request(request,{headers}));return new Response(r.body,{status:r.status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'}});}
      catch{return reply(JSON.stringify({detail:'ver2 자료를 불러오지 못했습니다'}),502);}
    }
    if (
      /^\/(tracking|service|content|harness|store|collector|domain|health|products|issues|contexts|generations|output|materials|decisions|executions|performance-reviews|mvp|docs|openapi\.json)(\/|$)/.test(
        path,
      )
    ) {
      if (!["GET", "HEAD", "POST"].includes(request.method))
        return reply("{}", 405);
      const headers = new Headers(request.headers);
      headers.delete("Cookie");
      headers.delete("Authorization");
      try {
        const upstream = await env.API.fetch(new Request(request, { headers }));
        const safe = new Headers(upstream.headers);
        safe.set("Cache-Control", "no-store");
        safe.set("X-Robots-Tag", "noindex, nofollow");
        return new Response(upstream.body, {
          status: upstream.status,
          headers: safe,
        });
      } catch {
        return reply(
          JSON.stringify({ detail: "API 서버 응답을 확인할 수 없습니다" }),
          502,
        );
      }
    }
    return reply("{}", 404);
  },
};
