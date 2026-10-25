import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {checkContent,contentMessages,contentReviewSchema,inspectContent} from '../content.mjs';
import {validateStylePlaybook} from '../content-style.mjs';
const policy=JSON.parse(fs.readFileSync('.cloud-data/content-policy.json'));
const input=channel=>({facts:{product_name:'접이식 원목독서대',detail_text:'각도와 높이를 조절합니다.',landing_url:'https://example.com/p'},brief:{channel,goal:'introduce'},brand_style:{tone:'차분한 설명'}});
const output=body=>({title:'각도와 높이를 조절하는 원목독서대',body,hashtags:[],claims:[],warnings:[]});
test('boilerplate opening is blocked, a concrete choice explanation remains allowed',()=>{
 const i=input('blog');assert.ok(checkContent(output('소중한 분께 특별한 선물을 소개합니다.'),i,policy).issues.some(x=>x.code==='CONTENT_EDITORIAL'));
 assert.equal(checkContent(output('독서대를 고를 때 각도와 높이를 함께 확인해 보세요. 이 독서대는 둘 다 조절할 수 있습니다.'),i,policy).status,'passed');
 const old=structuredClone(policy);delete old.style_playbook.channels.blog.editorial;
 assert.equal(checkContent(output('소중한 분께 특별한 선물을 소개합니다.'),i,old).issues.some(x=>x.code==='CONTENT_EDITORIAL'),false);
});
test('Daangn excessive catalogue copy is blocked without tightening unrelated channels',()=>{
 const o=output('상품 설명 '.repeat(50)+'\n\n'+'상품 설명 '.repeat(50)+'\n\n'+'상품 설명 '.repeat(50));assert.ok(checkContent(o,input('daangn'),policy).issues.some(x=>x.code==='CONTENT_EDITORIAL'));
 assert.equal(checkContent(o,input('blog'),policy).issues.some(x=>x.code==='CONTENT_EDITORIAL'),false);
});
test('a natural rewrite cannot turn a minimum age into an exact duration',()=>{
 const i=input('blog');i.facts.detail_text='20년이상 건조된 통나무를 사용합니다.';
 const o=output('20년 동안 건조한 통나무를 사용해요.');o.claims=[{text:o.body,source_ref:'detail_text',source_quote:i.facts.detail_text}];
 assert.ok(checkContent(o,i,policy).issues.some(x=>x.code==='CONDITION_LOSS'));
 o.body='20년 이상 건조된 통나무를 사용해요.';o.claims[0].text=o.body;assert.equal(checkContent(o,i,policy).issues.some(x=>x.code==='CONDITION_LOSS'),false);
 o.body='최소 20년 건조된 통나무를 사용해요.';o.claims[0].text=o.body;assert.equal(checkContent(o,i,policy).issues.some(x=>x.code==='CONDITION_LOSS'),false);
});
test('editorial policy edits are bounded and new review dimensions are version scoped',()=>{
 assert.doesNotThrow(()=>validateStylePlaybook(policy.style_playbook));
 const bad=structuredClone(policy.style_playbook);bad.channels.blog.editorial.body_max_chars=999999;assert.throws(()=>validateStylePlaybook(bad));
 assert.ok(contentReviewSchema(input('blog'),policy).required.includes('buyer_decision_help'));
 assert.equal(contentReviewSchema(input('x'),policy).required.includes('buyer_decision_help'),false);
 const old=structuredClone(policy);delete old.style_playbook.channels.blog.editorial;
 assert.equal(contentReviewSchema(input('blog'),old).required.includes('buyer_decision_help'),false);
 const msg=contentMessages(input('blog'),policy);assert.match(msg[0].content,/販売者|판매자 문안 편집 계약/);assert.match(msg[0].content,/고객 질문.*꾸미면 안/);
});
test('factual correctness cannot override missing buyer decision help or an unresolved finding',async()=>{
 const i=input('blog'),o=output('각도와 높이를 조절하는 원목독서대입니다.');
 const env={CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:'test',GEMINI_API_KEY:'dummy',MODEL_FETCH:async()=>new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({grounded:true,conditions_preserved:true,channel_fit:true,seller_voice:true,buyer_decision_help:false,selective_detail:true,findings:['사양을 나열할 뿐 고를 기준이 없음']})}]}}]}),{headers:{'Content-Type':'application/json'}})};
 const checked=await inspectContent(env,{},i,o,policy);assert.equal(checked.validation.status,'failed');assert.equal(checked.review.result.grounded,true);assert.equal(checked.review.result.buyer_decision_help,false);
});
test('review keeps unadvertised source events separate from the actual product introduction',async()=>{
 const i=input('daangn');i.facts.detail_text='월넛은 검정색입니다. 별도 리뷰 이벤트에서 키링을 증정합니다.';
 const env={CMO_LLM_PROVIDER:'gemini',CMO_LLM_MODEL:'test',GEMINI_API_KEY:'dummy',MODEL_FETCH:async(url,init)=>{
  const req=JSON.parse(init.body),sent=JSON.parse(req.contents[0].parts[0].text);
  assert.equal(sent.review_scope.offer_advertised,false);assert.equal(sent.review_scope.offer_verified,false);
  return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({grounded:true,conditions_preserved:true,channel_fit:true,seller_voice:true,buyer_decision_help:true,selective_detail:true,findings:[]})}]}}]}),{headers:{'Content-Type':'application/json'}});
 }};
 assert.equal((await inspectContent(env,{},i,output('월넛은 검정색이에요. 원하는 나무색을 확인해 보세요.'),policy)).validation.status,'passed');
});
