import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import profile from '../../../config/content-kakao.v1.json' with {type:'json'};
import {kakaoContentPolicy,KAKAO_CONTENT_PROFILE} from '../content-kakao-policy.mjs';
import {validateContentPolicy,contentMessages} from '../content.mjs';

test('Kakao C+·D profile pins the existing guides and every channel excerpt',()=>{
 for(const [name,expected] of Object.entries(profile.source_sha256))
  assert.equal(createHash('sha256').update(fs.readFileSync('../../'+name)).digest('hex'),expected);
 const base=JSON.parse(fs.readFileSync('.cloud-data/content-policy.json'));
 const original={revision:7,settings:base};
 const snapshot=JSON.stringify(original),next=kakaoContentPolicy(original);
 assert.equal(JSON.stringify(original),snapshot);
 assert.equal(next.profile_id,KAKAO_CONTENT_PROFILE);
 assert.equal(next.parent_policy_version,base.version);
 assert.equal(next.settings.style_playbook,undefined);
 assert.equal(next.settings.review_instructions,base.review_instructions);
 assert.equal(next.settings.max_rewrites,base.max_rewrites);
 validateContentPolicy(next.settings,base);
 for(const channel of ['blog','threads','x','daangn']){
  assert.equal(next.settings.channels[channel].body_limit,base.channels[channel].body_limit);
  const messages=contentMessages({facts:{product_name:'원목 상품'},brief:{channel},brand_style:{}},next.settings);
  const system=messages[0].content;
  assert.ok(system.includes(profile.c_guideline));
  assert.ok(system.includes(profile.d_guideline));
  for(const e of profile.reference_excerpts[channel])assert.ok(system.includes(e.excerpt));
  for(const [other,examples] of Object.entries(profile.reference_excerpts))
   if(other!==channel)for(const e of examples)assert.ok(!system.includes(e.excerpt));
  assert.ok(system.includes('landing_url'));
  assert.ok(!system.includes('추가 작성 원칙 · 연구'));
 }
});
