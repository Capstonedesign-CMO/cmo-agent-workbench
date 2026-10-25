import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import { calculate,validatePlan,validateSource,actionConflict } from '../marketing.mjs';import {SPEC} from '../marketing-spec.mjs';
const end='2026-10-02',shift=(n)=>new Date(Date.parse(end)+n*86400000).toISOString().slice(0,10);
function source(){return {period_end:end,evidence_refs:['E_TEST'],daily:Array.from({length:56},(_,i)=>({date:shift(i-55),values:{initial_revenue:'100000',remaining_revenue:'90000',initial_quantity:'10',remaining_quantity:'9',product_orders:'5',distinct_orders:'4',canceled_product_orders:'1',completed_product_orders:'4',refunded_product_orders:'1',product_views:'100',product_visits:'80',add_to_cart:'20',ad_spend:'10000',impressions:'1000',clicks:'50',ad_conversions:'3',ad_revenue:'60000',cogs:'30000',variable_costs:'5000',ad_profit:'15000'}})),periods:[[28,0],[28,28],[7,0],[7,7]].map(([n,o])=>({start:shift(1-n-o),end:shift(-o),status:'complete',values:{visitors:'500',buyers:'25'}}))};}
test('all 26 configured metrics compute from coherent periods including cost and unique counts',()=>{
 const cfg=structuredClone(SPEC.defaults);Object.values(cfg.metrics).forEach(m=>m.enabled=true);
 const {analysis}=calculate(source(),{comparison_days:28,short_days:7,marketing_plan:cfg});const m=analysis.metrics;
 assert.equal(Object.keys(m).length,26);assert.equal(m.aov.short.recent,'20000.000000');assert.equal(m.refund_rate.short.recent,'25.000000');assert.equal(m.purchase_cvr.short.recent,'5.000000');assert.equal(m.cpa.short.recent,'3333.333333');assert.equal(m.gross_profit.short.recent,'490000.000000');assert.equal(m.contribution_profit.short.recent,'385000.000000');assert.equal(m.poas.short.recent,'150.000000');assert.equal(m.revenue.trend,'FLAT');assert.equal(m.visitors.trend,null);assert.equal(m.visitors.vs_baseline_percent,null);assert.equal(m.ctr.recent_daily_average,null);
});
test('ratio is ratio of totals, missing data blocks calculations, windows and formulas are live',()=>{
 const cfg=structuredClone(SPEC.defaults),s=source();s.daily.at(-1).values.clicks=null;
 let m=calculate(s,{comparison_days:28,short_days:7,marketing_plan:cfg}).analysis.metrics;assert.equal(m.ctr.short.recent,null);assert.equal(m.clicks.trend,null);
 cfg.metrics.aov.numerator='ad_revenue';cfg.revenue_basis='remaining';cfg.order_basis='distinct_order';m=calculate(source(),{comparison_days:14,short_days:3,marketing_plan:cfg}).analysis.metrics;assert.equal(m.aov.short.recent,'15000.000000');assert.equal(m.revenue.short.recent,'270000.000000');assert.equal(m.revenue.variable_aliases.revenue_last_7d,undefined);
 const unique=source();unique.periods=[];unique.daily.forEach(r=>r.values.visitors='100');assert.equal(calculate(unique,{comparison_days:28,short_days:7}).analysis.metrics.visitors.short.recent,null);
});
test('formula cycles, arbitrary code, duplicate periods and daily unique counts are rejected',()=>{
 let cfg=structuredClone(SPEC.defaults);cfg.metrics.aov.numerator='aov';assert.throws(()=>validatePlan(cfg));cfg=structuredClone(SPEC.defaults);cfg.metrics.aov.numerator='eval(1)';assert.throws(()=>validatePlan(cfg));
 assert.throws(()=>validateSource({daily:[{date:end,values:{visitors:'100'}}],periods:[]}));assert.throws(()=>validateSource({daily:[],periods:[{start:end,end,status:'complete',values:{clicks:'3'}},{start:end,end,status:'complete',values:{clicks:'4'}}]}));
 assert.equal(actionConflict('ADJUST_AD_BUDGET','100',{fulfillment_capacity:'at_limit'}),'공급·재고·예산 제약과 광고 확대가 충돌');assert.equal(actionConflict('ADJUST_PRICE','0',{available_actions:['detail']}),'판매자가 허용하지 않은 변경');assert.equal(actionConflict('UPDATE_PRODUCT_DESCRIPTION',null,{available_actions:['detail']}),null);
});
test('Python and Worker default calculations agree for every exported product',()=>{
 const d=JSON.parse(fs.readFileSync('.cloud-data/analysis.json'));
 for(const [id,c] of Object.entries(d.contexts))assert.deepEqual(calculate(d.marketing_sources[id],d.domain,c).analysis,c.analysis.marketing);
});
test('reasons distinguish zero denominator, missing dates, source connections and edited formulas',()=>{
 const s=source(),ctx={source_mode:'capture',analysis:{advertising:{reason:'상품과 광고의 기간별 연결을 확인하지 못함'}}},p={comparison_days:28,short_days:7};
 s.daily.slice(-7).forEach(r=>r.values.product_orders='0');
 s.daily.forEach(r=>['product_views','ad_spend','completed_product_orders','refunded_product_orders'].forEach(k=>delete r.values[k]));s.periods=[];
 let m=calculate(s,p,ctx).analysis.metrics;
 const codes=k=>[...new Set(m[k].short.issues.map(i=>i.code))];
 assert.deepEqual(codes('aov'),['ZERO_DENOMINATOR']);assert.equal(m.aov.short.issues[0].period,'recent');
 assert.deepEqual(codes('ad_spend'),['AD_MAPPING_REQUIRED']);assert.deepEqual(codes('product_views'),['SOURCE_NOT_CONNECTED']);
 assert.deepEqual(codes('buyers'),['PERIOD_AGGREGATION_REQUIRED']);assert.deepEqual(codes('refund_rate'),['COHORT_AGGREGATION_REQUIRED']);
 s.daily.forEach(r=>r.values.ad_spend='500');m=calculate(s,p,ctx).analysis.metrics;assert.deepEqual(codes('ad_spend'),[]);
 s.daily.at(-1).values.ad_spend=null;m=calculate(s,p,ctx).analysis.metrics;assert.deepEqual(codes('ad_spend'),['MISSING_DATES']);
 const cfg=structuredClone(SPEC.defaults);cfg.metrics.aov.denominator='clicks';cfg.metrics.revenue.enabled=false;
 m=calculate(s,{...p,marketing_plan:cfg},ctx).analysis.metrics;assert.deepEqual(codes('aov'),[]);assert.deepEqual(codes('revenue'),['DISABLED']);
});
