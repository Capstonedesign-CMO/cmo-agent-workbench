import {clone,fault,hash,messages,promptBudget,checkOutput,now,compareDecimal} from './core.mjs';
import {candidateHarness,applyHarness} from './harness-settings.mjs';
import {candidatePolicy,settings,applyPolicy} from './domain-settings.mjs';
import {questionMissing,questionConstraints,validateSource} from './marketing.mjs';
import {qualityReview} from './quality-review.mjs';
import {encoded} from './storage.mjs';

// Generation uses the production pipeline but its writes stay in this isolated store.
export class ExperimentStore {
 constructor(context){this.input=clone(context);this.attempts=[];this.generation=null;}
 async body(table,id){return table==='contexts'&&id===this.input.context_id?clone(this.input):null;}
 async context(context){return clone(context);}
 async run(sql,...args){
  if(sql.startsWith('INSERT INTO generation_attempts'))this.attempts[args[1]-1]=JSON.parse(args[2]);
  else if(sql.startsWith('INSERT INTO generations'))this.generation=JSON.parse(args[2]);
  else if(sql.startsWith('UPDATE generations'))this.generation=JSON.parse(args[0]);
  else fault(500,'실험 저장 범위를 벗어난 요청');
 }
}
function requiresSource(a,b){
 const shape=s=>({comparison_days:s.comparison_days,short_days:s.short_days,marketing_plan:Object.fromEntries(Object.entries(s.marketing_plan).filter(([k])=>k!=='questions'))});
 return JSON.stringify(shape(a))!==JSON.stringify(shape(b));
}
export async function experimentVariant(original,active,harness,context,body){
 if(!body||Object.keys(body).some(k=>!['context','context_id','settings','expected_revision','input_settings','input_revision','raw_output','mode','variant','run_quality_review','allow_model_call','source'].includes(k)))fault(422,'실험 요청 항목을 확인하세요');
 if(!['preview','validate','generate'].includes(body.mode)||!['baseline','draft'].includes(body.variant))fault(422,'실험 방식과 현재/수정안을 선택하세요');
 for(const k of ['run_quality_review','allow_model_call'])if(body[k]!=null&&typeof body[k]!=='boolean')fault(422,'모델 호출 선택값을 확인하세요');
 // Validate both revision tokens even for the baseline: comparisons cannot mix revisions.
 const candidate=await candidateHarness(harness,{settings:body.settings,expected_revision:body.expected_revision},original);
 const input=await candidatePolicy(active,{settings:body.input_settings,expected_revision:body.input_revision});
 const baseline=body.variant==='baseline', chosen=baseline?harness:candidate,policy=baseline?active:input;
 let ctx=clone(context), notes=[];
 const inputChanged=JSON.stringify(settings(active.policy))!==JSON.stringify(body.input_settings);
 if(body.source){const source=clone(body.source);validateSource(source);ctx=applyPolicy(ctx,policy.policy,policy.policy_digest,source);notes.push('두 조건 모두 추가한 동일 원자료를 사용해 선택한 기준으로 재계산합니다. 미확보 값은 채우지 않습니다.');}
 if(!baseline&&inputChanged){
  if(requiresSource(settings(active.policy),body.input_settings)){
   if(!body.source)fault(422,'기간·수식·지표 기준 변경 실험에는 동일 시점의 MarketingData 원자료가 필요합니다. 원자료 JSON을 추가하거나 해당 변경을 되돌리세요. 기존 집계값으로 원자료를 추정하지 않습니다.');
   // Both sides were recalculated above from the same explicitly supplied source.
  }else if(!body.source){
   const classified=applyPolicy(ctx,policy.policy,policy.policy_digest,null,{catalogOnly:true});
   // Preserve all previously calculated metric values. Only legacy signal thresholds change here.
   ctx.analysis.signals=[...ctx.analysis.signals.filter(s=>s.code.startsWith('MARKETING_')),...classified.analysis.signals.filter(s=>!s.code.startsWith('MARKETING_'))];
   notes.push('기존 지표값은 유지하고 감소·대량 주문 신호 기준만 다시 적용했습니다.');
  }
  ctx.input_harness.domain_rules=clone(policy.policy.domain_rules);
  if(ctx.product.detail_text?.length>policy.policy.max_detail_chars){ctx.product.detail_text=ctx.product.detail_text.slice(0,policy.policy.max_detail_chars);ctx.product.detail_text_status='truncated';}
  ctx.past_cases=(ctx.past_cases||[]).slice(0,policy.policy.max_past_cases);
  ctx.policy_version=policy.policy.version;ctx.policy_digest=policy.policy_digest;

 }
 // Rebuild question/status metadata from the selected policy, leaving seller answers immutable.
 ctx.input_harness.domain_rules=clone(policy.policy.domain_rules);
 const codes=new Set(ctx.analysis.signals.map(s=>s.code)),c=ctx.seller_conditions;
 ctx.missing_information=policy.policy.condition_requirements.flatMap(r=>{
  const related=r.on_signals.filter(s=>codes.has(s));
  return (!r.on_signals.length||related.length)&&c[r.key]==null?[{key:r.key,reason:r.reason,related_signals:related,blocks:r.blocks}]:[];
 });
 ctx.missing_information.push(...questionMissing(policy.policy.marketing_plan,c,codes));
 const blocked=ctx.missing_information.flatMap(r=>r.blocks);
 if(ctx.analysis.advertising.status==='unavailable')blocked.push('광고 실적에 근거한 확정적 제안');
 if(ctx.analysis.orders.initial_quantity.status==='unavailable')blocked.push('상품주문 원자료 기반 취소·대량 주문 판단');
 for(const r of policy.policy.condition_constraints)if(c[r.key]!=null&&(c[r.key]===r.equals||(typeof r.equals==='number'&&compareDecimal(c[r.key],r.equals)===0)))blocked.push(...r.blocks);
 blocked.push(...questionConstraints(c));ctx.input_harness.unavailable_actions=[...new Set(blocked)];
 ctx.input_harness.status=ctx.missing_information.length||blocked.length||ctx.data_quality.orders_missing_dates.length?'ready_with_limitations':'ready';
 const data=applyHarness({...original,domain:policy.policy},chosen),msg=messages(ctx,data),budget=promptBudget(msg,ctx);
 return {ctx,data,preview:{variant:body.variant,context:ctx,messages:msg,prompt_budget:budget,input_revision:policy.revision,harness_revision:chosen.revision,settings:chosen.settings,input_settings:settings(policy.policy),notes,output_schema:data.schema}};
}
export async function runExperiment(db,original,active,harness,context,body,env,generate){
 const {ctx,data,preview}=await experimentVariant(original,active,harness,context,body);
 if(body.mode==='preview')return preview;
 if((body.mode==='generate'||body.run_quality_review)&&body.allow_model_call!==true)fault(422,'실제 모델 호출을 선택해야 생성·LLM 검토를 실행할 수 있습니다');
 if(body.mode==='generate'&&!preview.prompt_budget.within_limit)fault(422,'수정안의 입력 크기가 모델 전송 제한을 넘었습니다. 프롬프트를 먼저 확인하세요');
 if(body.mode==='validate'&&(typeof body.raw_output!=='string'||!body.raw_output.trim()))fault(422,'비교할 모델 응답 JSON을 입력하세요');
 const record={id:'hcheck_'+crypto.randomUUID().replaceAll('-',''),created_at:now(),mode:'harness_experiment',experiment_mode:body.mode,variant:body.variant,status:'running',...preview,raw_output:body.raw_output||null,validation:null,quality_review:null,code_validation:null,attempts:[],model_calls_allowed:body.allow_model_call===true};
 await db.run('INSERT INTO harness_check_runs VALUES (?,?)',record.id,encoded(record));
 try{
  if(body.mode==='generate'){
   const scratch=new ExperimentStore(ctx);record.generation=await generate({context_id:ctx.context_id},scratch,data,env);record.attempts=scratch.attempts;
   const last=record.attempts.at(-1);record.raw_output=last?.raw_output||null;record.validation=record.generation.validation;record.code_validation=last?.code_validation||null;record.quality_review=last?.quality_review||null;record.status=record.generation.status;
  }else{
   const result=checkOutput(body.raw_output,ctx,data.output_policy);record.code_validation=clone(result.validation);record.validation=result.validation;
   if(body.run_quality_review&&result.validation.status==='passed'){
    record.quality_review=await qualityReview(env,data,ctx,result.body.result);
    if(record.quality_review.issues.length){record.validation.status='failed';record.validation.issues.push(...record.quality_review.issues);}
   }
   record.status=record.validation.status;
  }
 }catch(error){record.status='experiment_failed';record.error={code:error.code||null,message:error.message};}
 record.finished_at=now();await db.run('UPDATE harness_check_runs SET body=? WHERE id=?',encoded(record),record.id);
 return record;
}

