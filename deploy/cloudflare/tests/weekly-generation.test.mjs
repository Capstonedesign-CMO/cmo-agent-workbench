import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
const source=fs.readFileSync('../../src/cmo_context/web/mvp/weekly-plan.js','utf8');
test('a completed proposal remains visible when ancillary record refresh fails',async()=>{
 const state={screen:'overview',current:null},actions=[],button={dataset:{weeklyTask:'t'}},context={context_id:'c'},done={generation_id:'g',status:'completed'},c={window:{},state,liveContext:null,$:()=>({innerHTML:'',addEventListener(){}}),loading:()=>'',legacyProduct:id=>({id}),liveApi:async path=>path==='/mvp/weekly-tasks'?{tasks:[{task_id:'t',product_id:'p'}]}:context,CMOGeneration:{run:async()=>{state.current=done;state.screen='decision-result';return done;}},refreshLiveRecords:async()=>{throw Error('connection lost');},CMOProductDetail:{load:async()=>{}},CMOProposalFlow:{refresh:async()=>{}},render:()=>actions.push('render'),toast:m=>actions.push(m),navigate:s=>{state.screen=s;actions.push(s);},document:{querySelectorAll:()=>[button]},console};
 vm.createContext(c);vm.runInContext(source,c);await c.window.CMOWeekly.load({renderView:false});c.window.CMOWeekly.bind();await button.onclick();
 assert.equal(state.current,done);assert.equal(state.screen,'decision-result');assert.deepEqual(actions,['render']);
});
