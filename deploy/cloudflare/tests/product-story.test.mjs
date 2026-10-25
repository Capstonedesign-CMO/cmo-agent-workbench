import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {buildProductStory} from '../product-story.mjs';
const context=()=>({product:{name:'첫영성체 세례선물 목각인형',detail_text:'심상무 작가가 나무를 깎고 다듬어 만든 상품입니다.\n책상 곁에 두는 목각인형입니다.\n리뷰이벤트 상품으로 가죽 키링을 증정합니다.',seo:{sellerTags:[{text:'40대여성'}]}},analysis:{orders:{initial_quantity:{label:'최초 주문 수량',unit:'개',status:'complete',previous:'10',recent:'0',change_percent:'-100'}},advertising:{}},periods:{}});
test('qualitative source facts exclude giveaway features and demographic tags; reads do not mutate source',()=>{
 const c=context(),before=structuredClone(c),story=buildProductStory(c);
 assert.deepEqual(c,before);assert.equal(story.features.length,4);
 for(const f of story.features){const key=f.evidence.context_ref.split('/').at(-1);assert.ok(c.product[key].replace(/\s+/g,' ').includes(f.evidence.quote));assert.doesNotMatch(f.evidence.quote,/가죽/);}
 assert.deepEqual(story.scenarios.map(s=>s.id),['communion','baptism']);
 assert.doesNotMatch(JSON.stringify(story),/40대|여성/);assert.doesNotMatch(story.source_copy,/리뷰|가죽|증정/);
 assert.match(story.source_copy,/나무를 깎고/);
});
test('channel directions distinguish observed link priority from untested product-fit ideas',()=>{
 const c=context();let story=buildProductStory(c);assert.equal(story.priority_channel,null);assert.match(story.recommendation_basis,/미검증/);
 c.analysis.channel_response={comparison:{priority_channel:'threads'}};story=buildProductStory(c);
 assert.equal(story.channels[0].id,'threads');assert.match(story.channels[0].basis,/비교된 링크/);
 assert.doesNotMatch(story.channels[0].metric,/매출|ROAS|방문/);
});
test('missing source and zero orders stay distinct, and negated source does not become an attribute',()=>{
 const empty=buildProductStory({product:{},analysis:{}});assert.equal(empty.features.length,0);assert.equal(empty.scenarios.length,0);assert.equal(empty.observations,null);
 assert.equal(buildProductStory(context()).observations.recent,'0');
 const negative=buildProductStory({product:{name:'장식',detail_text:'원목이 아닌 상품입니다.'},analysis:{}});assert.ok(!negative.features.some(f=>f.id==='material'));
});
test('saved pattern hypotheses remain unverified and invalid lineage is omitted',()=>{
 const input={facts:[{fact_id:'peak_week',label:'최대 주간',values:{start:'2026-09-01',end:'2026-09-07',quantity:'12'}}]};
 const good={explanation:'단체 구매일 가능성',alternatives:['개인의 복수 구매'],pattern_refs:['peak_week']};
 const story=buildProductStory(context(),{input,run:{status:'completed',hypotheses:[good,{...good,pattern_refs:['invented']}]}});
 assert.equal(story.hypotheses.length,1);assert.equal(story.hypotheses[0].status,'unverified');assert.equal(story.peak_week.quantity,'12');
});
test('product analysis keeps qualitative interpretation and evidence separate from content drafting',()=>{
 const sandbox=vm.createContext({window:{}});vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/product-story.js','utf8'),sandbox);
 const html=sandbox.window.CMOProductStory.render(buildProductStory(context()));
 assert.match(html,/고객의 비교 기준/);assert.match(html,/근거 원문/);assert.match(html,/이전 10 → 최근 0 개/);
 assert.match(html,/data-story-visual/);assert.doesNotMatch(html,/data-story-channel|data-visual-content|소개 초안|<input|<form/);
});
test('source/model text is escaped including dynamic detail panels',()=>{
 const sandbox=vm.createContext({window:{}});vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/product-story.js','utf8'),sandbox);
 const c=context();c.product.name='<img src=x onerror=alert(1)> 세례선물';c.product.detail_text='<script>책상에 두는 목각인형입니다.</script>';
 const html=sandbox.window.CMOProductStory.render(buildProductStory(c));assert.doesNotMatch(html,/<script>|<img src=x/);assert.match(html,/&lt;/);
});
