import test from 'node:test';
import assert from 'node:assert/strict';
import {compile,observe,validatePlan,previewPatches,buildDecisionRequest,validateJudgments,normalizeSettings} from '../../../src/cmo_context/web/action-lab/engine.mjs';

// Synthetic fixture: no private product exports or provider credentials needed.
function fixture(){return {schema_version:'action-lab.snapshot.v1',digest:'fixture-digest',product:{product_id:'test-product',name:'룸미러차걸이 세례선물 견진선물 축일성물 아임우드',price:'100',seo:{metaDescription:'탁상용십자가 스탠드십자가'},options:{optionCombinations:[{optionName1:'월넛(검정색)',usable:true},{optionName1:'참죽나무(붉은색)',usable:true}]},detail_text:[
'소중한 사람의 가까운 곳에,','안전운전 하기를 소망하는 차안에,','심상무 작가가 디자인 한','차량용 룸미러 차걸이십자가입니다.',
'(월넛 : 검정색, 참죽나무 : 붉은색)','월넛(검정색): 가로40X세로55X높이5(mm)','참죽나무(붉은색): 가로40X세로55X높이5(mm)',
'소재: 월넛, 참죽나무, 평화십자가(백금도금), 매듭끈','* 사이즈는 mm, 줄길이는 200mm 내외','',
'* 수작업이라 약간의 오차가 있을 수 있습니다.','심상무 작가의\n입체십자가 5종','리뷰이벤트 증정 키링 · 목각인형'].join('\n')},
reviewed_scope:{product_id:'test-product',event_boundary:'심상무 작가의\n입체십자가 5종'},metrics:{orders:{previous:'1',recent:'0'},ad_clicks:{recent:'60'},ad_cost:{recent:'15000'},ad_purchases:{recent:'0'}}};}

