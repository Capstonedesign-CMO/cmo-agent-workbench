import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
test('metric table distinguishes unavailable values and zero denominators and escapes reasons',()=>{
 const source=fs.readFileSync('../../src/cmo_context/web/workbench.js','utf8');
 const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
 const ctx=vm.createContext({esc,valueText:v=>v==null?'미확인':String(v),tag:s=>esc(s),statusTag:s=>s});
 vm.runInContext(source.slice(source.indexOf('const metricIssueLabels'),source.indexOf('function renderContext()')),ctx);
 const m={label:'객단가',unit:'원/건',previous:'20',recent:null,difference:null,change_percent:null,status:'partial',issues:[{period:'recent',code:'ZERO_DENOMINATOR',source:'orders',message:'주문 0건 <script>'}]};
 let html=ctx.metricsTable({aov:m});assert.match(html,/계산 불가 · 분모 0/);assert.match(html,/최근: 주문 0건 &lt;script&gt;/);assert.doesNotMatch(html,/<script>|일부 누락/);
 m.recent='0';m.issues=[];m.status='complete';html=ctx.metricsTable({orders:m});assert.match(html,/>0<\/td>/);
 m.issues=[{period:'previous',code:'AD_MAPPING_REQUIRED',source:'clicks',message:'상품·광고 연결 확인 필요'},{period:'recent',code:'AD_MAPPING_REQUIRED',source:'clicks',message:'상품·광고 연결 확인 필요'}];
 html=ctx.metricsTable({clicks:m});assert.match(html,/광고 매핑 필요/);assert.match(html,/이전·최근: 상품·광고 연결 확인 필요/);
});