export async function developmentRequests(db,path,method,body){
 const nodes=new Set(['cmo-opportunity','product-identity','product-identity-check','channel-comparison','channel-action','facts','metrics','signals','weekly-plan','weekly-validation','cmo-review','questions','relations','patterns','knowledge','cases','rules','budget','generate','schema','numbers','conditions','copy','execution','judge','rewrite','storage']);
 if(method==='GET'&&path.length===2)return {items:(await db.rows("SELECT body FROM harness_check_runs WHERE json_extract(body,'$.mode')='development_request' AND json_extract(body,'$.status')='open' ORDER BY rowid DESC LIMIT 100")).map(r=>JSON.parse(r.body))};
 if(method==='POST'&&path.length===2){
  if(!body||Object.keys(body).sort().join()!=='label,node,request,source'||!nodes.has(body.node)||['label','request','source'].some(k=>typeof body[k]!=='string'||!body[k].trim()||body[k].length>(k==='request'?2000:200)))fault(422,'추가 작업 요청의 노드·내용을 확인하세요');
  const record={...body,id:'hreq_'+crypto.randomUUID().replaceAll('-',''),created_at:now(),mode:'development_request',status:'open'};
  await db.run('INSERT INTO harness_check_runs VALUES (?,?)',record.id,encoded(record));return record;
 }
 if(method==='POST'&&path.length===4&&path[3]==='archive'){
  const rows=await db.rows('SELECT body FROM harness_check_runs WHERE id=?',path[2]);const record=rows.length?JSON.parse(rows[0].body):null;if(!record||record.mode!=='development_request')fault(404,'개발 요청을 찾을 수 없습니다');
  record.status='archived';record.archived_at=now();await db.run('UPDATE harness_check_runs SET body=? WHERE id=?',encoded(record),record.id);return record;
 }
 fault(404,'개발 요청 경로를 확인하세요');
}
