// Offline replay: same captured products, no provider/store/production DB calls.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {detectCases,buildMvpV2} from '../deploy/cloudflare/mvp-v2.mjs';
const R=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=p=>JSON.parse(fs.readFileSync(path.join(R,p),'utf8'));
const records=read('var/mvp-v2/records.json'),catalog=read('var/mvp-v2/catalog.json');
const today=process.env.CMO_REPLAY_TODAY||'2026-10-28';
const rows=records.map(r=>{
 const p=r.product,d=detectCases(r,catalog,{today}),tags=p.seo?.sellerTags;
 return {product_id:p.product_id,name:p.name,tags_captured:Array.isArray(tags),tag_count:Array.isArray(tags)?tags.length:null,
  v03_g03:Array.isArray(tags)&&tags.length<10,v05_g03:d.cases.some(x=>x.id==='G03'),
  v03_g02:d.repeated.length>0,v05_g02:d.cases.some(x=>x.id==='G02'),seo_review:d.seo};
});
const overview=buildMvpV2(catalog,records,{today});
const sha=p=>createHash('sha256').update(fs.readFileSync(path.join(R,p))).digest('hex');
const result={scope:'Same local 52-product captured dataset. Old/new G02/G03 checks only; counts are review signals, not SEO accuracy or ranking gains.',
 replay_today:today,sales_end:catalog.sales_period_end,n:rows.length,model_calls:0,production_writes:0,
 fixture_sha256:{records:sha('var/mvp-v2/records.json'),catalog:sha('var/mvp-v2/catalog.json')},
 rule_versions:{before:'0.3',after:'0.5'},
 summary:{old_g03:rows.filter(x=>x.v03_g03).length,new_g03:rows.filter(x=>x.v05_g03).length,
  removed_count_only:rows.filter(x=>x.v03_g03&&!x.v05_g03).length,
  old_g02:rows.filter(x=>x.v03_g02).length,new_g02:rows.filter(x=>x.v05_g02).length,
  restricted_tag_api_collected:rows.filter(x=>x.seo_review.tag_issues.some(t=>t.kind==='restricted_tag')).length},
 top3:overview.top3.map(x=>({product_id:x.product_id,name:x.name,case:x.primary.id,actions:x.actions.map(a=>a.id)})),products:rows};
