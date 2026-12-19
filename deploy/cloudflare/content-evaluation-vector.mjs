import rubric from '../../config/content-lab/b-evaluation.json' with {type:'json'};
export const CONTENT_VECTOR_VERSION='content-evaluation-vector.v1';
// Numeric encodings of recorded checks. This is not a semantic embedding model.
export const CONTENT_AXES=Object.freeze({
 factuality:['EV-S01','EV-S02','EV-S03','EV-S04','EV-S05','EV-S06','EV-S07','EV-S08','EV-S09','EV-S10'],
 channel_fit:['EV-F01','EV-F02','EV-F03','EV-F04','EV-H04','EV-W02','EV-W03'],
 purchase_motivation:['EV-R01','EV-P01','EV-P02','EV-P03','EV-H01','EV-H02','EV-H03','EV-B01','EV-B02','EV-B03','EV-B04','EV-W01'],
 call_to_action:['EV-R02','EV-C01','EV-C02','EV-C03'],
});
const items=rubric.items.filter(i=>i.type==='gate'||i.type==='score');
const round=n=>Math.round(n*1e6)/1e6;
function observed(item,verdict){
 if(item.type==='gate')return verdict==='pass'?1:verdict==='fail'?0:null;
 return ['1','2','3'].includes(String(verdict))? (Number(verdict)-1)/2:null;
}
export function rubricVector(review={}){
 const rows=[...(review.code||[]),...(review.items||[])];
 const ids=items.map(i=>i.id),values=items.map(item=>{
  const readings=rows.filter(r=>r.id===item.id).map(r=>observed(item,r.verdict)).filter(v=>v!==null);
  // A passing model cannot erase a failing deterministic check (or vice versa).
  return readings.length?Math.min(...readings):null;
 });
 const axes=Object.fromEntries(Object.entries(CONTENT_AXES).map(([name,keys])=>{
  const readings=keys.map(k=>values[ids.indexOf(k)]).filter(v=>v!==null&&v!==undefined);
  return [name,{value:readings.length?round(readings.reduce((a,b)=>a+b,0)/readings.length):null,observed:readings.length,total:keys.length}];
 }));
 const failures=items.filter((item,i)=>item.type==='gate'&&values[i]===0).map(i=>i.id);
 return {version:CONTENT_VECTOR_VERSION,rubric_version:review.rubric_version||rubric.version,ids,values,mask:values.map(v=>v!==null),axes,
  eligibility:failures.length?'blocked':'not_blocked_by_observed_gates',failed_gates:failures,
  interpretation:'기록된 평가의 정규화 벡터. 미평가·해당없음은 null이며 관문 미확인을 통과로 간주하지 않음. 축 평균은 관측 항목의 기술 통계.'};
}
export function personaVector(scores={}){
 const ids=['opening','link'],observations=ids.map(id=>{
  const r=scores[id];return r&&Number.isInteger(r.n)&&r.n>0&&Number.isInteger(r.yes)&&r.yes>=0&&r.yes<=r.n?{yes:r.yes,n:r.n}:null;
 });
 return {version:CONTENT_VECTOR_VERSION,kind:'simulated_reader_intent',ids,values:observations.map(r=>r?round(r.yes/r.n):null),mask:observations.map(Boolean),observations,
  interpretation:'가상 독자의 도입 관심·링크 클릭 의향. 실제 CTR·매출·사실성 점수가 아님.'};
}
export function comparePersonaVectors(before,after,{matched=false}={}){
 if(!matched||before?.version!==CONTENT_VECTOR_VERSION||after?.version!==CONTENT_VECTOR_VERSION||before.kind!=='simulated_reader_intent'||after.kind!==before.kind||before.ids?.join()!==after.ids?.join())return {status:'not_comparable'};
 const deltas=before.ids.map((id,i)=>{
  const a=before.observations?.[i],b=after.observations?.[i];
  // Caller must verify same product/channel/snapshot/readers. Sample size alone is insufficient.
  return a&&b&&a.n===b.n?{id,percentage_points:round(100*(b.yes/b.n-a.yes/a.n)),n:a.n}:null;
 });
 return {status:deltas.some(Boolean)?'matched_descriptive_comparison':'not_comparable',deltas,causal:false};
}
