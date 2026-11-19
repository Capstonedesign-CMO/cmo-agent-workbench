import {chromium,browserOptions} from './browser_runtime.mjs';
import {spawn} from 'node:child_process';import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';import {fileURLToPath} from 'node:url';
const R=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),qa=path.join(R,'var/chat-pilot/visual-qa');await fs.mkdir(qa,{recursive:true});
const folder=await fs.mkdtemp(path.join(R,'var/chat-pilot/check-')),origin='http://127.0.0.1:8802';
const server=spawn(process.execPath,['scripts/preview_chat_mvp.mjs'],{cwd:R,env:{...process.env,CMO_CHAT_PORT:'8802',CMO_CHAT_DATA_DIR:folder},stdio:['ignore','pipe','pipe']});
const logs=[];server.stdout.on('data',b=>logs.push(b.toString()));server.stderr.on('data',b=>logs.push(b.toString()));let browser;
try{
 let ready=false;for(let i=0;i<30;i++){try{const r=await fetch(origin+'/chat-mvp');if(r.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,300));}assert.ok(ready,'local server must be ready');
 browser=await chromium.launch(browserOptions);
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],paid=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST'&&!r.url().endsWith('/mvp-v2/chat/events'))paid.push(r.url());});
 await page.goto(origin+'/chat-mvp');await page.locator('[data-do="applied"]').first().waitFor();
 assert.equal(await page.locator('[data-do="applied"]').count(),3);
 await page.screenshot({path:path.join(qa,'desktop.png')});
 const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,deviceScaleFactor:2});await mobile.goto(origin+'/chat-mvp');await mobile.locator('[data-do="applied"]').first().waitFor();assert.ok(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await mobile.screenshot({path:path.join(qa,'mobile.png')});await mobile.close();
 await page.locator('[data-do="evidence"]').first().click();await page.locator('dialog[open]').waitFor();assert.ok((await page.locator('dialog').innerText()).includes('적용 조건')||(await page.locator('dialog').innerText()).includes('먼저 확인할 조건'));await page.locator('[data-close]').click();
 await page.locator('[data-do="deferred"]').first().click();await page.locator('[name=note]').fill('[브라우저 검증용] 이번 주는 재고가 부족해요.');await page.locator('#event-form [type=submit]').click();await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('[브라우저 검증용]'));
 await page.reload();await page.locator('[data-do="applied"]').first().waitFor();await page.locator('.tabs [data-tab=history]').click();assert.ok((await page.locator('#messages').innerText()).includes('재고가 부족해요'));
 await page.locator('.tabs [data-tab=today]').click();await page.locator('[data-do="applied"]').first().click();await page.locator('[name=note]').fill('[브라우저 검증용] 관리자센터에서 확인한 작업 적용');await page.locator('[name=confirmed]').check();await page.locator('#event-form [type=submit]').click();await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('관리자센터에서 확인한 작업 적용')&&document.querySelector('#messages').textContent.includes('확인 예정'));
 await page.locator('.tabs [data-tab=results]').click();assert.equal(await page.locator('[data-do=reviewed]').count(),0);assert.ok((await page.locator('#messages').innerText()).includes('자료'));
 await page.locator('#message').fill('[브라우저 검증용] <img src=x onerror=alert(1)> 문의');await page.locator('#composer [type=submit]').click();await page.waitForFunction(()=>document.querySelector('#message').value==='');assert.ok((await page.locator('#messages').innerText()).includes('<img src=x onerror=alert(1)>'));assert.equal(await page.locator('.seller-row img').count(),0);
 await page.locator('#content').click();await page.locator('[name=channel]').selectOption('instagram');await page.locator('[name=note]').fill('[브라우저 검증용] 상품 소개와 확인한 소재 안내');await page.locator('#content-form [type=submit]').click();await page.waitForFunction(()=>document.querySelector('#messages').textContent.includes('홍보 기획안을 기록했어요'));
 const download=page.waitForEvent('download');await page.locator('#export').click();const exported=await download;await exported.saveAs(path.join(qa,'test-export.json'));
 const stored=JSON.parse(await fs.readFile(path.join(folder,'events.json'),'utf8'));assert.equal(stored.length,4);assert.equal(stored.filter(e=>e.type==='applied').length,1);assert.equal(stored.filter(e=>e.type==='content_brief').length,1);assert.equal(paid.length,0);assert.equal(errors.length,0);
 await page.screenshot({path:path.join(qa,'feedback-saved.png')});
 const evidence={verified_at:new Date().toISOString(),source:'saved real collection snapshot',storage:'isolated local event file',scenarios:['desktop/mobile render','catalog evidence','confirmed deferral persists after reload','application and followup date recorded','same snapshot does not fabricate outcome','free text is escaped and does not imply application','content brief separate from draft','record export'],saved_test_events:stored.length,page_errors:errors,paid_requests:paid,store_writes:0,logs};
 await fs.writeFile(path.join(qa,'verification.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));
}finally{if(browser)await browser.close();server.kill();await fs.rm(folder,{recursive:true,force:true});}
