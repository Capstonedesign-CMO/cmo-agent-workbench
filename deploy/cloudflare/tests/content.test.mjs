import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import api from "../api.mjs";
import { Store } from "../storage.mjs";
import {checkContent, contentLength, quoteMatch} from "../content.mjs";
globalThis.crypto ||= webcrypto;
class DB {
  constructor() {
    this.c = new DatabaseSync(":memory:");
    for(const file of fs.readdirSync("migrations").filter(f=>f.endsWith(".sql")).sort())this.c.exec(fs.readFileSync("migrations/"+file,"utf8"));
  }
  prepare(sql) {
    return this.stmt(sql, []);
  }
  stmt(sql, args) {
    const db = this;
    return {
      sql,
      args,
      bind: (...values) => db.stmt(sql, values),
      all: async () => ({ results: db.c.prepare(sql).all(...args) }),
      run: async () => ({
        meta: { changes: Number(db.c.prepare(sql).run(...args).changes) },
      }),
    };
  }
  async batch(items) {
    this.c.exec("BEGIN");
    try {
      const result = [];
      for (const s of items) result.push(await s.run());
      this.c.exec("COMMIT");
      return result;
    } catch (e) {
      this.c.exec("ROLLBACK");
      throw e;
    }
  }
}
function env() {
  return {
    DB: new DB(),
    ASSETS: {
      fetch: async (url) => {
        const file = path.join(".cloud-data", new URL(url).pathname);
        return fs.existsSync(file)
          ? new Response(fs.readFileSync(file), {
              headers: { "Content-Type": "application/json" },
            })
          : new Response("", { status: 404 });
      },
    },
  };
}
function client(e) {
  return async (p, body) => {
    const r = await api.fetch(
      new Request(
        "https://test.example" + p,
        body === undefined
          ? {}
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            },
      ),
      e,
    );
    const value = await r.json();
    return { status: r.status, value };
  };
}
const draft=(channel='blog',key='content-test-001')=>({target_type:'product',product_id:'1001',brief:{channel,goal:'introduce'},idempotency_key:key});
const reply=o=>new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(o)}]}}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:40}}),{headers:{'Content-Type':'application/json'}});
test('content archives facts, separates decisions, preserves valid versions, links confirmed posts',async()=>{
 const e=env(),call=client(e),preview=await call('/content/preview',draft());assert.equal(preview.status,200);assert.ok(preview.value.input.context_id);assert.equal(preview.value.input.analysis,undefined);
 const created=await call('/content/generations',draft()),g=created.value;assert.equal(created.status,200);assert.equal(g.status,'completed');assert.equal(g.attempts[0].review.mock,true);assert.equal((await call('/content/generations',draft())).value.id,g.id);assert.equal(e.DB.c.prepare('SELECT count(*) n FROM content_generations').get().n,1);assert.equal(e.DB.c.prepare('SELECT count(*) n FROM generations').get().n,1);
 assert.equal((await call('/content/generations',{...draft(),brief:{channel:'threads',goal:'introduce'}})).status,409);
 const edit={expected_revision:0,title:g.result.title,body:g.result.body+' 오늘 무료 배송 999999원 쿠폰',hashtags:[],idempotency_key:'content-edit-bad'};
 const invalid=(await call('/content/generations/'+g.id+'/versions',edit)).value;assert.equal(invalid.validation.status,'failed');const after=(await call('/content/generations/'+g.id)).value;assert.equal(after.current_version_id,g.current_version_id);assert.equal(after.revision,1);
 const post={version_id:invalid.id,posted_at:new Date(Date.now()-10000).toISOString(),url:'https://blog.naver.com/example/1',confirmed:true,idempotency_key:'content-post-001'};assert.equal((await call('/content/generations/'+g.id+'/publications',post)).status,422);
 const valid=(await call('/content/generations/'+g.id+'/versions',{...edit,expected_revision:1,body:g.result.body,idempotency_key:'content-edit-good'})).value;assert.equal(valid.validation.status,'passed');post.version_id=valid.id;
 const pub=await call('/content/generations/'+g.id+'/publications',post);assert.equal(pub.status,200);assert.equal(pub.value.confirmation,'seller_reported');assert.equal(e.DB.c.prepare('SELECT COUNT(*) n FROM publications').get().n,1);assert.equal(e.DB.c.prepare('SELECT COUNT(*) n FROM executions').get().n,1);assert.equal((await call('/content/generations/'+g.id+'/publications',post)).value.id,pub.value.id);
 assert.equal((await call('/content/generations/'+g.id+'/versions',{...edit,idempotency_key:'stale-content-edit'})).status,409);
 assert.ok(JSON.stringify((await call('/output/database-schema')).value).includes('content_publications'));
});
test('four channels, store promotion, and required offer facts',async()=>{
 const call=client(env());for(const channel of ['blog','threads','x','daangn']){const g=(await call('/content/generations',draft(channel,'channel-test-'+channel))).value;assert.equal(g.status,'completed',channel+JSON.stringify(g));assert.equal(['threads','x'].includes(channel)?g.result.title==='':!!g.result.title,true);}
 assert.equal((await call('/content/generations',{target_type:'store',brief:{channel:'threads',goal:'introduce',store_facts:'원목 제품을 제작하는 아임우드입니다.'},idempotency_key:'content-store-001'})).value.status,'completed');
 assert.equal((await call('/content/generations',{target_type:'store',brief:{channel:'blog',goal:'introduce'},idempotency_key:'empty-store-test'})).status,422);
 assert.equal((await call('/content/preview',{...draft(),brief:{channel:'blog',goal:'offer',verified_offer:'상품 가격 10% 할인'}})).status,422);
 assert.equal((await call('/content/preview',{...draft(),unknown:true})).status,422);
});
test('shared policy versions do not change older draft checks',async()=>{
 const e=env(),call=client(e),g=(await call('/content/generations',draft())).value,p=(await call('/content/settings')).value;p.settings.channels.blog.body_limit=500;const payload={expected_revision:0,settings:p.settings,author:'도메인 담당',change_note:'블로그 소개를 간결하게'};
 assert.equal((await call('/content/settings',payload)).value.revision,1);assert.equal((await call('/content/settings',payload)).status,409);assert.equal((await call('/content/generations/'+g.id)).value.policy.revision,0);assert.equal((await call('/content/history')).value.items.length,2);assert.equal((await call('/content/generations',draft('blog','new-policy-test'))).value.policy.revision,1);
});
test('Gemini is reviewed independently, errors trigger rewrite, unsafe edits stay blocked',async()=>{
 const e=env(),call=client(e),p=(await call('/content/preview',draft())).value,name=p.input.facts.product_name;Object.assign(e,{CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:'test-model',GEMINI_API_KEY:'dummy'});let generated=0,reviews=0;
 e.MODEL_FETCH=async(url,init)=>{const b=JSON.parse(init.body);if(b.systemInstruction.parts[0].text.includes('독립 검토자')){reviews++;return reply({grounded:true,conditions_preserved:true,channel_fit:true,findings:[],...(b.generationConfig.responseFormat.text.schema.properties.seller_voice?{seller_voice:true,buyer_decision_help:true,selective_detail:true}:{})});}assert.ok(b.generationConfig.responseFormat.text.schema.properties.claims.items.properties.source_ref.enum.includes('product_name'));generated++;if(generated===1)return reply({title:name,body:name+' 무료 배송 99999원 쿠폰',hashtags:[],claims:[],warnings:[]});assert.ok(b.contents.length>=3);return reply({title:name,body:name,hashtags:[],claims:[{text:name,source_ref:'product_name',source_quote:name}],warnings:[]});};
 const g=(await call('/content/generations',draft())).value;assert.equal(g.status,'completed');assert.equal(g.attempts.length,2);assert.ok(g.attempts[0].validation.issues.some(i=>i.code==='UNCONFIRMED_OFFER'));assert.equal(reviews,1);assert.equal(g.attempts[1].review.mock,undefined);
 e.MODEL_FETCH=async(url,init)=>reply({grounded:false,conditions_preserved:true,channel_fit:true,findings:['확인되지 않은 성능 주장'],...(JSON.parse(init.body).generationConfig.responseFormat.text.schema.properties.seller_voice?{seller_voice:true,buyer_decision_help:true,selective_detail:true}:{})});const edit=(await call('/content/generations/'+g.id+'/versions',{expected_revision:0,title:name,body:name+' 신뢰할 수 있는 상품',hashtags:[],idempotency_key:'quality-reject-edit'})).value;assert.equal(edit.validation.status,'failed');assert.ok(edit.validation.issues.some(i=>i.code==='CONTENT_QUALITY'));assert.equal((await call('/content/generations/'+g.id)).value.current_version_id,g.current_version_id);
});
test('review outage and failed provider cannot pass as a mock',async()=>{
 const e=env(),call=client(e),p=(await call('/content/preview',draft())).value;Object.assign(e,{CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:'test-model',GEMINI_API_KEY:'dummy',MODEL_WAIT:async()=>{}});
 e.MODEL_FETCH=async(url,init)=>JSON.parse(init.body).systemInstruction.parts[0].text.includes('독립 검토자')?new Response('{}',{status:400}):reply({title:p.input.facts.product_name,body:p.input.facts.product_name,hashtags:[],claims:[],warnings:[]});const g=(await call('/content/generations',draft())).value;assert.equal(g.status,'validation_failed');assert.equal(g.current_version_id,null);assert.ok(g.validation.issues.some(i=>i.code==='CONTENT_REVIEW_FAILED'));
 e.MODEL_FETCH=async()=>new Response('{}',{status:400});const failed=(await call('/content/generations',draft('blog','provider-failed-key'))).value;assert.equal(failed.status,'provider_failed');assert.equal(failed.attempts[0].error_code,'MODEL_HTTP_400');assert.equal(failed.current_version_id,null);
});
test('source quotes and hashtags length are checked',()=>{
 const policy=JSON.parse(fs.readFileSync('.cloud-data/content-policy.json')),input={facts:{product_name:'원목 제품',price:'1000원'},brief:{channel:'x'}},o={title:'',body:'원목 제품',hashtags:[],claims:[{text:'원목 제품',source_ref:'product_name',source_quote:'나무 제품'}],warnings:[]};assert.equal(checkContent(o,input,policy).issues[0].code,'UNKNOWN_SOURCE');assert.equal(contentLength('가a','x'),3);assert.ok(checkContent({...o,body:'가'.repeat(120),hashtags:['#나무'],claims:[]},input,policy).issues.some(i=>i.code==='CHANNEL_LENGTH'));
});

test('quotes can contain exact excerpts but cannot paraphrase, fabricate numbers or merge sentences',()=>{
 assert.equal(quoteMatch('원목, 유리관\n중간 안내\n뒤쪽 양면테이프','원목, 유리관\n뒤쪽 양면테이프'),'multiple_exact_excerpts');
 assert.equal(quoteMatch('원목, 유리관\n중간 안내\n뒤쪽 양면테이프','원목, 유리관 뒤쪽 양면테이프'),null);
 assert.equal(quoteMatch('사이즈 30mm\n추가 안내','사이즈 40mm\n추가 안내'),null);
 assert.equal(quoteMatch('원목\n제품','원목 제품'),'contiguous');
 assert.equal(quoteMatch('상품 설명','  '),null);
});
