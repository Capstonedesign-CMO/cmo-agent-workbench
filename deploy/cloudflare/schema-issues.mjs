// Report the applicable result branch and leaf failures; validation remains strict.
export function schemaIssues(errors,body){
 const kind=body?.result?.type;
 let rows=errors.filter(e=>!(kind==='proposals'&&e.schemaPath.includes('/$defs/HoldResult/'))&&!(kind==='hold'&&e.schemaPath.includes('/$defs/DecisionProposals/')));
 const valueAt=path=>{try{return path.split('/').slice(1).reduce((v,k)=>v[k.replaceAll('~1','/').replaceAll('~0','~')],body);}catch{return undefined;}};
 rows=rows.filter(e=>{
  const child=rows.some(x=>x!==e&&x.instancePath.startsWith(e.instancePath+'/'));
  if(['anyOf','oneOf'].includes(e.keyword)&&child)return false;
  if(e.keyword==='type'&&e.params.type==='null'&&child&&valueAt(e.instancePath)!==null)return false;
  return true;
 });
 const seen=new Set();return rows.slice(0,10).flatMap(e=>{
  const path=e.instancePath||'/',value=valueAt(e.instancePath);
  let message='응답 형식을 확인해 주세요: '+e.keyword;
  if(e.keyword==='maxItems'||e.keyword==='minItems')message=(path.endsWith('/follow_up_metric_refs')?'다음 확인 지표':'목록')+'는 '+(e.keyword==='maxItems'?'최대 ':'최소 ')+e.params.limit+'개여야 합니다'+(Array.isArray(value)?' (현재 '+value.length+'개)':'')+'. 관련 지표만 골라 전체 JSON을 다시 작성하세요.';
  if(e.keyword==='required')message='필수 항목이 빠졌습니다: '+e.params.missingProperty;
  if(e.keyword==='type')message='항목의 자료형이 규격과 다릅니다: '+e.params.type;
  const key=path+'|'+message;if(seen.has(key))return [];seen.add(key);return [{code:'SCHEMA_INVALID',path,message}];
 });
}
