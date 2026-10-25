import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const scope={window:{},Error,TypeError,JSON};
vm.runInNewContext(fs.readFileSync(new URL('../../../src/cmo_context/web/api-response.js',import.meta.url),'utf8'),scope);
const {read,schemaRead}=scope.window.CMOApiResponse;
test('valid schema passes; empty and truncated 200 responses have actionable errors',async()=>{
 assert.deepEqual(await read(Response.json({tables:[]})),{tables:[]});
 for(const [body,code] of [['','API_EMPTY_RESPONSE'],['{"tables":[','API_INVALID_JSON']])await assert.rejects(read(new Response(body)),e=>e.code===code&&!e.message.includes('Unexpected'));
});
test('HTTP error is not masked by non-JSON parser failure',async()=>{
 await assert.rejects(read(new Response('<html>unavailable</html>',{status:503})),e=>e.status===503&&e.code==='API_HTTP_ERROR');
 await assert.rejects(read(Response.json({detail:'접속 필요'},{status:401})),e=>e.status===401&&e.message==='접속 필요');
});
test('read-only schema retries transient body failure once, never loops or retries auth',async()=>{
 let calls=0;const got=await schemaRead(async()=>read(++calls===1?new Response(''):Response.json({tables:[]})));assert.equal(calls,2);assert.deepEqual(got,{tables:[]});
 calls=0;await assert.rejects(schemaRead(async()=>{calls++;return read(new Response('{'));}));assert.equal(calls,2);
 calls=0;await assert.rejects(schemaRead(async()=>{calls++;return read(Response.json({detail:'login'},{status:401}));}));assert.equal(calls,1);
});
