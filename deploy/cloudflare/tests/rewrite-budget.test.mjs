import test from 'node:test';
import assert from 'node:assert/strict';
import {rewriteMessages} from '../rewrite-budget.mjs';
import {promptBudget,checkOutput,makeContext} from '../core.mjs';
import {sourceFacts} from '../quality-review.mjs';
import fs from 'node:fs';
import {webcrypto} from 'node:crypto';
globalThis.crypto ||= webcrypto;
test('rewrite exceeding byte budget drops previous response, preserves source and errors',()=>{
 const base=[{role:'system',content:'지침'},{role:'user',content:'한'.repeat(38000)}],ctx={};
 const validation={status:'failed',issues:[{code:'CONDITION_CONFLICT',path:'/result/proposals/0',message:'판매 가능 미확인'}]};
 const msgs=rewriteMessages(base,'이전'.repeat(4000),validation,ctx);
 assert.ok(promptBudget(msgs,ctx).within_limit);assert.equal(msgs[1].content,base[1].content);assert.ok(!msgs.some(m=>m.role==='assistant'));assert.match(msgs.at(-1).content,/CONDITION_CONFLICT/);
 assert.equal(base.length,2);
});
test('small rewrites retain latest response only and numbered list markers are not facts',()=>{
 const base=[{role:'system',content:'기준'},{role:'user',content:'자료'}],validation={status:'failed',issues:[]};
 const msgs=rewriteMessages(base,'최신 실패 응답',validation,{});assert.equal(msgs.length,4);assert.equal(msgs[2].content,'최신 실패 응답');
 assert.deepEqual(sourceFacts({mode:'change',current_text:'5. 베스트 리뷰 이벤트에도 참여 가능합니다.',replacement_text:'문구'}),[{fact_id:'f1',text:'베스트 리뷰 이벤트에도 참여 가능합니다.'}]);
});
test('hold cannot reask answered capacity category; missing numerical quantity remains askable',async()=>{
 const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json'));
 const ctx=await makeContext(data,'1001',{seller_conditions:{goal:'매출 확대',fulfillment_capacity:'enough'}});
 const hold={result:{type:'hold',reason_code:'INSUFFICIENT_DATA',message:'추가 정보가 필요합니다.',context_refs:['/seller_conditions/fulfillment_capacity'],required_information:['추가 단체 주문 생산 및 공급 여력']}};
 assert.ok(checkOutput(JSON.stringify(hold),ctx,data.output_policy).validation.issues.some(i=>i.code==='WEAK_JUSTIFICATION'));
 hold.result.required_information=['주당 추가 생산 가능한 수량을 알려주세요.'];assert.equal(checkOutput(JSON.stringify(hold),ctx,data.output_policy).validation.status,'passed');
});

test('large duplicate errors never overflow an otherwise valid base or lose source JSON',()=>{
 const facts=JSON.stringify({product:{detail_text:'검증된 원문'},padding:'x'.repeat(119000)}),base=[{role:'system',content:'JSON 규격을 지키세요.'},{role:'user',content:'다음 JSON 자료로 대응 후보를 작성하세요.\n'+facts}];
 const validation={status:'failed',issues:Array.from({length:30},(_,i)=>({code:i%2?'UNBOUND_NUMBER':'UNKNOWN_REFERENCE',path:'/result/proposals/0',message:'같은 오류 설명을 반복합니다.'.repeat(50)}))};
 const next=rewriteMessages(base,'x'.repeat(20000),validation,{});assert.equal(promptBudget(next,{}).within_limit,true);assert.ok(next.some(m=>m.content.includes(facts)));assert.ok(next.at(-1).content.includes('UNKNOWN_REFERENCE'));
});
