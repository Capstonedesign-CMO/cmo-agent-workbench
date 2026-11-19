import fs from 'node:fs';import path from 'node:path';
import {chromium,browserOptions} from './browser_runtime.mjs';
const O=path.resolve('var/mvp-v2/visual-qa');fs.mkdirSync(O,{recursive:true});
const browser=await chromium.launch(browserOptions);
try{const p=await browser.newPage({viewport:{width:1440,height:1100}});const errors=[];p.on('pageerror',e=>errors.push(e.message));let requests=[];p.on('request',r=>{if(r.url().startsWith('http://127.0.0.1'))requests.push({method:r.method(),url:r.url()});});await p.goto((process.env.CMO_MVP_V2_BASE||'http://127.0.0.1:8800')+'/mvp-v2');await p.locator('.product').nth(2).waitFor();await p.screenshot({path:path.join(O,'desktop.png'),fullPage:true});
const second=p.locator('.product').nth(1);await second.click();const selected=await second.getAttribute('data-product');if(await p.locator('.product[aria-pressed=true]').getAttribute('data-product')!==selected)throw Error('selection');if(await p.locator('[data-method=code] .action').count()!==4)throw Error('actions');await p.locator('.action details summary').first().click();await p.screenshot({path:path.join(O,'roommirror-actions.png'),fullPage:true});
await p.setViewportSize({width:390,height:844});await p.screenshot({path:path.join(O,'mobile.png'),fullPage:true});const mobileOverflow=await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
if(mobileOverflow||errors.length||requests.some(r=>r.method!=='GET'))throw Error(JSON.stringify({mobileOverflow,errors,requests}));
fs.writeFileSync(path.join(O,'verification.json'),JSON.stringify({products:3,actions:4,selected,errors,mobileOverflow,requests,model_calls:0},null,2));console.log(JSON.stringify({products:3,actions:4,selected,errors,mobileOverflow,readOnly:!requests.some(r=>r.method!=='GET')}));
}finally{await browser.close();}
