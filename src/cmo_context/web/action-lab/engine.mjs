import {OPERATORS, CATALOG_VERSION} from './catalog.mjs';

export const ENGINE_VERSION = 'composition-rules.v1';
export const DEFAULT_SETTINGS = Object.freeze({parts:['title','seo','intro','specs'], omit_size:false, scenario:'normal'});
const SCENARIOS = new Set(['normal','foreign_product','invented_shipping','target_conflict']);
const assert = (ok, message) => {if(!ok) throw new Error(message);};
const unique = a => [...new Set(a)];
const copy = x => structuredClone(x);
const at = (o,p) => p.split('/').slice(1).reduce((v,k)=>v?.[k],o);

export function normalizeSettings(input={}) {
  assert(input && typeof input==='object' && !Array.isArray(input),'실험 설정 형식이 올바르지 않습니다.');
  assert(Object.keys(input).every(k=>['parts','omit_size','scenario'].includes(k)),'허용되지 않은 실험 설정입니다.');
  const s={...copy(DEFAULT_SETTINGS),...input};
  assert(Array.isArray(s.parts) && s.parts.length<=OPERATORS.length && s.parts.every(id=>OPERATORS.some(o=>o.id===id)),'알 수 없는 작업 조각입니다.');
  assert(new Set(s.parts).size===s.parts.length,'작업 조각이 중복됐습니다.');
  assert(typeof s.omit_size==='boolean' && SCENARIOS.has(s.scenario),'허용되지 않은 점검 조건입니다.');
  s.parts=OPERATORS.filter(o=>s.parts.includes(o.id)).map(o=>o.id);
  return s;
}

// A deliberately bounded extractor for the first, reviewed product case.
// Generalization requires new fixtures + review, not extending model freedom.
export function observe(snapshot, settings=DEFAULT_SETTINGS) {
  assert(snapshot?.schema_version==='action-lab.snapshot.v1','지원하지 않는 상품 자료입니다.');
  assert(snapshot.product?.product_id===snapshot.reviewed_scope?.product_id,'검토한 상품 범위가 일치하지 않습니다.');
  const p=snapshot.product, scope=snapshot.reviewed_scope;
  const end=p.detail_text.indexOf(scope.event_boundary);
  assert(end>=0,'본상품과 이벤트 문단의 경계를 확인할 수 없습니다.');
  const main=p.detail_text.slice(0,end), facts=[];
  function fact(id,label,value,path,quote) {
    const source=at(snapshot,path);
    if(typeof source!=='string' || !source.includes(quote)) return;
    const start=source.indexOf(quote);
    facts.push({id,label,value,product_id:p.product_id,source_path:path,quote,start,end:start+quote.length,scope:'main_product'});
  }
  const use='차량용 룸미러 차걸이십자가입니다.';
  if(main.includes(use)) fact('use','사용 용도','차량용 룸미러 차걸이 십자가','/product/detail_text',use);
  if(main.includes('심상무 작가가 디자인 한')) fact('maker','디자인','심상무 작가','/product/detail_text','심상무 작가가 디자인 한');
  if(p.name.includes('아임우드')) fact('brand','브랜드','아임우드','/product/name','아임우드');
  if(p.name.includes('세례선물 견진선물 축일성물')) fact('gift','등록된 선물 용도','세례·견진·축일 선물','/product/name','세례선물 견진선물 축일성물');
  const material=main.split('\n').find(l=>l.startsWith('소재: '));
  if(material) fact('materials','소재·부속',material.slice(4),'/product/detail_text',material);
  const optionLines=['월넛(검정색)','참죽나무(붉은색)'];
  const options=p.options?.optionCombinations || [];
  if(optionLines.every(x=>options.some(o=>o.optionName1===x && o.usable===true)) && main.includes('(월넛 : 검정색, 참죽나무 : 붉은색)')) {
    fact('options','판매 옵션',optionLines,'/product/detail_text','(월넛 : 검정색, 참죽나무 : 붉은색)');
  }
  const sizeLines=main.split('\n').filter(l=>/^(월넛\(검정색\)|참죽나무\(붉은색\)): 가로\d+X세로\d+X높이\d+\(mm\)$/.test(l));
  const cord=main.split('\n').find(l=>l.startsWith('* 사이즈는 mm, 줄길이는 '));
  if(!settings.omit_size && sizeLines.length===2 && cord) fact('size','크기·줄길이',{lines:sizeLines,cord},'/product/detail_text',sizeLines.join('\n')+'\n'+material+'\n'+cord);
  const variation='* 수작업이라 약간의 오차가 있을 수 있습니다.';
  if(main.includes(variation)) fact('variation','크기 오차',variation,'/product/detail_text',variation);
  return {facts,scope:{main_end:end,event_boundary:scope.event_boundary,visual_position:'unverified',images_read:false},sources:[
    {id:'name',label:'현재 상품명',text:p.name},
    {id:'main',label:'본상품 상세 원문',text:main.trim()},
    {id:'event',label:'이벤트·증정품 안내',text:p.detail_text.slice(end).trim()},
    {id:'seo',label:'현재 페이지 설명',text:p.seo.metaDescription}
  ]};
}

