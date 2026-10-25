import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {calculate, marketingWeight} from '../marketing.mjs';
import {applyPolicy} from '../domain-settings.mjs';
const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json'));
const source=data.marketing_sources['1001'],context=data.contexts['1001'];
test('catalog signals match full analysis under editable periods, formulas and thresholds',()=>{
 const variants=[data.domain];
 const periods=structuredClone(data.domain);periods.short_days=3;periods.comparison_days=14;variants.push(periods);
 const formula=structuredClone(data.domain);formula.marketing_plan.metrics.revenue.numerator='units_sold';formula.marketing_plan.metrics.revenue.multiplier=100;formula.marketing_plan.metrics.revenue.minimum_baseline=0;formula.marketing_plan.metrics.revenue.decline_percent=-1;variants.push(formula);
 const disabled=structuredClone(data.domain);disabled.marketing_plan.metrics.revenue.enabled=false;disabled.marketing_plan.quantity_basis='remaining';disabled.marketing_plan.rounding_digits=2;variants.push(disabled);
 for(const policy of variants)for(const src of [source,{...source,daily:source.daily.slice(1)}]){
  const full=calculate(src,policy,context),light=calculate(src,policy,context,{signalsOnly:true});
  assert.deepEqual(light.signals,full.signals);assert.equal(light.analysis,undefined);
  assert.deepEqual(applyPolicy(context,policy,'next',src,{catalogOnly:true}).analysis.signals,applyPolicy(context,policy,'next',src).analysis.signals);
 }
});
test('catalog classification preserves source and uses current weights',()=>{
 const before=JSON.stringify(context),policy=structuredClone(data.domain);
 policy.marketing_plan.metrics.revenue.weight=99;
 const light=applyPolicy(context,policy,'next',source,{catalogOnly:true});
 assert.equal(JSON.stringify(context),before);assert.notEqual(light.analysis,context.analysis);
 assert.equal(marketingWeight('MARKETING_REVENUE_DOWN',policy),99);
});
