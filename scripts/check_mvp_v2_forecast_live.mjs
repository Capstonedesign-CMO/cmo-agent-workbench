// Real production data/Worker/UI check. Model comparison requests are intercepted
// in this test's browser only, so verification incurs no new paid model calls.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {chromium,browserOptions} from './browser_runtime.mjs';
import {comparisonInput,modelRequest} from '../deploy/cloudflare/mvp-v2-compare.mjs';
const base=process.env.CMO_WORKBENCH_URL;if(!base)throw Error('CMO_WORKBENCH_URL required');
const out=path.resolve('var/mvp-v2/forecast/visual-qa');fs.mkdirSync(out,{recursive:true});
const password=JSON.parse(fs.readFileSync('var/deploy/cloudflare-secrets.json')).WORKBENCH_PASSWORD;
const browser=await chromium.launch(browserOptions);
try{
 const ctx=await browser.newContext({viewport:{width:1440,height:1080}});
 const login=await ctx.request.post(base+'/auth/login',{data:{password},headers:{Origin:base}});assert.equal(login.status(),200);
 const response=await ctx.request.get(base+'/mvp-v2/overview');assert.equal(response.status(),200);
 const overview=await response.json();assert.equal(overview.calculation.forecast.method,'prophet_weekly_simple');
 const top3=overview.top3;assert.equal(top3.length,3);assert.ok(overview.calculation.forecast.ready_products>0);
 for(const p of top3){
  assert.equal(p.forecast.status,'ready');assert.equal(p.forecast.snapshot_id,overview.snapshot.id);
  assert.equal(p.forecast.retrospective.end,overview.snapshot.end);
  assert.ok(p.forecast.retrospective.training_end<p.forecast.retrospective.start);
  const input=comparisonInput(p);assert.equal(input.facts.sales_forecast.status,'observed');
  assert.deepEqual(modelRequest('jev',input).state,JSON.parse(modelRequest('gpt',input).input[1].content));
 }
 const page=await ctx.newPage(),errors=[];let paid=0;page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/mvp-v2/compare**',async route=>{
  const request=route.request(),args=request.method()==='POST'?request.postDataJSON():Object.fromEntries(new URL(request.url()).searchParams);
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({status:'unavailable',error:'브라우저 검증 중 유료 모델 호출 생략',product_id:args.product_id,provider:args.provider,snapshot_id:overview.snapshot.id})});
 });
 page.on('request',r=>{if(r.url().includes('api.openai.com')||r.url().includes('opencode.ai'))paid++;});
 await page.goto(base+'/mvp-v2');await page.locator('.product').nth(2).waitFor({timeout:25000});
 for(const p of top3){await page.locator(`[data-product="${p.product_id}"]`).click();await page.getByRole('heading',{name:'Prophet · 주간성 단순화',exact:true}).waitFor();}
 await page.locator('.forecast-panel').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'desktop.png')});
 await page.locator('.forecast-panel details summary').click();assert.equal(await page.locator('.forecast-panel tbody tr').count(),28);
 await page.locator('.forecast-panel details summary').click();await page.setViewportSize({width:390,height:844});
 await page.locator('.forecast-panel').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'mobile.png')});
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);assert.equal(overflow,false);assert.deepEqual(errors,[]);assert.equal(paid,0);
 const report={snapshot:overview.snapshot.id,end:overview.snapshot.end,products:overview.compared_products,prophet_ready:overview.calculation.forecast.ready_products,top3:top3.map(p=>({id:p.product_id,primary:p.primary.id,cases:p.cases.map(c=>c.id),expected:p.forecast.retrospective.expected_total,actual:p.forecast.retrospective.actual_total,next14:p.forecast.future.expected_total,below:p.forecast.below_dates.length,above:p.forecast.above_dates.length})),boundaries:{db_to_worker:true,worker_to_ui:true,forecast_to_both_model_inputs:true},mobileOverflow:overflow,errors,paid_model_calls:paid};
 fs.writeFileSync(path.join(out,'overview.json'),JSON.stringify(overview));fs.writeFileSync(path.join(out,'verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await browser.close();}
