import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=name=>fs.readFileSync('../../src/cmo_context/web/mvp/'+name+'.js','utf8');
function environment(d){
 const calls=[];class FormData {constructor(form){this.values=form.values;}get(k){return this.values[k]?.[0]??null;}getAll(k){return this.values[k]||[];}has(k){return k in this.values;}}
 const ctx=vm.createContext({window:{},FormData,crypto:{randomUUID:()=> 'test'},liveApi:async(path,body)=>{calls.push({path,body});return d;}});
 vm.runInContext(source('product-detail'),ctx);ctx.CMOProductDetail=ctx.window.CMOProductDetail;
 vm.runInContext(source('proposal-flow'),ctx);return {ctx,calls,detail:ctx.CMOProductDetail,flow:ctx.window.CMOProposalFlow};
}
const brief=()=>({seller_state:{revision:8,seller_conditions:{goal:'구매 전환 늘리기',marketing_goal:'revenue',advertising_budget_won:'0',additional_weekly_capacity:0,lead_time_days:3,fulfillment_capacity:'at_limit',available_actions:['detail'],notes:'기존 메모'}},
 questions:[{key:'marketing_goal',type:'select',options:[{value:'revenue',label:'구매 전환 늘리기'}]},{key:'fulfillment_capacity',type:'select',options:[]},{key:'available_actions',type:'multiselect',options:[]}],pattern_questions:[{key:'pattern_0',run_id:'run_saved',hypothesis_index:0}],
 calendar:{initial_month:'2026-10',entries:[]},input:{facts:[]},associations:{snapshot_id:'snap1',pairs:[{pair_key:'a:b',companion_product:{name:'평화 십자가'},seller_confirmation:{can_introduce:'unknown',independent_purchase:'yes'},decision_support:{status:'confirm_first'}},{pair_key:'a:c',companion_product:{name:'열쇠고리'},seller_confirmation:{can_introduce:'yes',independent_purchase:'yes'},decision_support:{status:'intro_pilot_ready'}}]}});
