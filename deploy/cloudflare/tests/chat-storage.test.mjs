import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {DatabaseSync} from 'node:sqlite';
import {handleChatEvents} from '../chat-pilot.mjs';
test('actual SQLite schema persists a confirmed event once and rejects changed retries',async()=>{
 const sql=new DatabaseSync(':memory:');sql.exec(readFileSync(new URL('../chat-pilot.sql',import.meta.url),'utf8'));
 const db={prepare(q){const s=sql.prepare(q);return {bind(...args){return {all:async()=>({results:s.all(...args)}),first:async()=>s.get(...args)||null,run:async()=>s.run(...args)};}};}};
 const overview={store:{id:'test-store'},snapshot:{id:'S1',end:'2026-10-28'},periods:{},top3:[{product_id:'P1',name:'상품',comparison_candidates:[{id:'AD02',name:'광고 점검',steps:[],conditions:[],follow_up:{},evidence_refs:['E1']}],metrics:{},ad_period:{}}]};
 const input={request_id:'sqlite_request_001',snapshot_id:'S1',type:'note',product_id:'P1',action_id:'AD02',note:'재고 상황 확인'};
 const post=body=>handleChatEvents(new Request('https://private/mvp-v2/chat/events',{method:'POST',body:JSON.stringify(body)}),db,overview);
 assert.equal((await post(input)).status,200);assert.equal((await post(input)).status,200);assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM cmo_chat_events').get().n,1);
 assert.equal((await post({...input,note:'다른 내용'})).status,409);
 const r=await handleChatEvents(new Request('https://private/mvp-v2/chat/events'),db,overview);assert.equal(r.status,200);assert.equal(r.body.events[0].note,input.note);assert.equal(r.body.metrics.applied,0);assert.equal(r.body.storage,'server');
 const other=await handleChatEvents(new Request('https://private/mvp-v2/chat/events'),db,{...overview,store:{id:'another-store'}});assert.equal(other.body.events.length,0);sql.close();
});