test('composes four supported tasks into three fields; keeps input immutable',()=>{
 const s=fixture(),before=JSON.stringify(s),p=compile(s);
 assert.equal(p.steps.length,4);assert.equal(p.fields.length,3);assert.equal(p.validation.status,'passed');assert.equal(JSON.stringify(s),before);
 const detail=p.fields.find(f=>f.target==='/product/detail_text').after;
 for(const text of ['심상무 작가의\n입체십자가 5종','리뷰이벤트 증정 키링','백금도금','줄길이는 200mm 내외','수작업이라 약간의 오차'])assert.ok(detail.includes(text),text);
 assert.equal(detail.split('가로40X세로55X높이5(mm)').length-1,2);
 assert.ok(p.steps.find(s=>s.id==='specs').depends_on.includes('intro'));
});
test('missing size blocks only dependent task; never holds every proposal',()=>{
 const p=compile(fixture(),{omit_size:true});assert.equal(p.steps.length,3);assert.equal(p.validation.status,'passed');
 assert.equal(p.candidates.find(c=>c.id==='specs').status,'missing_evidence');
 assert.ok(!p.observation.facts.some(f=>f.id==='size'));
 assert.ok(p.fields.find(f=>f.target==='/product/detail_text').after.includes('가로40X세로55X높이5(mm)'));
});
test('disabling a task removes only its patch and dependencies are rebuilt',()=>{
 const p=compile(fixture(),{parts:['specs']});assert.equal(p.steps.length,1);assert.deepEqual(p.steps[0].depends_on,[]);assert.equal(p.validation.status,'passed');
 const empty=compile(fixture(),{parts:[]});assert.deepEqual(empty.fields,[]);assert.equal(empty.validation.status,'passed');
});
test('unusable option cannot become a confirmed sale option',()=>{
 const s=fixture();s.product.options.optionCombinations[1].usable=false;const p=compile(s);
 assert.ok(!p.observation.facts.some(f=>f.id==='options'));assert.equal(p.candidates.find(c=>c.id==='specs').status,'missing_evidence');
});
test('event benefits cannot supply missing main-product materials',()=>{
 const s=fixture();s.product.detail_text=s.product.detail_text.replace('소재: 월넛, 참죽나무, 평화십자가(백금도금), 매듭끈','소재 안내 없음')+'\n소재: 목각인형';
 const p=compile(s);assert.ok(!p.observation.facts.some(f=>f.id==='materials'));assert.ok(!p.fields.some(f=>f.after.includes('소재: 목각인형') && f.target!=='/product/detail_text'));
 assert.equal(p.candidates.find(c=>c.id==='specs').status,'missing_evidence');
});
test('unknown source boundary or wrong reviewed identity fails closed',()=>{
 const s=fixture();s.reviewed_scope.event_boundary='unknown';assert.throws(()=>compile(s),/경계/);
 s.reviewed_scope.product_id='other';assert.throws(()=>compile(s),/상품 범위/);
});
for(const [scenario,code] of [['foreign_product','PRODUCT_MISMATCH'],['invented_shipping','UNSUPPORTED_COPY'],['target_conflict','TARGET_CONFLICT']]) {
 test(`injected ${scenario} blocks copyable fields with ${code}`,()=>{
  const p=compile(fixture(),{scenario});assert.equal(p.validation.status,'blocked');assert.ok(p.validation.issues.some(i=>i.code===code));assert.deepEqual(p.fields,[]);
 });
}
test('even a single unsupported adjective fails canonical-copy check',()=>{
 const s=fixture(),p=compile(s);p.steps[0].after+=' 최고급';const v=validatePlan(s,p.observation,p.steps);
 assert.ok(v.issues.some(i=>i.code==='UNSUPPORTED_COPY'));
});
test('source-ref laundering cannot override canonical evidence',()=>{
 const s=fixture(),p=compile(s);p.steps[0].bindings[0].quote='목각인형';
 assert.ok(validatePlan(s,p.observation,p.steps).issues.some(i=>i.code==='UNBOUND_FACT'));
});
test('stale registered value cannot be patched',()=>{
 const s=fixture(),p=compile(s);s.product.name='판매자가 다른 화면에서 수정';
 assert.ok(validatePlan(s,p.observation,p.steps).issues.some(i=>i.code==='STALE_TARGET'));
 assert.deepEqual(previewPatches(s,p.observation,p.steps).fields,[]);
});
test('ambiguous exact anchor is blocked rather than replacing arbitrary occurrence',()=>{
 const s=fixture(),p=compile(s);s.product.detail_text+='\n'+p.steps.find(s=>s.id==='intro').before;
 assert.ok(validatePlan(s,p.observation,p.steps).issues.some(i=>i.code==='STALE_TARGET'));
});
test('unsupported field and dependency ordering are blocked',()=>{
 const s=fixture(),p=compile(s);p.steps[0].target='/product/price';
 assert.ok(validatePlan(s,p.observation,p.steps).issues.some(i=>i.code==='UNKNOWN_OPERATION'));
 const q=compile(s);q.steps.reverse();assert.ok(validatePlan(s,q.observation,q.steps).issues.some(i=>i.code==='DEPENDENCY_ORDER'));
});
test('judgment adapter binds to exact product+snapshot; cannot add operator or invented copy',()=>{
 const s=fixture(),r=buildDecisionRequest(s);assert.equal(Object.keys(r.questions).length,4);assert.ok(!JSON.stringify(r).includes('리뷰이벤트 증정 키링'));
 const j={snapshot_digest:s.digest,product_id:s.product.product_id,answers:Object.fromEntries(Object.keys(r.questions).map(id=>[id,{choice:'recommend'}]))};
 assert.equal(compile(s,{},j).validation.status,'passed');
 j.answers.specs.choice='defer';assert.ok(!compile(s,{},j).steps.some(s=>s.id==='specs'));
 j.snapshot_digest='old';assert.throws(()=>validateJudgments(j,s),/버전/);
 j.snapshot_digest=s.digest;j.answers.specs.choice='change_price';assert.throws(()=>validateJudgments(j,s),/선택지/);
});
test('a model cannot bypass missing evidence by recommending an ineligible task',()=>{
 const s=fixture(),j={snapshot_digest:s.digest,product_id:s.product.product_id,answers:Object.fromEntries(['title','seo','intro','specs'].map(id=>[id,{choice:'recommend'}]))};
 assert.equal(compile(s,{omit_size:true},j).candidates.find(c=>c.id==='specs').status,'missing_evidence');
});
test('unknown configuration, duplicated tasks, and invalid scenarios rejected',()=>{
 for(const input of [{parts:['price']},{parts:['title','title']},{omit_size:'true'},{scenario:'live'},{provider:'openai'}])assert.throws(()=>normalizeSettings(input));
});
test('search-effect gap and image-position gap remain explicit in output',()=>{
 const p=compile(fixture());assert.equal(p.observation.scope.images_read,false);assert.match(p.follow_up.unavailable,/자연 검색/);
 assert.equal(p.measurement.api_cost_usd,0);assert.equal(p.measurement.external_calls,0);
});
