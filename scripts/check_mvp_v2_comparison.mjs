// Opt-in authenticated live verification: at most six new model requests for current Top3.
// Repeated verification reads persisted results; no raw secrets are logged.
import fs from 'node:fs';import path from 'node:path';
import {chromium,browserOptions} from './browser_runtime.mjs';
const base=process.env.CMO_WORKBENCH_URL;if(!base)throw Error('CMO_WORKBENCH_URL is required');
const out=path.resolve('var/mvp-v2/visual-qa');fs.mkdirSync(out,{recursive:true});
const password=JSON.parse(fs.readFileSync('var/deploy/cloudflare-secrets.json','utf8')).WORKBENCH_PASSWORD;
const browser=await chromium.launch(browserOptions);
try{
 const ctx=await browser.newContext({viewport:{width:1440,height:1100}});
 const auth=await ctx.request.post(base+'/auth/login',{data:{password},headers:{Origin:base}});if(auth.status()!==200)throw Error('LOGIN');
 const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/mvp-v2');await page.locator('.product').nth(2).waitFor({timeout:25000});
 const overview=await (await ctx.request.get(base+'/mvp-v2/overview')).json(),report=[];
 for(const p of overview.top3){
  await page.locator('[data-product="'+p.product_id+'"]').click();
  await page.waitForFunction(()=>['jev','gpt'].every(provider=>document.querySelector('#compare-'+provider+' .actions')||(!document.querySelector('#compare-'+provider+' .waiting')&&document.querySelector('#compare-'+provider+' .compare-message'))),null,{timeout:45000});
  const methods={};for(const provider of ['jev','gpt']){const response=await ctx.request.get(base+'/mvp-v2/compare?'+new URLSearchParams({product_id:p.product_id,provider}));methods[provider]=await response.json();if(methods[provider].status==='completed'&&(methods[provider].scale!=='continuous_0_3'||Object.values(methods[provider].scores).some(s=>typeof s!=='number'||!Number.isFinite(s)||s<0||s>3)))throw Error('CONTINUOUS_SCORE_CONTRACT');}
  report.push({product_id:p.product_id,code:p.actions.map(a=>a.id),candidate_count:p.comparison_candidates.length,methods});
  console.log(JSON.stringify({product_id:p.product_id,code:p.actions.map(a=>a.id),methods:Object.fromEntries(Object.entries(methods).map(([name,r])=>[name,{status:r.status,ids:r.action_ids,seconds:r.seconds,error_code:r.error_code}]))}));
 }
 fs.writeFileSync(path.join(out,'comparison-live.json'),JSON.stringify({results:report,errors},null,2));
 if(report.some(p=>Object.values(p.methods).some(r=>r.status!=='completed')))throw Error('MODEL_COMPARISON_NOT_COMPLETED');
 await page.locator('.product').nth(1).click();await page.locator('#compare-gpt .action').nth(3).waitFor();
 await page.screenshot({path:path.join(out,'compare-deployed-desktop.png'),fullPage:true});
 const before=report[1];await page.reload();await page.locator('.product').nth(1).click();await page.locator('#compare-gpt .action').nth(3).waitFor({timeout:25000});
 const saved=await (await ctx.request.get(base+'/mvp-v2/compare?'+new URLSearchParams({product_id:before.product_id,provider:'gpt'}))).json();
 if(saved.created_at!==before.methods.gpt.created_at||JSON.stringify(saved.action_ids)!==JSON.stringify(before.methods.gpt.action_ids))throw Error('CACHE_REUSE');
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(out,'compare-deployed-mobile.png'),fullPage:true});
 await page.locator('#compare-jev .arm-heading').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'compare-grade-mobile-viewport.png')});
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);if(overflow||errors.length)throw Error(JSON.stringify({overflow,errors}));
 console.log(JSON.stringify({products:3,methods:3,cached_reload:true,mobileOverflow:overflow,errors}));
}finally{await browser.close();}
