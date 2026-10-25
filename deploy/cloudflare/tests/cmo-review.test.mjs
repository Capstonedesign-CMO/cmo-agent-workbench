import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {buildCmoReview} from '../cmo-review.mjs';
import {advertisingSource} from '../advertising-source.mjs';
const metric=(recent,previous=null)=>({label:'광고 클릭률',unit:'%',recent,previous,change_percent:null,status:recent===null?'unavailable':'partial'});
const context=()=>({snapshot_id:'s1',product:{name:'차량용 탁상용 원목 십자가',detail_text:'작가가 디자인한 차량용 & 탁상용 십자가입니다.',seo:{pageTitle:'작가의 십자가 이야기',sellerTags:[{text:'40대여성'},{text:'세례식선물'}]}},analysis:{orders:{initial_quantity:{...metric('0','2'),label:'최초 주문 수량',unit:'개',status:'complete'}},advertising:{status:'partial',metrics:{ctr_percent:metric('0')}},marketing:{metrics:{}}},periods:{recent:{start:'2026-09-13',end:'2026-10-10'}}});
test('partial advertising retains observed zero without inventing comparison, visits or profit',()=>{
 const c=context(),r=buildCmoReview(c);assert.equal(r.areas.length,5);
 assert.equal(r.areas[0].metrics[0].recent,'0');assert.equal(r.areas[0].metrics[0].previous,null);
 assert.match(r.areas[0].findings[1].text,/비교할 수 없/);
 assert.equal(r.areas[0].metrics[0].context_ref,'/analysis/advertising/metrics/ctr_percent');
 assert.match(r.areas[4].missing.join(),/전체 방문/);assert.match(r.areas[4].missing.join(),/LTV/);
 assert.deepEqual(c,context());
});
test('search findings quote source fields and tags never become customer demographics',()=>{
 const r=buildCmoReview(context()),s=r.areas[1];
 assert.match(s.findings.map(f=>f.text).join(),/차량용/);assert.match(s.findings.map(f=>f.text).join(),/실제 구매자 연령·성별 자료는 아니/);
 assert.match(s.missing.join(),/검색 순위/);assert.match(r.areas[3].missing.join(),/사진 분석을 완료한 뒤/);
});
test('missing descriptions, ads and order data do not become zero or confirmed page defects',()=>{
 const r=buildCmoReview({product:{name:'상품'},analysis:{orders:{},advertising:{status:'unavailable'}},periods:{}});
 assert.equal(r.areas[0].metrics.length,0);assert.equal(r.areas[2].metrics.length,0);
 assert.match(r.areas[2].missing.join(),/문구가 없는 상품으로 판단하지/);
 assert.match(r.introduction,/판매 변화/);
});
test('UI escapes product source and shows recent-only metrics with explicit no-comparison label',()=>{
 const c=context();c.product.name='<script>상품';const ctx=vm.createContext({window:{}});vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/cmo-review.js','utf8'),ctx);
 const html=ctx.window.CMOReview.render(buildCmoReview(c));assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);assert.match(html,/0<small>%/);assert.match(html,/이전 값 미확보 · 비교 불가/);
});
test('ad types come from verified links in the displayed period, never unrelated ads',()=>{
 const meta={ad_inventory:[{ad_id:'a',type:'SHOPPING_PRODUCT_AD'},{ad_id:'b',type:'OTHER'}]};
 const link={ad_id:'a',verification:'verified',valid_from:'2026-09-01',valid_to:'2026-10-10'};
 const source=advertisingSource(meta,[link,{...link,ad_id:'b',verification:'current_only'},{...link,ad_id:'b',valid_to:'2026-08-01'}],{start:'2026-09-13',end:'2026-10-10'});
 assert.equal(source.platform,'네이버 검색광고');assert.deepEqual(source.types,[{code:'SHOPPING_PRODUCT_AD',label:'쇼핑검색광고'}]);
 assert.equal(source.linked_ads,1);assert.match(source.placement_note,/確認|확인할 수 없/);
 const unknown=advertisingSource(meta,[{...link,ad_id:'missing'}]);assert.equal(unknown.types[0].label,'광고 유형 미확인');
 assert.equal(advertisingSource(null).platform,'플랫폼 미확인');
});