function makeStep(operator, snapshot, observation) {
  const p=snapshot.product, f=Object.fromEntries(observation.facts.map(f=>[f.id,f]));
  const bindings=operator.needs.map(id=>f[id]);
  let before=at(snapshot,operator.target),after,anchor=null;
  switch(operator.id) {
    case 'title': after=`${f.brand.value} 심상무 ${f.use.value} · ${f.gift.value}`;break;
    case 'seo': after=`${f.maker.value}가 디자인한 ${f.use.value}입니다. ${f.options.value.join(', ')} 옵션이 있습니다.`;break;
    case 'intro': {
      anchor='소중한 사람의 가까운 곳에,\n안전운전 하기를 소망하는 차안에,\n심상무 작가가 디자인 한\n차량용 룸미러 차걸이십자가입니다.';
      before=anchor;after=`${f.use.value}입니다.\n${f.maker.value}가 디자인했습니다.`;break;
    }
    case 'specs': {
      const start=f.size.quote, tail=f.variation.quote;
      const left=p.detail_text.indexOf(start),right=p.detail_text.indexOf(tail,left);
      assert(left>=0 && right>=0,'크기 안내의 수정 범위를 확인할 수 없습니다.');
      anchor=p.detail_text.slice(left,right+tail.length);before=anchor;
      after=`[옵션·크기]\n${f.size.value.lines.join('\n')}\n\n[소재]\n${f.materials.value}\n\n${f.size.value.cord}\n${f.variation.value}`;break;
    }
    default: throw Error('정의되지 않은 작업입니다.');
  }
  const start=anchor===null?null:p.detail_text.indexOf(anchor);
  return {id:operator.id,operation:operator.operation,product_id:p.product_id,target:operator.target,anchor,start,end:start===null?null:start+anchor.length,
    before,after,bindings:copy(bindings),depends_on:[],order:operator.order,completion:operator.completion,
    effect_hypothesis:operator.group==='identity'?'상품 용도와 등록 정보의 일치를 돕는다는 가설. 검색 노출·매출 효과는 미측정.':'구매자가 용도·옵션을 비교하기 쉬워진다는 가설. 실제 구매 효과는 미측정.',
    release_gate:operator.target==='/product/detail_text'?'원문 이미지와 모바일 배치를 판매자가 확인한 뒤 적용':'현재 등록값과 변경안을 판매자가 확인한 뒤 적용'};
}

// A later Jev/GPT adapter may answer these bounded questions. No model is called.
export function buildDecisionRequest(snapshot, observation=observe(snapshot)) {
  return {schema_version:'action-lab.judgment.v1',snapshot_digest:snapshot.digest,product_id:snapshot.product.product_id,
    model:'jev-1.14.0',state:{product_id:snapshot.product.product_id,facts:observation.facts,registered_name:snapshot.product.name,registered_meta:snapshot.product.seo.metaDescription,
      limitation:'이미지 속 글자와 실제 첫 화면 배치는 미확인. 판매 감소 원인은 미확정.',candidates:OPERATORS.map(o=>({id:o.id,label:o.label,rationale:o.rationale}))},
    questions:Object.fromEntries(OPERATORS.map(o=>[o.id,{type:'choice',instructions:`선택 상품의 원문 사실을 정리하는 작업으로 「${o.label}」을 제안할 수 있는가? 필요한 근거: ${o.needs.join(', ')}. 매출 효과는 추정하지 말 것.`,criteria:{recommend:'근거가 있고 사실을 추가하지 않고 작성 가능',defer:'필요한 근거 부족',reject:'상품·목적에 맞지 않음'}}]))};
}

