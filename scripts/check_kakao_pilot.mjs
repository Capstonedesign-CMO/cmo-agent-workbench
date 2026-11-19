import {spawn} from 'node:child_process';import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';import {fileURLToPath} from 'node:url';
import {validateKakaoResponse} from '../deploy/cloudflare/kakao-pilot.mjs';
import {chromium,browserOptions} from './browser_runtime.mjs';
const R=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),out=path.join(R,'output/mvp-kakao-flow-20261103'),qa=path.join(R,'var/chat-pilot/kakao-visual-qa');await fs.mkdir(out,{recursive:true});await fs.mkdir(qa,{recursive:true});
const folder=await fs.mkdtemp(path.join(R,'var/chat-pilot/kakao-check-')),origin='http://127.0.0.1:8803';
const server=spawn(process.execPath,['scripts/preview_chat_mvp.mjs'],{cwd:R,env:{...process.env,CMO_CHAT_PORT:'8803',CMO_CHAT_DATA_DIR:folder},stdio:['ignore','pipe','pipe']});let browser;
const logs=[];server.stdout.on('data',b=>logs.push(b.toString()));server.stderr.on('data',b=>logs.push(b.toString()));
try{
 let ready=false;for(let i=0;i<30;i++){try{if((await fetch(origin+'/kakao-mvp')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,250));}assert.ok(ready);
 browser=await chromium.launch(browserOptions);
 const page=await browser.newPage({viewport:{width:430,height:1102},deviceScaleFactor:2}),errors=[],turns=[],times=[],requests=new Map(),otherWrites=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().endsWith('/kakao/skill'))requests.set(r,performance.now());else if(r.method()==='POST')otherWrites.push(r.url());});
 page.on('response',async r=>{if(r.url().endsWith('/kakao/skill')){times.push(performance.now()-requests.get(r.request()));try{const value=await r.json();validateKakaoResponse(value);turns.push(value);}catch(e){errors.push(e.message);}}});
 async function click(label){const b=page.locator('#quick-replies button').filter({hasText:label});if(await b.count())await b.first().click();else await page.getByRole('button',{name:label,exact:true}).last().click();await page.waitForFunction(()=>document.querySelector('#composer button').disabled===false);}
 async function say(text){await page.locator('#message').fill(text);await page.locator('#composer button').click();await page.waitForFunction(()=>document.querySelector('#composer button').disabled===false);}
 await page.goto(origin+'/kakao-mvp');await page.locator('#quick-replies button').first().waitFor();await click('오늘의 제안');await page.locator('.list-row').first().click();await page.waitForFunction(()=>!document.querySelector('#composer button').disabled);await page.locator('.list-row').last().click();await page.waitForFunction(()=>!document.querySelector('#composer button').disabled);
 await page.locator('.phone').screenshot({path:path.join(out,'카카오스킬_MVP_작업카드.png')});
 await click('보류');await say('재고를 확인한 뒤 검토할게요.');
 await page.evaluate(()=>{const m=document.querySelector('#messages'),rows=[...m.querySelectorAll('.bot')],row=rows.findLast(r=>r.querySelector('.card-main'));m.style.scrollBehavior='auto';if(row)m.scrollTop+=row.getBoundingClientRect().top-m.getBoundingClientRect().top-8;});
 await page.locator('.phone').screenshot({path:path.join(out,'카카오스킬_MVP_대화화면.png')});
 await click('7일 뒤');assert.equal((JSON.parse(await fs.readFile(path.join(folder,'kakao-session.json'),'utf8'))).draft.stage,'confirm');let stored=[];try{stored=JSON.parse(await fs.readFile(path.join(folder,'events.json'),'utf8'));}catch{}assert.equal(stored.length,0);
 await click('확인하고 저장');stored=JSON.parse(await fs.readFile(path.join(folder,'events.json'),'utf8'));assert.equal(stored.length,1);assert.equal(stored[0].type,'deferred');assert.equal(stored[0].transport,'kakao_skill_preview');
 await page.locator('.phone').screenshot({path:path.join(out,'카카오스킬_MVP_저장확인.png')});
 await click('진행 중');assert.ok((await page.locator('#messages').innerText()).includes('재고를 확인한 뒤'));
 await page.reload();await page.locator('#quick-replies button').first().waitFor();await click('진행 중');assert.ok((await page.locator('#messages').innerText()).includes('재고를 확인한 뒤'));
 assert.equal(await page.locator('input[type=date],select,textarea').count(),0);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.equal(errors.length,0);assert.equal(otherWrites.length,0);assert.ok(Math.max(...times)<5000);
 const desktop=await browser.newPage({viewport:{width:1440,height:1050}});await desktop.goto(origin+'/kakao-mvp');await desktop.locator('#quick-replies button').first().waitFor();await desktop.screenshot({path:path.join(qa,'desktop.png')});
 const report={verified_at:new Date().toISOString(),source:'saved real collection snapshot',feedback:'isolated scripted demo; not seller interview or live Kakao feedback',turns_validated:turns.length,max_local_request_ms:Math.round(Math.max(...times)),native_components:['simpleText','listCard','textCard','quickReplies','webLink'],date_forms:0,confirmed_records:stored.length,actual_kakao_channel_connected:false,store_writes:0,model_calls:0,other_post_requests:otherWrites,page_errors:errors,scenarios:['Top3 list → action selection','defer reason text → followup quick reply → final confirmation','no record before final confirmation','record survives reload','mobile layout','response JSON limits'],logs};
 await fs.writeFile(path.join(qa,'responses.json'),JSON.stringify(turns,null,2));await fs.writeFile(path.join(out,'실행검증.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{if(browser)await browser.close();server.kill();await fs.rm(folder,{recursive:true,force:true});}
