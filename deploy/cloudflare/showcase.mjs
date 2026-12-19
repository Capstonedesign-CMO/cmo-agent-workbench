import {issueV2Ticket} from './mvp-v2-auth.mjs';
import guideMedia from './showcase-guide-media.json' with {type:'json'};

// Separate public presentation entry. No workbench, seller writes, or admin routes.
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
function reply(body, status=200, type='application/json; charset=utf-8') {
  return new Response(typeof body==='string'?body:JSON.stringify(body), {status, headers:{...headers, 'Content-Type':type}});
}
const assets = new Set([
  '/', '/index.html', '/assets/app.mjs', '/assets/style.css',
  '/guide', '/guide/', '/guide/index.html', '/guide/style.css',
  '/guide/player.mjs', '/guide/owner-guide-1.5x.mp4', '/guide/cover.jpg',
]);
const validArgs = a => a && Object.keys(a).length===2 && typeof a.product_id==='string' && /^\d{1,20}$/.test(a.product_id) && ['jev','gpt'].includes(a.provider);

// The asset binding can return 200 for Range requests. Serve a single byte
// range for media clients (including Safari) without buffering the whole video.
async function mediaResponse(request,response) {
  const h=new Headers(response.headers);
  h.set('Accept-Ranges','bytes');
  const range=request.headers.get('Range');
  const size=Number(h.get('Content-Length'))||guideMedia.bytes;
  const encoding=h.get('Content-Encoding');
  if(request.method!=='GET'||!range||response.status!==200||!Number.isSafeInteger(size)||size<=0||(encoding&&encoding!=='identity')) {
    return new Response(response.body,{status:response.status,headers:h});
  }
  const ifRange=request.headers.get('If-Range');
  if(ifRange&&ifRange!==h.get('ETag')) {
    const date=Date.parse(ifRange),modified=Date.parse(h.get('Last-Modified')||'');
    if(!Number.isFinite(date)||!Number.isFinite(modified)||modified>date)return new Response(response.body,{status:200,headers:h});
  }
  const match=/^bytes=(\d*)-(\d*)$/.exec(range);
  if(!match||(!match[1]&&!match[2]))return new Response(response.body,{status:200,headers:h});
  let start,end;
  if(!match[1]) {start=Math.max(0,size-Number(match[2]));end=size-1;}
  else {start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),size-1):size-1;}
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=size||end<start) {
    await response.body?.cancel();h.set('Content-Range',`bytes */${size}`);h.set('Content-Length','0');return new Response(null,{status:416,headers:h});
  }
  const reader=response.body.getReader();let offset=0;
  const body=new ReadableStream({async pull(controller) {
    while(true) {
      const {value,done}=await reader.read();
      if(done) {controller.close();return;}
      const low=Math.max(0,start-offset),high=Math.min(value.byteLength,end+1-offset);
      offset+=value.byteLength;
      if(high>low)controller.enqueue(value.subarray(low,high));
      if(offset>end) {controller.close();await reader.cancel();return;}
      if(high>low)return;
    }
  },cancel(reason){return reader.cancel(reason);}});
  h.set('Content-Range',`bytes ${start}-${end}/${size}`);h.set('Content-Length',String(end-start+1));
  return new Response(body,{status:206,headers:h});
}

export default {async fetch(request, env) {
  const url = new URL(request.url), path=url.pathname;
  if (path==='/robots.txt') return reply('User-agent: *\nDisallow: /\n',200,'text/plain; charset=utf-8');
  if (assets.has(path)) {
    if (!['GET','HEAD'].includes(request.method)) return reply({detail:'지원하지 않는 요청입니다.'},405);
    const assetPath=path==='/'?'/index.html':['/guide','/guide/'].includes(path)?'/guide/index.html':path;
    const target=new URL(assetPath,url);
    const assetHeaders=new Headers();
    for(const key of ['Range','If-Range','If-None-Match','If-Modified-Since']) {
      const value=request.headers.get(key);
      if(value!==null) assetHeaders.set(key,value);
    }
    let response=await env.ASSETS.fetch(new Request(target,{method:request.method,headers:assetHeaders}));
    if(path==='/guide/owner-guide-1.5x.mp4')response=await mediaResponse(request,response);
    return new Response(response.body,{status:response.status,headers:{...Object.fromEntries(response.headers),...headers}});
  }
  if (!['/api/overview','/api/compare'].includes(path)) return reply({detail:'경로를 찾을 수 없습니다.'},404);
  const compare=path==='/api/compare';
  if (!(compare?['GET','POST']:['GET','HEAD']).includes(request.method)) return reply({detail:'지원하지 않는 요청입니다.'},405);
  let body;
  if (compare) {
    let args;
    if (request.method==='POST') {
      if (request.headers.get('Origin')!==url.origin) return reply({detail:'같은 화면에서 요청해 주세요.'},403);
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) return reply({detail:'JSON 요청이 필요합니다.'},415);
      const raw=await request.text();
      if(raw.length>512) return reply({detail:'요청 크기 제한을 초과했습니다.'},413);
      try { args=JSON.parse(raw); } catch { return reply({detail:'요청 형식을 확인해 주세요.'},400); }
    } else {
      if ([...url.searchParams].length!==2) return reply({detail:'상품과 모델을 확인해 주세요.'},400);
      args=Object.fromEntries(url.searchParams);
    }
    if(!validArgs(args)) return reply({detail:'상품과 모델을 확인해 주세요.'},400);
    if(request.method==='POST') body=JSON.stringify(args);
  }
  try {
    const target=new URL(compare?'/mvp-v2/compare':'/mvp-v2/overview','https://cmo-internal.invalid');
    if(request.method==='GET'&&compare) target.search=url.search;
    const ticket=await issueV2Ticket(env.MVP_V2_SERVICE_KEY);
    const upstream=await env.CMO_API.fetch(new Request(target,{method:request.method,headers:{'X-CMO-V2-Ticket':ticket,'Content-Type':'application/json'},body}));
    return new Response(upstream.body,{status:upstream.status,headers:{...headers,'Content-Type':'application/json; charset=utf-8'}});
  } catch {
    return reply({detail:'가게 자료를 읽지 못했어요. 잠시 후 다시 확인해 주세요.'},503);
  }
}};