const O=path.join(R,'output/catalog-review-v05-20261028');fs.mkdirSync(O,{recursive:true});
fs.writeFileSync(path.join(O,'replay.json'),JSON.stringify(result,null,2)+'\n');
const h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const tr=rows.filter(x=>x.v03_g03||x.v05_g03).map(x=>`<tr><td>${h(x.name)}</td><td>${x.tag_count}</td><td>${x.v03_g03?'후보':'—'}</td><td>${x.v05_g03?'품질 점검 후보':'개수만으로 제안하지 않음'}</td></tr>`).join('');
const html=`<!doctype html><html lang="ko"><meta charset="utf-8"><title>Case v0.5 적용 검토</title><style>
*{box-sizing:border-box}body{margin:0;background:#111b15;color:#f5f7ee;font:17px/1.7 Pretendard,system-ui,sans-serif}main{max-width:1120px;margin:auto;padding:54px 40px}h1{font-size:42px;margin:12px 0}h2{margin-top:44px;font-size:26px}p{color:#cbd5ca}.label{color:#63df65;font-weight:800}.numbers{display:flex;gap:40px;padding:25px 0;border-block:1px solid #475746}.numbers b{font-size:42px;color:#63df65;display:block}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:14px;border-bottom:1px solid #475746;vertical-align:top}th{color:#63df65}code{color:#b4f286}li{margin:9px 0}a{color:#89b6ff}.small{font-size:14px}section{padding-bottom:24px}details{margin:20px 0}pre{white-space:pre-wrap;font-size:13px}</style><main>
<span class="label">CMO / CASE REVIEW · 2026-10-28</span><h1>Case v0.3 → v0.5</h1>
<p>태그를 채우는 제안에서 등록 근거를 확인하는 점검으로 변경. 케이스의 출처와 내부 가설을 구분.</p>
<div class="numbers"><div><b>51</b>같은 Case ID</div><div><b>50</b>기존 Action ID 유지</div><div><b>${result.summary.old_g03} → ${result.summary.new_g03}</b>태그 점검 후보 / ${rows.length}개 상품</div></div>
<h2>무엇이 바뀌었나</h2><table><tr><th>항목</th><th>v0.3</th><th>v0.5 적용</th></tr>
<tr><td>G03 태그</td><td>10개 미만이면 보강 후보</td><td>개수 조건 삭제. 확보된 브랜드·카테고리·판매처와 동일한 태그, 제한 여부 확인값, 홍보 표현을 점검</td></tr>
<tr><td>G02 상품명</td><td>정확한 어절 반복만 코드 점검</td><td>반복 + 한정된 홍보 표현·장식 문자. 의미 관련성·공식 길이 진단은 미확인</td></tr>
<tr><td>판단 근거</td><td>규칙·필드 중심</td><td>51개 Case에 수신본의 근거 유형·출처 ID 연결. 숫자 임계값은 프로젝트 가설로 표시</td></tr>
<tr><td>CT03 태그 작업</td><td>태그 부족·상품명에서 뺀 표현 이동</td><td>문제 태그를 대조·정리하고 근거 있는 표현만 보완. 무조건 추가·이동 금지</td></tr></table>
<h2>실제 수집본 재생</h2><p>자료 종료 ${h(catalog.sales_period_end)} / 동일 ${rows.length}상품 / 같은 비교 날짜 ${today}. 태그 개수 때문에 붙던 ${result.summary.removed_count_only}개 후보를 제거. 상품명 점검 ${result.summary.old_g02} → ${result.summary.new_g02}개. 제한 태그 실조회·의미 판정·검색 순위 향상은 이번 측정에 포함하지 않음.</p>
<table><tr><th>상품</th><th>태그 수</th><th>이전</th><th>변경 후</th></tr>${tr}</table>
<h2>현재 Top3</h2><ol>${result.top3.map(x=>`<li><b>${h(x.name)}</b><br><code>${x.case} → ${x.actions.join(' · ')}</code></li>`).join('')}</ol><p>상위 광고 문제 3개의 작업 ID는 이전 화면과 동일. 이번 수정은 태그 수만으로 만드는 제안을 줄이는 데 기여.</p>
<h2>판단</h2><ol><li><b>채택:</b> 태그 개수 기준 삭제, 근거·가설 구분, 공식 원칙 기반 점검. 불필요한 수정 후보를 줄일 수 있는 방향.</li><li><b>그대로 두지 않을 부분:</b> 300자·20개·300%·최소 구매 5건은 현장 검증 전 가설. 공식 문서가 이 숫자의 최적성을 보장하지 않음.</li><li><b>해석 경계:</b> 태그가 적거나 상품명에 검색어가 없다는 사실만으로 누락 판정하지 않음. 카테고리·브랜드·속성도 검색 관련성에 반영.</li><li><b>추가 검증:</b> 부적합 태그를 못 찾은 결과는 전체 SEO 통과가 아님. 미수집 브랜드/분류/제한 태그 및 의미 판단은 별도 확보. 신규 상품 28일은 내부 게이트이며 공식 최신성 기간으로 표현하지 않음.</li><li><b>유지할 구분:</b> 90일 재구매 분석과 네이버 쿠폰 대상 고객 정의 180일은 서로 다른 지표. 목적에 맞춰 별도 이름으로 관리.</li><li><b>출처 수신 상태:</b> 새 첨부 2개는 동일한 Case 목록이며 두 번째에 변경 이력만 추가. 새 Action 카탈로그·기계 판독 JSON·원본 SEO PDF는 미첨부. Action v0.3을 계승하고 CT03 문구만 로컬 보완.</li></ol>
<h2>공식 문서 재확인</h2><ul><li><a href="https://help.sell.smartstore.naver.com/faq/content.help?faqId=4815">적합도</a>: 상품명 외 카테고리·브랜드·속성·태그도 관련성 판단 필드.</li><li><a href="https://join.shopping.naver.com/faq/list.nhn?catgCd=H00015&dtlCatgCd=H00017">상품명 등록 도움말</a>: 관련 주요 키워드, 간결한 정보, 불필요한 중복 지양.</li><li><a href="https://join.shopping.naver.com/faq/list.nhn?catgCd=H00015&dtlCatgCd=H00051">태그·상품 정보 제공 가이드</a>: 태그 사전·등록 기준 확인, 적은 태그는 자동 태그로 보완할 수 있음.</li><li><a href="https://apicenter.commerce.naver.com/docs/commerce-api/current/is-restrict-tags-product">제한 태그 여부 조회</a>: API 존재 확인. 이번 변경에서 실제 호출·수집은 추가하지 않음.</li></ul>
<p class="small">검토일 2026-10-28. 수신본의 다른 출처는 제공된 제목·요약을 보관하며 전체 원문을 재검증했다고 표시하지 않음. 원본 PDF의 2026-08 버전·쪽 인용은 원본 확보 후 대조 필요.</p>
<h2>재현</h2><pre>python3 scripts/build_catalog_v05.py\nnode --test deploy/cloudflare/tests/seo-review-v05.test.mjs deploy/cloudflare/tests/mvp-v2.test.mjs deploy/cloudflare/tests/gateway.test.mjs\nnode scripts/review_catalog_v05.mjs</pre><p class="small">입력 자료: Git 제외 로컬 var/mvp-v2. SHA256과 개별 상품 점검은 replay.json. 모델 호출 0회. 과거 v0.3 Jev·GPT 실험과 발표 수치는 변경하지 않음.</p></main></html>`;
fs.writeFileSync(path.join(O,'Case_v05_적용검토.html'),html);
console.log(JSON.stringify({n:result.n,...result.summary,top3:result.top3.map(x=>({id:x.product_id,case:x.case})),output:path.relative(R,O),model_calls:0}));