function form(values){return {values:Object.fromEntries(Object.entries(values).map(([k,v])=>[k,Array.isArray(v)?v:[v]])),dataset:{},querySelector(selector){const name=selector.match(/name="([^"]+)"/)?.[1];return name&&name in this.values?{}:null;}};}
test('inline pair answer preserves saved zeros, lead time, notes, and every unrendered answer',async()=>{
 const d=brief(),{detail,calls}=environment(d);await detail.load('1');const body=detail.read('1',form({relation_introduce_0:'yes'}));
 assert.deepEqual(JSON.parse(JSON.stringify(body.seller_conditions)),d.seller_state.seller_conditions);
 assert.equal(body.revision,8);assert.equal(body.pattern_answers.length,0);assert.equal(body.association_answers.length,1);
 assert.equal(body.association_answers[0].independent_purchase,'yes');assert.equal(body.association_answers[0].can_introduce,'yes');
 await detail.submitAnswers('1',form({relation_introduce_0:'yes'}));assert.equal(calls[1].path,'/mvp/products/1/brief');assert.equal(calls[1].body.revision,8);
});
test('ask only unknown blocking conditions for a specific pair; never repeat calculated metrics or saved goal',()=>{
 const d=brief(),{flow}=environment(d),g={status:'completed',result:{type:'hold',required_information:['목표와 예산을 확인하세요','평화 십자가를 함께 소개할 수 있는지, 독립 구매 여부를 확인하세요','동시 구매 주문 건수를 다시 집계하세요']}};
 const q=flow.questions(g,d);assert.deepEqual(JSON.parse(JSON.stringify(q.fields.map(f=>f.name))),['relation_introduce_0']);assert.equal(q.notes.length,0);
 d.associations.pairs[0].seller_confirmation.can_introduce='yes';assert.equal(flow.questions(g,d).fields.length,0);
});
test('unstructured answer appends to notes; excessive combined notes fail instead of truncating history',async()=>{
 const d=brief(),{detail}=environment(d);await detail.load('1');assert.match(detail.read('1',form({followup_note:'링크를 넣을 수 있어요'})).seller_conditions.notes,/기존 메모\n판매자 추가 답변/);
 d.seller_state.seller_conditions.notes='a'.repeat(1950);assert.throws(()=>detail.read('1',form({followup_note:'b'.repeat(100)})),/너무 길어요/);
});
test('model formatting failures never become seller questions about already available source text',()=>{
 const {flow}=environment(brief());const g={status:'validation_failed',validation:{issues:[{code:'MISSING_CONDITION',path:'/result/proposals/0/execution_plan/target',message:'확보한 원문의 식별 문구와 추가할 위치를 명시하세요'}]}};
 assert.equal(flow.questions(g,brief()).fields.length,0);assert.equal(flow.questions(g,brief()).notes.length,0);assert.equal(flow.followup(g),'');
});
test('unknown goal asks one goal first instead of all model-requested operating conditions',()=>{
 const d=brief();d.seller_state.seller_conditions={};const {flow}=environment(d);
 const q=flow.questions({status:'completed',result:{type:'hold',required_information:['목표','추가 제작 여력','수정 가능 여부','평화 십자가 함께 판매 가능 여부']}},d);
 assert.equal(q.fields.length,1);assert.equal(q.fields[0].q.key,'marketing_goal');assert.equal(q.notes.length,0);
});
test('editing only an event or supply answer preserves unedited custom goal and unknown fields',async()=>{
 const d=brief();d.seller_state.seller_conditions.goal='단골에게 제품 소개';d.seller_state.seller_conditions.marketing_goal=null;
 const {detail}=environment(d);await detail.load('1');const f=form({marketing_goal:'',fulfillment_capacity:'yes',exact_budget:'',exact_lead:''});f.dataset.changedNames='["fulfillment_capacity"]';
 const c=detail.read('1',f).seller_conditions;assert.equal(c.goal,'단골에게 제품 소개');assert.equal(c.lead_time_days,3);assert.equal(c.advertising_budget_won,'0');assert.equal(c.fulfillment_capacity,'enough');
});
test('validated replacement copy is escaped; checks and missing copy never offer a replacement',()=>{
 const {flow}=environment(brief());const p={proposal_id:'p1',execution_plan:{mode:'change',replacement_text:'<img onerror=x> 문구'}};assert.match(flow.copy(p),/수정 문구 복사/);p.execution_plan.mode='check';assert.equal(flow.copy(p),'');
});
test('application progress uses the authoritative lab date and separates planned from applied',async()=>{
 const d=brief(),{ctx,flow}=environment(d),g={generation_id:'g1'},p={proposal_id:'p1',execution_plan:{mode:'change'}},e={id:'e1',generation_id:'g1',proposal:p,state:'planned'};
 assert.match(flow.progress(g,p,{executions:[e]}),/적용 완료 기록/);assert.doesNotMatch(flow.progress(g,p,{executions:[e]}),/기록 완료/);
 ctx.liveApi=async()=>({items:[{execution:e,verification:{result:'confirmed'},observation:{next_check:'2026-10-19',status:'collecting'}}]});await flow.refresh();e.state='executed';e.executed_at='2026-10-10T15:30:00Z';e.change_description='<script>실제 변경';
 const text=flow.progress(g,p,{executions:[e]});assert.match(text,/2026-10-11/);assert.match(text,/2026-10-19/);assert.match(text,/&lt;script&gt;/);assert.doesNotMatch(text,/<script>/);
});
test('failed inline generation retains the proposal and old Context instead of sending seller back to full form',async()=>{
 const code=source('live'),body=code.slice(code.indexOf('async function processGeneration('),code.indexOf('function decisionResult('));
 const elements={'#app':{},'#proposal-followup-error':{}},state={selected:{id:'1'},current:{generation_id:'old'}},oldContext={context_id:'oldctx'},screens=[];
 const ctx=vm.createContext({state,liveContext:oldContext,$:k=>elements[k],loading:()=>'',liveApi:async()=>{throw Error('offline');},navigate:s=>screens.push(s),toast:()=>{}});
 vm.runInContext(body,ctx);await ctx.processGeneration('decision',{seller_conditions:{},returnScreen:'decision-result'});
 assert.deepEqual(screens,['decision-result']);assert.equal(state.current.generation_id,'old');assert.equal(ctx.liveContext.context_id,'oldctx');assert.equal(elements['#proposal-followup-error'].textContent,'offline');
});

test('questionless old hold has a recovery action, never an empty seller questionnaire',async()=>{
 const d=brief();d.decision_readiness={copy_draft_available:true};d.seller_state.seller_conditions.goal=null;d.seller_state.seller_conditions.marketing_goal=null;
 const {detail,flow}=environment(d);await detail.load('1');
 const text=flow.followup({product_id:'1',status:'completed',result:{type:'hold',required_information:['운영 목표를 알려주세요']}});
 assert.match(text,/현재 자료로 실행안 다시 만들기/);assert.doesNotMatch(text,/추가로 입력할 질문은 없어요|proposal-followup-form/);
});
test('a real missing goal can still be answered even if domain configuration hides the goal control',async()=>{
 const d=brief();d.questions=[];d.seller_state.seller_conditions.goal=null;
 const {flow,detail}=environment(d);await detail.load('1');
 const g={product_id:'1',status:'completed',result:{type:'hold',required_information:['목표를 알려주세요']}};
 assert.match(flow.followup(g),/name="followup_goal"/);
 assert.equal(detail.read('1',form({followup_goal:'현재 고객의 선택을 쉽게 만들기'})).seller_conditions.goal,'현재 고객의 선택을 쉽게 만들기');
});
test('next check uses actual linked metric values and states the execution-relative date',()=>{
 const {flow}=environment(brief());const text=flow.nextCheck({execution_plan:{follow_up_metric_refs:['/analysis/orders/initial_quantity']}},{analysis:{orders:{initial_quantity:{label:'최초 주문 수량',recent:'10',unit:'개'}}}});
 assert.match(text,/최초 주문 수량/);assert.match(text,/10 개/);assert.match(text,/8일 뒤/);assert.match(text,/전후 7일/);
});
test('seller evidence cards use verified Context metrics and distinguish observed ad purchases',()=>{
 const {flow}=environment(brief()),context={product:{product_id:'p'},analysis:{advertising:{status:'partial',items:[{product_id:'p',verification:'verified'}],metrics:{cost:{recent:'13335',unit:'원'},clicks:{recent:'31',unit:'회'},purchase_conversions:{recent:'0',unit:'건'}}}}};
 const text=flow.facts({action_code:'REVIEW_AD_SETTINGS'},context);
 assert.match(text,/13,335/);assert.match(text,/31/);assert.match(text,/광고로 집계된 구매/);assert.match(text,/연결은 확인됐어요/);assert.match(text,/수집된 기간/);
 assert.equal(flow.facts({action_code:'UPDATE_PRODUCT_DESCRIPTION'},context),'');
 context.analysis.advertising.items[0].verification='unverified';assert.doesNotMatch(flow.facts({action_code:'REVIEW_AD_SETTINGS'},context),/연결은 확인됐어요/);
});
