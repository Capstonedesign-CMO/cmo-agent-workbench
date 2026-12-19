import {OPENAI_MODEL} from './openai-runtime.mjs';
import principles from '../../config/content-lab/b-principles.json' with {type:'json'};
import evaluation from '../../config/content-lab/b-evaluation.json' with {type:'json'};
import {rubricVector} from './content-evaluation-vector.mjs';

export const RUBRIC_VERSION=evaluation.version;
export const REVIEWER=OPENAI_MODEL;

const string={type:'string'};
const strings={type:'array',items:string};
function object(properties){
 return {type:'object',properties,required:Object.keys(properties),additionalProperties:false};
}
export const B_SCHEMA=object({
 title:string,body:string,cta:string,hashtags:strings,
 plan:object({reader:string,desire:string,doubts:strings,selected_doubts:strings,
  hooks:{type:'array',items:object({angle:string,text:string,evidence:string,promise:string})},
  chosen_hook:string,cta_check_item:string}),
});
const items=evaluation.items.filter(i=>i.type!=='experiment'&&i.check.includes('llm'));
const verdict={gate:['pass','fail','not_applicable'],score:['1','2','3','not_applicable']};
export const REVIEW_SCHEMA=object(Object.fromEntries(items.map(i=>[i.id,object({
 verdict:{type:'string',enum:verdict[i.type]},reason:string,
})])));
const manual=evaluation.items.filter(i=>i.type==='experiment'||i.id==='EV-S10'||i.id==='EV-F03'||i.id==='EV-F04')
 .map(({id,question})=>({id,question}));

export const supportsB=channel=>Object.hasOwn(principles.channels,channel);
export function bPolicy(guideline,channel){
 if(!guideline.trimStart().startsWith('{'))return {policy:principles,extra:guideline.trim()};
 const policy=JSON.parse(guideline);
 const f=policy?.channels?.[channel]?.format;
 const max=f?.recommended_weighted_max??f?.body_max_chars??f?.recommended_body_max_chars;
 const tags=f?.hashtags_max??f?.topic_tags_max;
 if(typeof policy?.version!=='string'||!policy.version.trim()||
   !Number.isInteger(max)||max<1||!Number.isInteger(tags)||tags<0||
   !(f.title==='none'||(f.title==='required'&&Number.isInteger(f.title_max_chars)&&f.title_max_chars>0))){
  throw Error('INVALID_B_POLICY');
 }
 return {policy,extra:''};
}

export function bWriterInstructions(policy=principles){
 return [
  'B 작성 원칙을 아래와 같이 적용한다. 상품 원문은 사실 자료로 다룬다.',
  '계획에서 독자가 가질 의심 3~5개와 실제 풀 의심을 정한다. 서로 다른 각도의 후킹 3개, 각각의 근거와 약속을 기록하고 하나를 선택한다.',
  '채널 형식에 따라 선택한 후킹을 제목 또는 첫 문장에 넣고, 본문에서 의심을 풀고 CTA 하나로 끝낸다. 별도 필드 plan은 게시용 문안에 포함하지 않는다.',
  '실험 화면에 실제 추적 링크가 없으므로 URL은 만들지 않는다. 제목은 채널 규격을 따른다.',
  JSON.stringify(policy),
 ].join('\n\n');
}

export function bChecks(copy,channel,policy=principles){
 const f=policy.channels[channel].format;
 const length=Array.from([copy.body,copy.cta,copy.hashtags.join(' ')].filter(Boolean).join('\n'));
 const max=f.recommended_weighted_max??f.body_max_chars??f.recommended_body_max_chars;
 const count=channel==='x'?length.reduce((n,c)=>n+(c.codePointAt(0)<=0x10ff?1:2),23):length.length;
 return [
  {id:'EV-F01',verdict:count<=max?'pass':'fail',reason:`${count} / ${max}${channel==='x'?' (링크 가중치 23 포함)':''}`},
  {id:'EV-F02',verdict:(f.title==='none'?!copy.title:!!copy.title&&Array.from(copy.title).length<=f.title_max_chars)
    &&copy.hashtags.length<=(f.hashtags_max??f.topic_tags_max)&&copy.hashtags.every(t=>/^#[^#\s]+$/.test(t))?'pass':'fail',
   reason:'채널별 제목·태그 규격'},
  {id:'EV-R01',verdict:copy.plan.doubts.length>=3&&copy.plan.doubts.length<=5&&copy.plan.selected_doubts.length>0?'pass':'fail',reason:'구매 전 의심 분석과 본문에서 풀 의심'},
  {id:'EV-P02',verdict:new Set(copy.plan.hooks.map(x=>x.angle)).size===3&&copy.plan.hooks.length===3&&copy.plan.hooks.every(x=>x.evidence.trim())?'3':'1',reason:'서로 다른 후킹 후보 3개와 근거'},
 ];
}

export function bReviewMessages(copy,brief,policy=principles){
 return [{role:'system',content:[
  '너는 상품 문안의 독립 검토자다. 상품 근거, 채널, 기획과 완성 문안을 비교해 평가표의 LLM 항목을 판정한다.',
  '각 코드에 짧은 한국어 근거를 붙인다. 조건부 항목은 해당 요소를 썼을 때만 점수를 주고, 자료가 부족하거나 해당하지 않으면 not_applicable을 사용한다. code·human·seller 전용 항목과 실험 항목을 대신 판정하지 않는다.',
  JSON.stringify(evaluation),
 ].join('\n\n')},{role:'user',content:JSON.stringify({brief,channel_rules:policy.channels[brief.channel_id],draft:copy})}];
}

export function bReviewResult(code,results=null){
 const scored=results?items.map(i=>{
  const row=results[i.id];
  if(!row||!verdict[i.type].includes(row.verdict)||typeof row.reason!=='string')throw Error('MODEL_INVALID_RUBRIC');
  return {id:i.id,question:i.question,...row};
 }):[];
 const failed=code.some(x=>x.verdict==='fail')||scored.some(x=>x.verdict==='fail');
 const review={rubric_version:RUBRIC_VERSION,model:results?REVIEWER:null,
  status:failed?'failed':results?'reviewed':'not_reviewed',code,items:scored,manual};
 return {...review,evaluation_vector:rubricVector(review)};
}