export function validateJudgments(result,snapshot) {
  assert(result && result.snapshot_digest===snapshot.digest && result.product_id===snapshot.product.product_id,'판단 결과의 대상 상품·자료 버전이 일치하지 않습니다.');
  assert(result.answers && Object.keys(result.answers).length===OPERATORS.length,'모든 작업의 판단 결과가 필요합니다.');
  for(const o of OPERATORS) {
    const a=result.answers[o.id];
    assert(a && ['recommend','defer','reject'].includes(a.choice),'판단 결과에 알 수 없는 선택지가 있습니다.');
  }
  return result.answers;
}

export function validatePlan(snapshot, observation, steps) {
  const issues=[];const issue=(code,step,message)=>issues.push({code,step_id:step.id,message});
  const ids=new Set();
  const seen=new Set();
  for(const s of steps) {
    if(ids.has(s.id)) issue('DUPLICATE_STEP',s,'같은 작업이 중복됐어요.');ids.add(s.id);
    const op=OPERATORS.find(o=>o.id===s.id);
    if(!op || s.operation!==op.operation || s.target!==op.target) {issue('UNKNOWN_OPERATION',s,'정의하지 않은 작업·수정 위치예요.');continue;}
    if(s.product_id!==snapshot.product.product_id) issue('PRODUCT_MISMATCH',s,'다른 상품 정보가 섞였어요.');
    const f=Object.fromEntries(observation.facts.map(f=>[f.id,f]));
    for(const id of op.needs) {
      const b=s.bindings?.find(b=>b.id===id),canonical=f[id];
      if(!b || !canonical || JSON.stringify(b)!==JSON.stringify(canonical)) issue('UNBOUND_FACT',s,'원문에서 확인한 근거와 일치하지 않아요.');
      else if(b.product_id!==snapshot.product.product_id || typeof at(snapshot,b.source_path)!=='string' || at(snapshot,b.source_path).slice(b.start,b.end)!==b.quote || (b.source_path==='/product/detail_text' && b.end>observation.scope.main_end)) issue('SOURCE_SCOPE',s,'근거의 출처·대상 범위를 확인할 수 없어요.');
    }
    // Rendering the same permitted operation from canonical facts prevents added
    // shipping, invented characteristics and foreign-product prose from passing.
    if(op.needs.every(id=>f[id])) {
      const expected=makeStep(op,snapshot,observation);
      for(const key of ['before','after','anchor','start','end']) if(s[key]!==expected[key]) {issue('UNSUPPORTED_COPY',s,'근거에 없는 내용이나 허용하지 않은 변경이 들어갔어요.');break;}
    }
    const current=at(snapshot,s.target);
    if(typeof current!=='string' || (s.anchor===null?current!==s.before:current.slice(s.start,s.end)!==s.before || current.split(s.before).length!==2)) issue('STALE_TARGET',s,'수정 대상이 달라졌거나 위치를 하나로 특정할 수 없어요.');
    for(const dep of s.depends_on||[]) if(!seen.has(dep)) issue('DEPENDENCY_ORDER',s,'먼저 해야 할 작업을 확인할 수 없어요.');
    seen.add(s.id);
  }
  for(let i=0;i<steps.length;i++)for(let j=i+1;j<steps.length;j++) {
    const a=steps[i],b=steps[j];
    if(a.target===b.target && (a.anchor===null || b.anchor===null || Math.max(a.start,b.start)<Math.min(a.end,b.end))) issue('TARGET_CONFLICT',b,'같은 위치를 중복 변경하는 작업이 있어요.');
  }
  return {status:issues.length?'blocked':'passed',issues};
}

// Apply only to an in-memory copy. No store API, DB or seller record is touched.
export function previewPatches(snapshot,observation,steps) {
  const validation=validatePlan(snapshot,observation,steps);
  if(validation.status!=='passed') return {validation,fields:[]};
  const fields=[];
  for(const target of unique(steps.map(s=>s.target))) {
    const before=at(snapshot,target);let after=before;
    const group=steps.filter(s=>s.target===target).sort((a,b)=>(b.start??0)-(a.start??0));
    for(const s of group) after=s.anchor===null?s.after:after.slice(0,s.start)+s.after+after.slice(s.end);
    fields.push({target,before,after,step_ids:group.map(s=>s.id)});
  }
  return {validation,fields};
}