test('diagnosis never blames conversion for order decline or turns incomplete data into a trend',()=>{
 const sandbox=vm.createContext({window:{}});vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/cmo-review.js','utf8'),sandbox);
 const ui=sandbox.window.CMOReview,c=context();let d=ui.diagnosis(buildCmoReview(c));
 assert.match(d.headline,/판매가 줄/);assert.match(d.interpretation,/보러 오는 사람이 줄었는지, 보고도 덜 샀는지/);
 c.analysis.orders.initial_quantity.status='partial';d=ui.diagnosis(buildCmoReview(c));assert.equal(d.comparable,false);assert.match(d.headline,/이전과 비교할 기록은 아직 부족/);
 delete c.analysis.orders.initial_quantity;assert.match(ui.diagnosis(buildCmoReview(c)).headline,/자료를 더 모으고/);
});
test('paid-ad clicks without conversions remain distinct from all-store sales and verified causation',()=>{
 const sandbox=vm.createContext({window:{}});vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/cmo-review.js','utf8'),sandbox);
 const c=context();c.analysis.advertising.metrics.clicks={...metric('20'),unit:'회'};c.analysis.advertising.metrics.purchase_conversions={...metric('0'),unit:'건'};
 const d=sandbox.window.CMOReview.diagnosis(buildCmoReview(c));assert.match(d.interpretation,/광고를 통한 구매는 0건/);assert.match(d.interpretation,/아래에서 살펴봐요/);
});

test('uncertain decline continues to a source-specific task and only available follow-up metrics',()=>{
 const c=context(),r=buildCmoReview(c),p=r.response_plan;
 assert.match(p.reasons[0].text,/상품명에 있는/);
 assert.match(p.task.detail,/검색설정 → 페이지 제목/);
 assert.equal(p.task.current_text,c.product.seo.pageTitle);
 assert.deepEqual(p.follow_up.metrics.map(m=>m.context_ref),['/analysis/orders/initial_quantity']);
 assert.equal(p.follow_up.metrics[0].recent,'0');
 assert.doesNotMatch(JSON.stringify(p),/product_views|visitors|검색 순위 상승|감소 원인입니다/);
 assert.match(p.follow_up.note,/효과라고 단정하지/);
 const sandbox=vm.createContext({window:{}});vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/cmo-review.js','utf8'),sandbox);
 const html=sandbox.window.CMOReview.render(r);
 for(const text of ['확인해볼 이유','지금 해볼 작업','다음에 확인할 것','구체적인 수정안 만들기'])assert.ok(html.includes(text));
 assert.doesNotMatch(html,/감소 원인은 아직 분리|전환 저하|수요 지속성/);
});
test('unavailable ad purchases never become zero and an explicit no-edit answer is respected',()=>{
 const c=context();c.seller_conditions={available_actions:[]};
 c.analysis.advertising.metrics.clicks={...metric('20'),unit:'회'};
 c.analysis.advertising.metrics.purchase_conversions={...metric(null),unit:'건'};
 const r=buildCmoReview(c);assert.equal(r.response_plan.task.kind,'check');
 assert.doesNotMatch(r.response_plan.task.title,/수정안 만들기/);
 assert.doesNotMatch(r.response_plan.reasons.map(x=>x.text).join(),/구매는 아직 없/);
 const sandbox=vm.createContext({window:{}});vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/cmo-review.js','utf8'),sandbox);
 assert.doesNotMatch(sandbox.window.CMOReview.diagnosis(r).interpretation,/구매는 0건/);
});
test('missing metrics do not promise unconnected traffic tracking and source copy is escaped',()=>{
 const c={product:{name:'차량용 상품',seo:{pageTitle:'<script>작가의 상품</script>'}},analysis:{orders:{},advertising:{status:'unavailable'}}};
 const r=buildCmoReview(c);assert.equal(r.response_plan.follow_up.metrics.length,0);
 assert.match(r.response_plan.follow_up.note,/수집 상태/);
 const sandbox=vm.createContext({window:{}});vm.runInContext(fs.readFileSync('../../src/cmo_context/web/mvp/cmo-review.js','utf8'),sandbox);
 const html=sandbox.window.CMOReview.render(r);assert.doesNotMatch(html,/<script>/);assert.match(html,/&lt;script&gt;/);
});
