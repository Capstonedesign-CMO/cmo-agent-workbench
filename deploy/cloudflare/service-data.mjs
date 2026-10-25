import {fault,now,hash} from './core.mjs';
import {comparisons,Feedback} from './lifecycle.mjs';
import {encoded} from './storage.mjs';
export const SERVICE_GROUPS={source:['stores','api_connections','products','snapshots','product_snapshots','metric_observations','ad_product_links','store_planning','store_planning_versions'],input:['tasks','seller_conditions','operation_events','question_sets','question_answers','contexts','context_cases','domain_documents','policy_versions','runtime_links'],generation:['product_visual_runs','content_generations','generations','generation_attempts','proposals','content_versions'],execution:['decisions','decision_targets','executions','execution_verifications','publications'],performance:['tracking_links','tracking_daily','tracking_dedup','channel_observations','performance_reviews','metric_comparisons','cases'],evaluation:['eval_cases','eval_runs','eval_results']};
export const SERVICE_NAMES=Object.values(SERVICE_GROUPS).flat();
const sid='imwood',object=x=>!!x&&typeof x==='object'&&!Array.isArray(x),date=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const day=t=>new Date(t).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
function keys(body,allowed){if(!object(body)||Object.keys(body).some(k=>!allowed.includes(k)))fault(422,'요청 필드를 확인하세요');}
const decode=row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,k.endsWith('_json')&&v!=null?JSON.parse(v):v]));
export async function serviceProfile(db){const rows=await db.rows('SELECT * FROM stores WHERE store_id=?',sid);return decode(rows[0]);}
export async function serviceTrace(db,kind,id){
 if(!['context','generation','content'].includes(kind))fault(422,'context / generation / content를 선택하세요');
 const links=await db.rows('SELECT * FROM runtime_links WHERE record_kind=? AND record_id=?',kind,id);if(!links.length)fault(404,'연결된 기록이 없습니다');
 const link=links[0],task=(await db.rows('SELECT * FROM tasks WHERE task_id=?',link.task_id))[0];
 const context=link.context_id?await db.body('contexts',link.context_id):null;
 const generations=(await db.rows('SELECT id,body FROM generations WHERE id IN (SELECT generation_id FROM runtime_links WHERE task_id=? AND generation_id IS NOT NULL)',link.task_id)).map(r=>JSON.parse(r.body));
 const ids=generations.map(g=>g.generation_id||g.id), placeholders=ids.map(()=>'?').join(',')||'NULL';
 const decisions=(await db.rows(`SELECT body FROM decisions WHERE generation_id IN (${placeholders})`,...ids)).map(r=>JSON.parse(r.body));
 const e=(await db.rows(`SELECT body FROM executions WHERE decision_id IN (SELECT id FROM decisions WHERE generation_id IN (${placeholders}))`,...ids)).map(r=>JSON.parse(r.body));
 const eids=e.map(x=>x.id),p=eids.map(()=>'?').join(',')||'NULL';
 return {link,task:decode(task),context,conditions:link.condition_id?(await db.rows('SELECT * FROM seller_conditions WHERE condition_id=?',link.condition_id)).map(decode):[],questions:link.context_id?(await db.rows('SELECT * FROM question_sets WHERE context_id=?',link.context_id)).map(decode):[],generations,proposals:(await db.rows(`SELECT * FROM proposals WHERE generation_id IN (${placeholders})`,...ids)).map(decode),content_versions:(await db.rows(`SELECT * FROM content_versions WHERE generation_id IN (${placeholders})`,...ids)).map(decode),decisions,executions:e,tracking_links:await db.rows(`SELECT * FROM tracking_links WHERE publication_id IN (SELECT publication_id FROM publications WHERE execution_id IN (${p}))`,...eids),publications:await db.rows(`SELECT * FROM publications WHERE execution_id IN (${p})`,...eids),reviews:(await db.rows(`SELECT body FROM performance_reviews WHERE execution_id IN (${p})`,...eids)).map(r=>JSON.parse(r.body)),reused_cases:link.context_id?(await db.rows('SELECT * FROM context_cases WHERE context_id=?',link.context_id)).map(decode):[]};
}
export async function recordChannelObservation(db,id,b){
 keys(b,['metric_code','value','start','end','basis','evidence','idempotency_key']);
 if(!['views','clicks','reactions'].includes(b.metric_code)||typeof b.value!=='string'||!/^\d{1,18}$/.test(b.value)||!date(b.start)||!date(b.end)||b.start>b.end||b.end>day(now())||!['period','cumulative'].includes(b.basis)||typeof b.evidence!=='string'||!b.evidence.trim()||b.evidence.length>2000||typeof b.idempotency_key!=='string'||!/^[\w-]{8,100}$/.test(b.idempotency_key))fault(422,'기간·반응 수·출처를 확인하세요. 미확보 값은 입력하지 않습니다');
 const pub=(await db.rows('SELECT * FROM publications WHERE publication_id=?',id))[0];if(!pub)fault(404,'게시 기록이 없습니다');if(b.start<day(pub.published_at))fault(422,'게시 전에 발생한 반응으로 기록할 수 없습니다');
 const oid='cobs_'+await hash({id,...b},32),unit=b.metric_code==='reactions'?'건':'회';
 const row={channel_observation_id:oid,publication_id:id,metric_code:b.metric_code,value:b.value,unit,window_json:JSON.stringify({start:b.start,end:b.end,basis:b.basis}),source:'seller',collected_at:now(),evidence:b.evidence.trim(),idempotency_key:b.idempotency_key};
 const prior=(await db.rows('SELECT * FROM channel_observations WHERE idempotency_key=?',b.idempotency_key))[0];if(prior){if(prior.channel_observation_id!==oid)fault(409,'동일 요청 키로 다른 반응을 저장할 수 없습니다');return decode(prior);}
 await db.run('INSERT INTO channel_observations VALUES (?,?,?,?,?,?,?,?,?,?)',...Object.values(row));return decode(row);
}
export async function compareChannelObservations(db,id,b){
 keys(b,['baseline_id','followup_id','note','idempotency_key']);if(typeof b.note!=='string'||b.note.length>2000||typeof b.idempotency_key!=='string'||!/^[\w-]{8,100}$/.test(b.idempotency_key))fault(422,'검토 메모와 요청 키를 확인하세요');
 const rows=await db.rows('SELECT * FROM channel_observations WHERE channel_observation_id IN (?,?)',b.baseline_id,b.followup_id);const a=rows.find(r=>r.channel_observation_id===b.baseline_id),z=rows.find(r=>r.channel_observation_id===b.followup_id);
 if(!a||!z||a.publication_id!==id||z.publication_id!==id||a.metric_code!==z.metric_code||a.unit!==z.unit||a.source!==z.source)fault(422,'같은 게시물·지표·단위의 두 관측을 선택하세요');
 const w=JSON.parse(a.window_json),v=JSON.parse(z.window_json);if(w.basis!=='period'||v.basis!=='period'||w.end>=v.start||Date.parse(w.end)-Date.parse(w.start)!==Date.parse(v.end)-Date.parse(v.start))fault(422,'중복 없는 동일 길이의 기간별 관측만 비교할 수 있습니다. 누적 반응은 직접 비교하지 않습니다');
 const pub=(await db.rows('SELECT * FROM publications WHERE publication_id=?',id))[0],e=await new Feedback(db).get('executions',pub.execution_id),key='channel_'+a.metric_code;
 const r={id:'perf_'+await hash({id,...b},32),execution_id:e.id,store_id:e.store_id,product_id:e.product_id,created_at:now(),status:'observed',outcome_type:'observational',comparison_kind:'post_publication_windows',attribution:'동일 게시물의 기간별 반응 변화; 게시 전후 효과나 주문 기여도를 뜻하지 않음',source:a.source==='tracking_link'?'tracking_link':'seller_reported',publication_id:id,before_start:w.start,before_end:w.end,after_start:v.start,after_end:v.end,metrics:[{key,previous:a.value,recent:z.value}],comparison:comparisons([{key,previous:a.value,recent:z.value}]),evidence_refs:[a.channel_observation_id,z.channel_observation_id],evidence:a.evidence+' / '+z.evidence,concurrent_changes:[],note:b.note,request:b,idempotency_key:b.idempotency_key};
 return new Feedback(db).insert('performance_reviews',r,['execution_id','idempotency_key']);
}
export async function verifyApiExecution(db,id,b){
 keys(b,['snapshot_id','revision','field','idempotency_key']);if(!['price','detail_text'].includes(b.field)||typeof b.idempotency_key!=='string'||!/^\w[\w-]{7,99}$/.test(b.idempotency_key))fault(422,'가격 또는 상세 문구와 요청 키를 선택하세요');
 const feedback=new Feedback(db),e=await feedback.get('executions',id);if(e.store_id!==sid||e.state!=='executed'||e.revision!==b.revision)fault(409,'실제 실행 날짜와 최신 실행 기록이 필요합니다');
 const rows=await db.rows('SELECT p.facts_json,s.collected_at FROM product_snapshots p JOIN snapshots s ON s.snapshot_id=p.snapshot_id WHERE p.snapshot_id=? AND p.store_id=? AND p.product_id=?',b.snapshot_id,e.store_id,e.product_id);
 if(!rows.length||!rows[0].collected_at||Date.parse(rows[0].collected_at)<=Date.parse(e.executed_at))fault(409,'실행 이후에 수집한 해당 상품의 스냅샷을 선택하세요');
 const facts=JSON.parse(rows[0].facts_json),expected=b.field==='price'?e.proposal.parameters?.price_won:e.proposal.execution_plan?.replacement_text;
 if(expected==null||expected==='')fault(409,'제안에 확정된 변경값이 없어 API로 대조할 수 없습니다. 판매자 확인을 사용하세요');
 const actual=facts[b.field],matched=b.field==='price'?String(actual)===String(expected):typeof actual==='string'&&actual.includes(expected),inconclusive=actual==null||(b.field==='detail_text'&&facts.detail_text_status==='truncated'&&!matched);
 const r={id:'ver_'+await hash({id,...b},32),execution_id:id,store_id:e.store_id,product_id:e.product_id,created_at:now(),method:'api_comparison',result:matched?'confirmed':'unconfirmed',api_result:matched?'matched':inconclusive?'inconclusive':'mismatched',confirmed:matched,evidence:'제안 변경값과 실행 후 API 상품 사실 대조 · '+b.snapshot_id+' · '+b.field,snapshot_id:b.snapshot_id,field:b.field,expected:String(expected),actual:actual??null,request:b,idempotency_key:b.idempotency_key};return feedback.insert('execution_verifications',r,['execution_id','idempotency_key']);
}
export async function serviceRoute(db,path,method,b,q){
 if(path[1]==='profile'){
  if(method==='GET')return serviceProfile(db);
  if(method==='POST'){
   keys(b,['name','store_url','brand_profile','expected_updated_at']);
   if(typeof b.name!=='string'||!b.name.trim()||b.name.length>100||!object(b.brand_profile)||Object.keys(b.brand_profile).some(k=>!['description','tone','avoid_expressions'].includes(k))||Object.values(b.brand_profile).some(v=>typeof v!=='string'||v.length>3000))fault(422,'가게 이름·확인한 소개·말투·피할 표현을 입력하세요');
   if(b.store_url){try{const u=new URL(b.store_url);if(u.protocol!=='https:'||u.username||u.password)throw Error();}catch{fault(422,'가게 주소는 https 주소로 입력하세요');}}
   const r=await db.run('UPDATE stores SET name=?,store_url=?,brand_profile_json=?,updated_at=? WHERE store_id=? AND updated_at IS ?',b.name.trim(),b.store_url||null,encoded(b.brand_profile),now(),sid,b.expected_updated_at??null);if(r.meta.changes!==1)fault(409,'가게 정보가 변경됐습니다. 다시 불러오세요');return serviceProfile(db);
  }
 }
 if(path[1]==='executions'&&path[3]==='verify-api'&&method==='POST')return verifyApiExecution(db,path[2],b);
 if(path[1]==='connections'&&method==='GET')return {items:await db.rows('SELECT * FROM api_connections WHERE store_id=?',sid),note:'최근 수집 상태이며 키 원문·네이버 계정 인증 정보는 포함하지 않습니다'};
 if(path[1]==='trace'&&method==='GET')return serviceTrace(db,path[2],path[3]);
 if(path[1]==='records'&&method==='GET'){
  const table=path[2];if(table==='tracking_dedup')return {table,items:[],limit:0,note:'반복 요청 제거용 임시 해시는 조회하지 않습니다'};if(!SERVICE_NAMES.includes(table))fault(404,'서비스 ERD의 테이블을 선택하세요');
  const cols=await db.rows(`PRAGMA table_info(${table})`),where=cols.some(c=>c.name==='store_id')?' WHERE store_id=?':'';
  return {table,items:(await db.rows(`SELECT * FROM ${table}${where} ORDER BY rowid DESC LIMIT 30`,...(where?[sid]:[]))).map(decode),limit:30};
 }
 if(path[1]==='publications'){
  if(path.length===2&&method==='GET')return {items:await db.rows('SELECT p.*,g.product_id,g.store_id FROM publications p JOIN content_versions v ON v.content_version_id=p.content_version_id JOIN content_generations g ON g.id=v.generation_id WHERE g.store_id=? ORDER BY p.rowid DESC LIMIT 100',sid)};
  if(path[3]==='observations'){if(method==='POST')return recordChannelObservation(db,path[2],b);if(method==='GET')return {items:(await db.rows('SELECT * FROM channel_observations WHERE publication_id=? ORDER BY rowid DESC',path[2])).map(decode)};}
  if(path[3]==='compare'&&method==='POST')return compareChannelObservations(db,path[2],b);
 }
 if(path[1]==='eval-cases'&&method==='POST'){
  keys(b,['eval_case_id','context_id','dataset_version','split','expected_checks']);if(typeof b.eval_case_id!=='string'||!/^ec_[\w-]{1,100}$/.test(b.eval_case_id)||typeof b.dataset_version!=='string'||!b.dataset_version||b.dataset_version.length>100||!['train','validation','test'].includes(b.split)||!object(b.expected_checks)||Object.keys(b.expected_checks).some(k=>!['numeric_truth','required_conditions','required_questions','acceptable_actions','forbidden_actions','annotation_status'].includes(k))||b.expected_checks.annotation_status!=='human_reviewed'||!object(b.expected_checks.numeric_truth)||['required_conditions','required_questions','acceptable_actions','forbidden_actions'].some(k=>!Array.isArray(b.expected_checks[k])||b.expected_checks[k].some(x=>typeof x!=='string')))fault(422,'정답 수치·필수 조건·허용 및 금지 대응을 사람이 확인한 사례로 입력하세요');
  if(!await db.body('contexts',b.context_id))fault(404,'평가에 고정할 Context가 없습니다');
  const truth=b.expected_checks.numeric_truth;for(const [ptr,val] of Object.entries(truth)){const c=await db.body('contexts',b.context_id),source=ptr.split('/').slice(1).reduce((a,k)=>a?.[k],c);if(source==null||!/^[-+]?\d+(?:\.\d+)?$/.test(String(source))||String(source)!==String(val))fault(422,'정답 수치는 고정 Context의 수치와 대조해야 합니다: '+ptr);}
  await db.run('INSERT INTO eval_cases VALUES (?,?,?,?,?) ON CONFLICT(eval_case_id) DO UPDATE SET expected_checks_json=excluded.expected_checks_json WHERE eval_cases.context_id=excluded.context_id AND eval_cases.dataset_version=excluded.dataset_version AND eval_cases.split=excluded.split',b.eval_case_id,b.context_id,b.dataset_version,b.split,encoded(b.expected_checks));const saved=(await db.rows('SELECT * FROM eval_cases WHERE eval_case_id=?',b.eval_case_id))[0];if(saved.context_id!==b.context_id||saved.dataset_version!==b.dataset_version||saved.split!==b.split)fault(409,'같은 평가 ID의 입력·데이터셋·분할은 변경할 수 없습니다');return {eval_case_id:b.eval_case_id};
 }
 fault(404,'서비스 데이터 경로를 찾을 수 없습니다');
}

export async function recordTrackingComparison(db,item,b){
 const rows=[];
 for(const [side,start,end,value] of [['before',item.period.before_start,item.period.before_end,item.metric.previous],['after',item.period.after_start,item.period.after_end,item.metric.recent]]){
  const id='cobs_'+await hash({link:item.link_id,start,end,version:'redirect-1'},32),key='tracking-'+item.link_id+'-'+side;
  await db.run('INSERT OR IGNORE INTO channel_observations VALUES (?,?,?,?,?,?,?,?,?,?)',id,item.publication_id,'clicks',value,'회',JSON.stringify({start,end,basis:'period'}),'tracking_link',now(),'자체 추적 링크 '+item.link_id+' · 알려진 봇·게시 전·30분 반복 제외 · 방문자 및 구매 기여도 아님',key);
  rows.push(id);
 }
 const feedback=new Feedback(db),r=await compareChannelObservations(db,item.publication_id,{baseline_id:rows[0],followup_id:rows[1],note:b.note,idempotency_key:b.idempotency_key});
 const c=await feedback.review(r.id,{reviewed:true,note:b.note||'동일 게시물의 두 기간 링크 클릭을 확인했습니다. 주문 기여도는 확인하지 않았습니다.'});
 return {review:r,case:c};
}
