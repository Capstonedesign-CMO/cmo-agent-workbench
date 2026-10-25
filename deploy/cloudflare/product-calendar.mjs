import {canDraftCopy} from './decision-readiness.mjs';
import {savedVisual} from './product-visual.mjs';
import {addTrackingContext} from './tracking.mjs';
import {customerSummary} from './customers.mjs';
import {associationDecision} from './purchase-associations.mjs';
import {buildCmoReview} from './cmo-review.mjs';
import {clone,fault,now} from './core.mjs';
import {encoded} from './storage.mjs';
import {captureProduct} from './collector-sync.mjs';
import {buildPatterns,patternIdentity,savedPattern} from './product-patterns.mjs';
import {modelConfig} from './model.mjs';
import {contextRequest} from './generated/validators.mjs';
import {marketingPlan,validateConditions} from './marketing.mjs';
const dayOK=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const today=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
export async function sellerState(db,pid){const rows=await db.rows('SELECT body FROM product_seller_state WHERE product_id=?',pid);return rows.length?JSON.parse(rows[0].body):{product_id:pid,revision:0,seller_conditions:{},pattern_answers:[],events:[],updated_at:null};}
export async function patternView(db,env,data,meta,record){
 const input=buildPatterns(record,meta),run=await savedPattern(db,await patternIdentity(input,modelConfig(env,data)));
 return {input,run:run?{id:run.id,status:run.status,created_at:run.created_at,model:run.model,hypotheses:run.hypotheses,validation:run.validation,error_code:run.error_code}:null};
}
export function calendarEntries(record,input,run,state,currentDay=today(),executions=[]){
 const peaks=new Set(input.facts.filter(f=>/^peak_day_/.test(f.fact_id)&&!f.fact_id.includes('ads')).map(f=>f.values.date));
 const historical=record.observations.order_daily.map(d=>({date:d.date,kind:'observation',tone:peaks.has(d.date)?'yellow':'neutral',quantity:d.status==='complete'?d.initial_quantity:null,remaining_quantity:d.status==='complete'?d.remaining_quantity:null,product_order_rows:d.status==='complete'?d.product_order_count:null,title:peaks.has(d.date)?'주문이 많았던 날 · 이유 확인':'주문 기록',fact_refs:input.facts.filter(f=>f.values.date===d.date).map(f=>f.fact_id)}));
 const plans=state.events.filter(e=>e.status==='planned').flatMap(e=>{
  const prep=e.lead_days==null?null:shift(e.date,-e.lead_days),blocked=state.seller_conditions.fulfillment_capacity==='at_limit';
  return [{...e,kind:'event',tone:blocked?'yellow':'green',title:e.title+' · 확인한 일정'},...(prep?[{...e,date:prep,kind:'preparation',tone:prep<currentDay||blocked?'red':'green',title:prep<currentDay?'준비 일정이 지났어요':blocked?'공급 여력을 먼저 확인하세요':'홍보·상품 안내 준비',event_date:e.date}]:[])];
 });
 const applied=executions.filter(e=>e.executed_at).map(e=>({date:new Date(e.executed_at).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),kind:'execution',tone:'neutral',title:'실행 기록 · '+e.proposal.title,execution_id:e.id,description:e.change_description}));
 return [...historical,...plans,...applied].sort((a,b)=>a.date.localeCompare(b.date));
}
export function briefQuestions(ctx,run,state,domain){
 const plan=marketingPlan(domain),c=state.seller_conditions,codes=new Set(ctx.analysis.signals.map(s=>s.code));
 const applicable=q=>q.enabled&&(!q.on_signals.length||q.on_signals.some(s=>codes.has(s)));
 const keys=new Set(['marketing_goal','fulfillment_capacity','available_actions']);
 if(ctx.analysis.advertising.status!=='unavailable'&&codes.has('AD_CLICKS_DOWN'))keys.add('ad_budget_flexibility');
 for(const [k,q] of Object.entries(plan.questions))if(q.required&&applicable(q))keys.add(k);
 const questions=[...keys].filter(k=>plan.questions[k]&&applicable(plan.questions[k])).map(k=>({key:k,...clone(plan.questions[k]),saved_value:c[k]??null}));
 const answers=state.pattern_answers.filter(a=>a.run_id===run?.id);
 const patternQuestions=run?.status==='completed'?run.hypotheses.slice(0,2).map((h,i)=>({key:'pattern_'+i,hypothesis_index:i,run_id:run.id,label:h.confirmation_question,explanation:h.explanation,pattern_refs:h.pattern_refs,saved_value:answers.find(a=>a.hypothesis_index===i)?.value||'unknown'})):[];
 return {questions,pattern_questions:patternQuestions};
}
export async function saveSellerState(db,pid,body,view,domain){
 if(!body||Object.keys(body).some(k=>!['revision','seller_conditions','pattern_answers','association_answers','event','cancel_event_id'].includes(k))||!Number.isInteger(body.revision))fault(422,'저장할 확인 정보의 규격을 확인하세요');
 const prior=await sellerState(db,pid);if(prior.revision!==body.revision)fault(409,'다른 화면에서 정보가 변경됐습니다. 다시 불러와 주세요');
 const c=body.seller_conditions??prior.seller_conditions;
 if(!contextRequest({seller_conditions:c}))fault(422,'판매자 조건 규격을 확인하세요');
 validateConditions(marketingPlan(domain),c);
 const incoming=body.pattern_answers??[];
 if(!Array.isArray(incoming)||incoming.length>2||new Set(incoming.map(a=>a?.hypothesis_index)).size!==incoming.length||incoming.some(a=>!a||Object.keys(a).sort().join()!=='hypothesis_index,run_id,value'||a.run_id!==view.run?.id||view.run.status!=='completed'||!Number.isInteger(a.hypothesis_index)||a.hypothesis_index<0||a.hypothesis_index>=Math.min(view.run.hypotheses.length,2)||!['yes','no','unknown'].includes(a.value)))fault(422,'현재 분석에서 확인할 질문을 선택하세요');
 const associationAnswers=body.association_answers||[];
 if(!Array.isArray(associationAnswers)||associationAnswers.length>3||new Set(associationAnswers.map(a=>a?.pair_key)).size!==associationAnswers.length||associationAnswers.some(a=>!a||Object.keys(a).sort().join()!=='can_introduce,independent_purchase,pair_key,snapshot_id'||a.snapshot_id!==view.associations?.snapshot_id||!view.associations.pairs.slice(0,3).some(p=>p.pair_key===a.pair_key)||![a.can_introduce,a.independent_purchase].every(v=>['yes','no','unknown'].includes(v))))fault(422,'현재 수집본의 상품 조합에 답해주세요');
 const next={...clone(prior),revision:prior.revision+1,seller_conditions:clone(c),updated_at:now()};
 next.association_answers=[...(prior.association_answers||[]).filter(a=>!associationAnswers.some(v=>v.snapshot_id===a.snapshot_id&&v.pair_key===a.pair_key)),...associationAnswers.map(a=>({...a,answered_at:now()}))].slice(-30);
 next.pattern_answers=[...next.pattern_answers.filter(a=>!incoming.some(i=>i.run_id===a.run_id&&i.hypothesis_index===a.hypothesis_index)),...incoming.map(a=>({...a,question:view.run.hypotheses[a.hypothesis_index].confirmation_question,answered_at:now()}))].slice(-100);
 if(body.event){
  const e=body.event;
  if(Object.keys(e).sort().join()!=='date,id,lead_days,title'||typeof e.id!=='string'||!/^evt_[a-zA-Z0-9-]{10,50}$/.test(e.id)||!dayOK(e.date)||typeof e.title!=='string'||!e.title.trim()||e.title.length>100||(e.lead_days!==null&&(!Number.isInteger(e.lead_days)||e.lead_days<0||e.lead_days>365)))fault(422,'확인한 행사 날짜·준비 기간을 입력하세요');
  next.events=[...next.events.filter(x=>x.id!==e.id),{...e,title:e.title.trim(),status:'planned',source:'seller_confirmed',created_at:now()}];
  if(next.events.length>50)fault(422,'일정은 상품당 최대 오십 개입니다');
 }
 if(body.cancel_event_id){if(!next.events.some(e=>e.id===body.cancel_event_id))fault(404,'취소할 일정을 찾지 못했습니다');next.events=next.events.map(e=>e.id===body.cancel_event_id?{...e,status:'cancelled',cancelled_at:now()}:e);}
 const result=await db.db.batch([db.stmt('INSERT OR IGNORE INTO product_seller_state(product_id,revision,body) VALUES (?,?,?)',pid,prior.revision,encoded(prior)),db.stmt('UPDATE product_seller_state SET revision=?,body=? WHERE product_id=? AND revision=?',next.revision,encoded(next),pid,prior.revision)]);
 // D1 counts related trigger writes too; a failed conditional update writes zero rows.
 if(!(result[1].meta.changes>0))fault(409,'다른 화면에서 먼저 변경했습니다. 다시 불러와 주세요');
 return next;
}
export async function productBrief(db,env,data,meta,pid,body=null){
 if(!meta)fault(409,'실제 상품 자료를 먼저 연결하세요');
 const record=await captureProduct(db,meta,pid),view=await patternView(db,env,data,meta,record);
 view.associations=(await customerSummary(db,meta,pid)).associations||null;
 const state=body?await saveSellerState(db,pid,body,view,data.domain):await sellerState(db,pid);
 const executions=(await db.rows('SELECT body FROM executions WHERE product_id=? ORDER BY rowid DESC LIMIT 30',pid)).map(r=>JSON.parse(r.body));
 const associations=associationDecision(view.associations,state);
 const visual=await savedVisual(db,record.context,env,data);
 const tracked=await addTrackingContext(db,{contexts:{[pid]:record.context}},pid);
 return {...view,decision_readiness:{copy_draft_available:canDraftCopy({...record.context,seller_conditions:state.seller_conditions})},associations,cmo_review:buildCmoReview(tracked.contexts[pid],{input:view.input,run:view.run,visual,associations,seller_conditions:state.seller_conditions,meta}),seller_state:state,...briefQuestions(record.context,view.run,state,data.domain),calendar:{entries:calendarEntries(record,view.input,view.run,state,today(),executions),initial_month:state.events.find(e=>e.status==='planned'&&e.date>=today())?.date.slice(0,7)||view.input.facts.find(f=>f.fact_id==='peak_week')?.values.start.slice(0,7)||meta.end.slice(0,7)},analysis_status:view.run?.status||'queued'};
}
export async function addPatternContext(db,env,data,meta,record,contextData){
 const {input,run}=await patternView(db,env,data,meta,record),s=await sellerState(db,input.product_id),out=clone(contextData),c=out.contexts[input.product_id];
 c.analysis.product_patterns={snapshot_id:input.snapshot_id,period:input.period,facts:input.facts,reason_candidates:run?.status==='completed'?run.hypotheses.map((h,i)=>({...h,seller_confirmation:s.pattern_answers.find(a=>a.run_id===run.id&&a.hypothesis_index===i)?.value||'unknown',source:'llm_unverified'})):[],confirmed_events:s.events.filter(e=>e.status==='planned'),limitations:input.limitations,analysis_status:run?.status||'queued'};
 c.evidence.push({evidence_id:'E_PRODUCT_PATTERNS',source:'collector_snapshot:'+input.snapshot_id,fields:['/analysis/product_patterns'],period:record.context.periods.recent,collected_at:meta.collected_at,note:'관측 패턴은 코드 계산. LLM 이유 후보는 미확인 가설이며 판매자 답변·일정도 별도 표시. 인과 원인으로 확정하지 않음.'});
 return out;
}