export function compile(snapshot,input={},judgments=null) {
  const settings=normalizeSettings(input),observation=observe(snapshot,settings),byId=Object.fromEntries(observation.facts.map(f=>[f.id,f]));
  const answers=judgments?validateJudgments(judgments,snapshot):null;
  const candidates=OPERATORS.map(o=>{
    const missing=o.needs.filter(id=>!byId[id]);
    const selected=settings.parts.includes(o.id),decision=answers?.[o.id]?.choice;
    return {...o,selected,missing,status:!selected?'not_selected':missing.length?'missing_evidence':decision && decision!=='recommend'?decision:'ready',
      reason:!selected?'비교에서 제외':missing.length?`필요한 근거가 없어요: ${missing.join(', ')}`:decision && decision!=='recommend'?'판단 엔진이 보류·제외':'원문의 사실을 정리하는 초안 작성 가능. 최선의 전략·매출 효과를 확정하는 판단은 아니에요.'};
  });
  let steps=candidates.filter(c=>c.status==='ready').map(o=>makeStep(o,snapshot,observation));
  // Same-field detail edits are disjoint; this edge preserves the seller's order.
  if(steps.some(s=>s.id==='intro') && steps.some(s=>s.id==='specs')) steps.find(s=>s.id==='specs').depends_on=['intro'];
  if(settings.scenario==='foreign_product' && steps[0]) {steps[0].product_id='foreign-product';steps[0].after+=' 목각인형';}
  if(settings.scenario==='invented_shipping' && steps[0]) steps[0].after+=' 평균 발송 2~3일';
  if(settings.scenario==='target_conflict' && steps[0]) steps.push({...copy(steps[0]),after:'다른 변경안'});
  const preview=previewPatches(snapshot,observation,steps);
  // Stable machine codes, Korean copy in the UI; source data is never a prompt.
  return {schema_version:'action-lab.plan.v1',engine:judgments?'bounded-decisions+compiler':ENGINE_VERSION,catalog_version:CATALOG_VERSION,snapshot_digest:snapshot.digest,product_id:snapshot.product.product_id,settings,
    observation,candidates,steps,validation:preview.validation,fields:preview.fields,
    interpretation:[
      {label:'확인',text:'본문에 차량용 룸미러 용도와 두 소재 옵션이 명시돼 있어요.',refs:['use','options']},
      {label:'정리 후보',text:'등록된 페이지 설명에는 탁상용·스탠드 표현이 있어요. 본상품 설명과 맞추는 작업을 검토할 수 있어요.',refs:['use']},
      {label:'미확인',text:'이미지 내용과 모바일 첫 화면의 배치는 확인하지 않았어요. 정보가 없거나 구매 감소의 원인이라고 판단하지 않아요.',refs:[]}
    ],
    follow_up:{completion:['선택한 필드의 변경 전후 일치','옵션·이미지·이벤트 안내 보존'],metrics:[
      {id:'orders',label:'상품 주문 수량',baseline:snapshot.metrics.orders.recent,unit:'개',role:'판매 흐름 관측. 수정 효과의 단독 증거가 아님.'},
      {id:'ad_clicks',label:'광고 클릭',baseline:snapshot.metrics.ad_clicks.recent,unit:'회',role:'광고 반응의 보조 관측. 자연 검색 효과를 대신하지 않음.'},
      {id:'ad_purchases',label:'광고 구매 전환',baseline:snapshot.metrics.ad_purchases.recent,unit:'건',role:'같은 상품·광고 연결·기간일 때 비교'}
    ],unavailable:'자연 검색 노출·클릭 자료가 없어 상품명 변경의 검색 효과를 측정할 수 없어요.',schedule:'적용일을 기록한 뒤 7일에 수집 상태, 28일에 같은 기간 길이로 판매 흐름 확인. 이 간격은 실험용 운영 기준이며 통계적 유의성을 보장하지 않아요.'},
    measurement:{external_calls:0,api_cost_usd:0,quality_status:'코드 조건 검사 · 마케팅 적절성의 외부 평가는 미실시'}};
}
