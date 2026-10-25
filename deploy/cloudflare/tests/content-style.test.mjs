import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {selectedStyle,validateStylePlaybook,excerptCatalog} from '../content-style.mjs';
import {contentMessages,checkContent,validateContentPolicy} from '../content.mjs';
const spec=JSON.parse(fs.readFileSync('../../config/content-style.v1.json'));
const base=JSON.parse(fs.readFileSync('.cloud-data/content-policy.json'));
const input=(name,channel='blog')=>({facts:{product_name:name,detail_text:'브랜드 공방 소개와 증정품 십자가 키링',landing_url:'https://example.com/p'},brief:{channel,goal:'introduce'},brand_style:{tone:'차분한 설명'}});
test('every rule has resolvable sources and explicit evidence limits',()=>{
 assert.equal(validateStylePlaybook(spec),spec);
 const bad=structuredClone(spec);bad.product_groups[0].source_case_ids=['invented'];assert.throws(()=>validateStylePlaybook(bad));
 bad.product_groups[0].source_case_ids=['C01'];bad.sources[0].url='javascript:alert(1)';assert.throws(()=>validateStylePlaybook(bad));
 assert.doesNotThrow(()=>validateContentPolicy(base,base));
});
test('product-specific grouping never uses gifts or brand text as identity',()=>{
 for(const [name,id] of [['원목 독서대','reading_stand'],['첫영성체 십자가 키링','keyring'],['세례선물 묵주팔찌','bracelet'],['천주교 목각인형','religious_gift'],['원목 티테이블','furniture'],['새 상품','general']])assert.equal(selectedStyle(input(name),base).product_group.id,id);
 assert.equal(selectedStyle({facts:{store_facts:'키링을 만드는 공방'},brief:{channel:'blog'}},base).product_group.id,'general');
});
test('all four channels select their own rules without transferring case outcomes into facts',()=>{
 for(const channel of ['blog','threads','x','daangn']){
  const i=input('십자가 키링',channel),before=structuredClone(i),msg=contentMessages(i,base),sent=JSON.parse(msg[1].content);
  assert.equal(sent.style_profile.channel,channel);assert.deepEqual(sent.facts,before.facts);assert.deepEqual(i,before);
  assert.equal(sent.allowed_source_refs.includes('style_profile'),false);
  assert.equal(JSON.stringify(sent.style_profile).includes('reported_outcome'),false);
  assert.match(msg[0].content,/facts만 근거/);
 }
});
test('historical draft policies do not inherit a later playbook',()=>{
 const old=structuredClone(base);delete old.style_playbook;
 assert.equal(selectedStyle(input('십자가 키링'),old),null);
 const changed=structuredClone(base);changed.style_playbook.channels.blog.tone=['담백한 설명'];
 assert.notDeepEqual(selectedStyle(input('십자가 키링'),changed).tone,selectedStyle(input('십자가 키링'),base).tone);
});
test('quote candidates preserve original text and never become new claim reference keys',()=>{
 const facts={detail_text:'소재: LDPE, 열쇠고리\n\u200b\n옵션: 파랑',price:'1000원'};
 const units=excerptCatalog(facts);assert.equal(units.length,3);
 for(const unit of units)assert.ok(facts[unit.source_ref].includes(unit.source_quote));
 assert.equal(units[0].source_quote,'소재: LDPE, 열쇠고리');
 const sent=JSON.parse(contentMessages({...input('키링'),facts},base)[1].content);
 assert.equal(sent.allowed_source_refs.includes('source_excerpt_catalog'),false);
});
test('long keyword-list product names are not passed through as a blog title',()=>{
 const i=input('원목독서대 접이식 각도조절 높이조절 성경책 나무책받침대 세례선물 견진선물 축일 심상무작가');
 const out={title:i.facts.product_name+' 선택 가이드',body:'원목 독서대의 선택 정보를 소개합니다.',hashtags:[],claims:[],warnings:[]};
 assert.ok(checkContent(out,i,base).issues.some(x=>x.code==='CONTENT_STRUCTURE'));
 out.title='각도와 높이를 조절하는 원목독서대, 고르기 전 확인할 것';
 assert.equal(checkContent(out,i,base).issues.some(x=>x.code==='CONTENT_STRUCTURE'),false);
});
test('book stand dimensions alone never prove thick-book load support',()=>{
 const i=input('원목독서대');i.facts.detail_text='각도와 높이를 조절합니다. 가로 400mm입니다.';
 const out={title:'독서대 선택 정보',body:'두꺼운 책을 안정적으로 거치할 수 있는 독서대입니다.',hashtags:[],claims:[],warnings:[]};
 assert.ok(checkContent(out,i,base).issues.some(x=>x.code==='UNSUPPORTED_PROPERTY'));
 out.body='각도와 높이를 조절하는 독서대입니다.';assert.equal(checkContent(out,i,base).issues.some(x=>x.code==='UNSUPPORTED_PROPERTY'),false);
 out.body='두꺼운 책을 안정적으로 거치할 수 있는 독서대입니다.';i.facts.detail_text+='두꺼운 책을 안정적으로 거치할 수 있습니다.';assert.equal(checkContent(out,i,base).issues.some(x=>x.code==='UNSUPPORTED_PROPERTY'),false);
});
