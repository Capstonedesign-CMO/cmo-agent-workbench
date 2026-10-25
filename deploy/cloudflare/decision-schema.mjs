// Limit output pointers to existing metric objects, never invent or repair a value.
export function decisionSchema(schema,context,policy=null){
 const copy=structuredClone(schema),refs=[];
 const walkMetrics=(node,path)=>{
  if(!node||typeof node!=='object'||Array.isArray(node))return;
  if(['status','unit','recent'].every(k=>Object.hasOwn(node,k))){refs.push(path);return;}
  for(const [k,v] of Object.entries(node))walkMetrics(v,path+'/'+k.replace(/~/g,'~0').replace(/\//g,'~1'));
 };
 walkMetrics(context?.analysis,'/analysis');
 if(!refs.length)return copy;
 const exists=ref=>{let node=context;for(const key of ref.slice(1).split('/')){if(node==null||!Object.hasOwn(node,key))return false;node=node[key];}return true;};
 const anchors=['/product','/product/name','/product/detail_text','/product/seo','/product/seo/pageTitle','/seller_conditions','/seller_conditions/goal','/analysis/orders','/analysis/advertising','/analysis/marketing','/analysis/store_planning','/analysis/customer_purchase','/analysis/customer_purchase/associations','/analysis/channel_response','/analysis/product_patterns'];
 const contextRefs=[...new Set([...anchors.filter(exists),...refs,...(context.analysis?.product_patterns?.facts||[]).map((_,i)=>'/analysis/product_patterns/facts/'+i)])];
 const metricAt=ref=>ref.slice(1).split('/').reduce((v,k)=>v?.[k],context);
 const usableRefs=isCmo(policy)?refs.filter(ref=>{const m=metricAt(ref);return m.recent!=null||m.previous!=null||ref==='/analysis/channel_response/comparison/next_test/metric';}):refs;
 const requested=context.analysis.store_planning?.weekly_task_request?.follow_up_metrics?.map(m=>m.context_ref)||[];
 const valid=requested.filter(ref=>refs.includes(ref));
 // An independent source-bound draft may follow order metrics instead of the selected task.
 const scopedAd=!isCmo(policy)&&canReadOnlyAdReview(context),allowed=[...new Set(scopedAd&&valid.length?valid:[...(isCmo(policy)?valid.filter(r=>usableRefs.includes(r)):valid),...usableRefs])];
 const walk=node=>{
  if(!node||typeof node!=='object')return;
  if(isCmo(policy)&&node.properties?.context_refs?.items)node.properties.context_refs.items={type:'string',enum:contextRefs};
  if(node.properties?.metric_ref&&node.properties?.field&&node.properties?.value)node.properties.metric_ref={type:'string',enum:refs,description:'현재 Context의 비교 지표 객체 경로만 사용. 원시 scalar 값의 경로나 새 경로는 불가'};
  if(node.properties?.follow_up_metric_refs?.items){node.properties.follow_up_metric_refs.items=allowed.length?{type:'string',enum:allowed}:{type:'string'};if(!allowed.length)node.properties.follow_up_metric_refs.maxItems=0;}
  if(scopedAd&&node.properties?.action_code)node.properties.action_code.enum=['REVIEW_AD_SETTINGS'];
  if(isCmo(policy)&&node.properties?.proposals)node.properties.proposals.maxItems=1;
  if(isCmo(policy)&&node.properties?.hypotheses)node.properties.hypotheses.maxItems=2;
  if(scopedAd&&node.properties?.proposals)node.properties.proposals.maxItems=1;
  if(scopedAd&&node.properties?.observations)node.properties.observations.maxItems=2;
  if(scopedAd&&node.properties?.hypotheses)node.properties.hypotheses.maxItems=1;
  if((scopedAd||isCmo(policy))&&node.properties?.numeric_claims)node.properties.numeric_claims.maxItems=0;
  if(scopedAd||isCmo(policy))for(const key of ['statement','title','reason','steps','intended_outcome','verification_needed','limitations','target','checks_before_execution','completion_check','record_fields']){
   const field=node.properties?.[key];if(!field)continue;
   const description='사장님이 이해하는 짧고 구체적인 문장. 숫자는 넣지 않습니다. 원문 인용과 검증된 상품·광고 ID만 예외이며 관측 수치는 numeric_claims에만 넣습니다.';
   if(field.type==='array'&&field.items?.type==='string')field.items.description=description;
   else if(field.type==='string')field.description=description;
  }
  // Provider regex constraints are unavailable here; valid symbolic IDs are a finite vocabulary.
  if(node.properties?.observation_id)node.properties.observation_id.enum=Array.from({length:scopedAd?2:20},(_,i)=>'o'+(i+1));
  if(node.properties?.hypothesis_id)node.properties.hypothesis_id.enum=Array.from({length:scopedAd?1:20},(_,i)=>'h'+(i+1));
  if(node.properties?.proposal_id&&!node.properties.proposal_id.enum)node.properties.proposal_id.enum=Array.from({length:scopedAd?1:20},(_,i)=>'p'+(i+1));
  for(const v of Object.values(node))walk(v);
 };
 walk(copy);return copy;
}

export function withoutVerifiedIdentifiers(text,context){
 const p=context.product||{},ids=[p.product_id,...(p.channel_product_ids||[])];
 for(const ad of context.analysis?.advertising?.items||[])
  if(ad.verification==='verified'&&String(ad.product_id)===String(p.product_id))ids.push(ad.ad_id);
 let result=text;
 for(const id of ids.filter(v=>typeof v==='string'&&v.length>=4)){
  const escaped=id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  // An identifier is not a quantity, price or percentage. Adjacent unit text remains checked.
  result=result.replace(new RegExp('(?<![A-Za-z0-9_-])'+escaped+'(?![A-Za-z0-9_-]|\\s*(?:원|개|건|회|명|%|일|배))','g'),'[확인된 식별값]');
 }
 return result;
}
import {isCmo} from './cmo-strategy.mjs';
import {canReadOnlyAdReview} from './decision-readiness.mjs';
