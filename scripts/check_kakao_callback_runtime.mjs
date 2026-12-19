// Exercises the real Workers Request constructor; no outbound messages or model calls.
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(path.join(root,'deploy/cloudflare/package.json'));
const {build}=require('esbuild');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const bundled=await build({stdin:{resolveDir:root,sourcefile:'callback-runtime-check.mjs',contents:`
import {deliverDraftCallback} from './deploy/cloudflare/kakao-content.mjs';
export default {async fetch(){
 const callback={url:'https://bot-api.kakao.com/v1/bots/BOT/callback/local',expiresAt:Date.now()+300000};
 const payload={version:'2.0',template:{outputs:[{simpleText:{text:'합성 전송 검사'}}]}};
 let redirect;
 const result=await deliverDraftCallback(callback,'BOT',payload,async(url,options)=>{
  new Request(url,options);redirect=options.redirect;
  return Response.json({status:'SUCCESS'});
 });
 return Response.json({...result,redirect});
}};`},bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022'});
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,compatibilityDate:'2026-10-05',script:bundled.outputFiles[0].text}));
try{
 const response=await mf.dispatchFetch('http://localhost/callback-check');
 const value=await response.json();
 assert.equal(value.status,'sent');
 assert.equal(value.redirect,'manual');
 console.log(JSON.stringify({runtime:'workerd',status:value.status,redirect:value.redirect,model_calls:0,outbound_messages:0}));
}finally{await mf.dispose();}
