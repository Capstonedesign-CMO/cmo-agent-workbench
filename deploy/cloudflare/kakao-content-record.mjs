import {recordContentPublication} from './content.mjs';
import {fault} from './core.mjs';
// Called only by the authenticated Kakao Worker over its private service binding.
export async function kakaoContentRecord(db,env,input,base){
 if(!input||!/^[-a-f0-9]{36}$/.test(input.job_id||'')||typeof input.product_id!=='string'||!['inspect','publish'].includes(input.operation))fault(422,'게시 기록 요청을 확인해 주세요');
 const row=(await db.rows('SELECT body FROM content_generations WHERE idempotency_key=?','kakao-content-'+input.job_id))[0];
 if(!row)fault(404,'연결된 홍보글을 찾지 못했어요.');
 const g=JSON.parse(row.body);
 if(g.product_id!==input.product_id||g.store_id!=='imwood')fault(404,'해당 상품의 홍보글이 아닙니다');
 const publications=(await db.rows('SELECT p.body FROM content_publications p JOIN content_draft_versions v ON v.id=p.version_id WHERE v.generation_id=? ORDER BY p.rowid DESC',g.id)).map(r=>JSON.parse(r.body));
 const describe=()=>({generation_id:g.id,version_id:g.current_version_id,status:g.status,result:g.result,tracking:g.input.tracking||null,publications});
 if(input.operation==='inspect')return describe();
 if(publications.length){const existing=publications[0];if((existing.url||'')!==(input.url||'')||existing.posted_at!==input.posted_at)fault(409,'이미 다른 게시 기록이 있어요. 기존 기록을 확인해 주세요.');return {...describe(),publication:existing};}
 const publication=await recordContentPublication(db,g,{
  version_id:g.current_version_id,url:input.url||'',posted_at:input.posted_at,confirmed:true,idempotency_key:'kakao-post-'+input.job_id,
 },{allowUnknownUrl:true});
 return {...describe(),publication};
}
