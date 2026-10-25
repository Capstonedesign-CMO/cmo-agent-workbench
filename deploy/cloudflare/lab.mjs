import {advertisingSource} from './advertising-source.mjs';
import {trackingSummary} from './tracking.mjs';
import {fault, now, compareDecimal} from './core.mjs';
import {comparisons, Feedback} from './lifecycle.mjs';

const storeId = 'imwood';
const shift = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const localDay = date => new Date(date).toLocaleDateString('sv-SE', {timeZone:'Asia/Seoul'});
const uid = prefix => prefix + '_' + crypto.randomUUID().replaceAll('-', '');
const metricDefs = [
  {key:'paid_quantity', label:'최초 주문 수량', field:'initial_quantity', source:'order_daily'},
  {key:'payment_amount', label:'최초 상품주문 결제금액', field:'initial_payment_amount', source:'order_daily'},
  {key:'ad_clicks', label:'광고 클릭수', field:'clicks', source:'advertising_daily'},
  {key:'ad_cost', label:'광고비', field:'cost', source:'advertising_daily'},
];
export function labDays(value = 7) {
  const days = Number(value);
  if (![7,14,28].includes(days)) fault(422, '비교 기간은 7일, 14일, 28일 중 선택하세요');
  return days;
}
function periodSum(rows, start, days, def) {
  const dates = Array.from({length:days}, (_, i) => shift(start,i));
  const byDate = new Map(), duplicates = new Set();
  for (const row of rows || []) {if(byDate.has(row.date))duplicates.add(row.date);byDate.set(row.date,row);}
  let total = 0n;
  const missing = [];
  for (const date of dates) {
    const row = byDate.get(date), value = def.source==='order_daily' ? row?.[def.field] : row?.metrics?.[def.field];
    const text = value == null ? '' : String(value);
    if (duplicates.has(date) || row?.status !== 'complete' || !/^\d{1,18}(?:\.\d{1,6})?$/.test(text)) {missing.push(date);continue;}
    const [whole, fraction=''] = text.split('.');
    total += BigInt(whole)*1000000n + BigInt(fraction.padEnd(6,'0'));
  }
  const fraction = String(total%1000000n).padStart(6,'0').replace(/0+$/,'');
  return {value:missing.length ? null : String(total/1000000n)+(fraction?'.'+fraction:''),
    complete_days:days-missing.length, days, missing_dates:missing};
}
export function executionObservation(execution, record, meta, days=7, currentDay=localDay(now()), minimum=5) {
  if(execution.state!=='executed'||!execution.executed_at)return {status:'planned',period:null,metrics:[],next_check:null,low_volume:false};
  const applied=localDay(execution.executed_at), period={days,before_start:shift(applied,-days),before_end:shift(applied,-1),after_start:shift(applied,1),after_end:shift(applied,days)};
  const finished=period.after_end<currentDay;
  const metrics=metricDefs.map(def=>{
    const rows=record?.observations?.[def.source]||[];
    const before=periodSum(rows,period.before_start,days,def), after=periodSum(rows,period.after_start,days,def);
    const ready=finished&&before.value!==null&&after.value!==null;
    let comparison=null;
    if(ready)try{comparison=comparisons([{key:def.key,previous:before.value,recent:after.value}])[def.key];}catch{}
    return {key:def.key,label:def.label,status:comparison?'complete':'unavailable',
      previous:before.value,recent:finished?after.value:null,unit:def.key==='paid_quantity'?'개':def.key==='ad_clicks'?'회':'원',
      difference:comparison?.difference??null,change_percent:comparison?.change_percent??null,
      before_coverage:before,after_coverage:after,
      reason:comparison?null:!finished?'비교 기간이 아직 끝나지 않았어요.':!meta?'API 자료가 연결되면 확인할 수 있어요.':def.source==='advertising_daily'?'해당 기간의 상품별 광고 실적이 부족해요.':'비교 기간의 주문 자료가 부족해요.'};
  });
  const quantity=metrics[0];
  const lowVolume=quantity.status==='complete' && (compareDecimal(quantity.previous,minimum)<0 || compareDecimal(quantity.recent,minimum)<0);
  const status=!finished?'collecting':metrics.some(m=>m.status==='complete')?'ready':'insufficient';
  return {status,period,metrics,low_volume:lowVolume,minimum_quantity:minimum,
    next_check:!finished?shift(period.after_end,1):null,
    source:{type:'collector_snapshot',snapshot_id:meta?.snapshot_id??null,collected_at:meta?.collected_at??null,through:meta?.end??null},
    note:lowVolume?'주문이 적어요. 한두 건의 차이보다 조금 더 지켜보세요.':'행사·가격·광고 변경도 함께 살펴보세요.'};
}
async function scopedExecution(db,id) {
  const rows=await db.rows('SELECT body FROM executions WHERE id=? AND store_id=?',id,storeId);
  if(!rows.length)fault(404,'실행 기록을 찾을 수 없습니다');
  return JSON.parse(rows[0].body);
}
async function productRecord(db,meta,pid) {
  if(!meta?.product_ids.includes(pid))return null;
  const rows=await db.rows("SELECT json_object('product',json_object('name',json_extract(body,'$.context.product.name')),'observations',json_extract(body,'$.observations'),'ad_links',json_extract(body,'$.context.analysis.advertising.items')) AS body FROM collector_products WHERE snapshot_id=? AND product_id=?",meta.id,pid);
  return rows.length?JSON.parse(rows[0].body):null;
}
export async function labDashboard(db,meta,days=7,currentDay=localDay(now()),minimum=5) {
  const executions=(await db.rows('SELECT body FROM executions WHERE store_id=? ORDER BY rowid DESC LIMIT 100',storeId)).map(r=>JSON.parse(r.body));
  const ids=new Set(executions.map(e=>e.id));
  const feedback=new Feedback(db);
  const [verifications,reviews,cases]=await Promise.all(['execution_verifications','performance_reviews','cases'].map(t=>feedback.list(t,null,storeId)));
  const records=new Map();
  for(const pid of new Set(executions.map(e=>e.product_id).filter(Boolean)))records.set(pid,await productRecord(db,meta,pid));
  const tracking=await trackingSummary(db,storeId,null,currentDay+'T12:00:00+09:00');
  const publications=await db.rows('SELECT * FROM publications ORDER BY rowid DESC');
  const items=executions.map(e=>{
    if(e.content_version_id){const pub=publications.find(p=>p.execution_id===e.id),t=tracking.items.find(t=>t.publication_id===pub?.publication_id),rs=reviews.filter(r=>r.execution_id===e.id),latest=rs.find(r=>r.comparison_kind==='post_publication_windows');return {execution:e,product_name:records.get(e.product_id)?.product?.name||'가게 홍보',publication:pub,verification:verifications.find(v=>v.execution_id===e.id)||null,observation:{status:latest||t?.status==='ready'?'ready':t?.status==='collecting'?'collecting':'insufficient',period:null,metrics:[],next_check:t?.next_check||null,note:'게시 후 반응 기록을 비교합니다. 주문 전후 변화를 게시 효과로 연결하지 않습니다.'},overlapping_executions:[],reviews:rs,cases:cases.filter(c=>c.execution_id===e.id),kind:'content'};}

    const record=records.get(e.product_id), observation=executionObservation(e,record,meta,days,currentDay,minimum);
    const overlaps=observation.period?executions.filter(other=>other.id!==e.id&&other.product_id===e.product_id&&other.state==='executed'&&other.executed_at&&localDay(other.executed_at)>=observation.period.before_start&&localDay(other.executed_at)<=observation.period.after_end).map(other=>({id:other.id,title:other.proposal.title,date:localDay(other.executed_at)})):[];
    return {execution:e,product_name:record?.product?.name||e.product_id,
      verification:verifications.find(v=>v.execution_id===e.id)||null,
      observation,advertising_source:advertisingSource(meta,record?.ad_links||[],observation.period?{start:observation.period.before_start,end:observation.period.after_end}:null),overlapping_executions:overlaps,
      reviews:reviews.filter(r=>ids.has(r.execution_id)&&r.execution_id===e.id),
      cases:cases.filter(c=>c.execution_id===e.id)};
  });
  return {days,items,updated_at:meta?.collected_at??null,snapshot_id:meta?.snapshot_id??null,
    summary:{planned:items.filter(i=>i.observation.status==='planned').length,
      observing:items.filter(i=>['collecting','insufficient'].includes(i.observation.status)&&!i.cases.length).length,
      ready:items.filter(i=>i.observation.status==='ready'&&!i.cases.length).length,reviewed:items.filter(i=>i.cases.length).length},
    limit:100,limitation:'전후 변화만으로 이 시도의 효과를 확정하지 않습니다.'};
}
export async function saveLabReview(db,meta,id,body,minimum=5) {
  if(!body||Object.keys(body).some(k=>!['days','snapshot_id','execution_revision','confirmed','concurrent_changes','note','idempotency_key'].includes(k))||body.confirmed!==true||!Number.isInteger(body.execution_revision)||typeof body.note!=='string'||body.note.length>2000||!Array.isArray(body.concurrent_changes)||body.concurrent_changes.length>10||body.concurrent_changes.some(c=>typeof c!=='string'||!c.trim()||c.length>200)||typeof body.idempotency_key!=='string'||!/^[a-zA-Z0-9_-]{8,80}$/.test(body.idempotency_key))fault(422,'실제 적용 여부와 함께 바뀐 조건을 확인하세요');
  if(!body.concurrent_changes.length||body.concurrent_changes.some(c=>!['가격 변경','할인·행사','광고 변경','다른 변경 없음','잘 모르겠어요'].includes(c))||(body.concurrent_changes.some(c=>['다른 변경 없음','잘 모르겠어요'].includes(c))&&body.concurrent_changes.length!==1))fault(422,'함께 바뀐 조건을 선택하세요. 없음·모름은 하나만 선택하세요');
  if(!meta||body.snapshot_id!==meta.snapshot_id)fault(409,'자료가 갱신됐어요. 화면을 새로 불러온 뒤 확인해 주세요');
  const days=labDays(body.days),e=await scopedExecution(db,id);
  if(e.revision!==body.execution_revision)fault(409,'실행 내용이 변경됐어요. 다시 확인해 주세요');
  if(e.content_version_id)fault(409,'콘텐츠는 게시 반응을 기록한 뒤 해당 기간 비교를 검토하세요');
  const record=await productRecord(db,meta,e.product_id),observation=executionObservation(e,record,meta,days,localDay(now()),minimum);
  if(observation.status!=='ready')fault(409,'비교 기간의 자료가 모인 뒤 결과를 저장할 수 있어요');
  const feedback=new Feedback(db),request={...body,note:body.note.trim()||'실제 적용과 전후 변화를 확인했습니다. 함께 바뀐 조건: '+body.concurrent_changes.join(' · ')+'. 인과 효과는 확정하지 않습니다.'};
  const metrics=observation.metrics.filter(m=>m.status==='complete').map(m=>({key:m.key,previous:m.previous,recent:m.recent}));
  const overlaps=(await feedback.list('executions',e.product_id,storeId)).filter(other=>other.id!==e.id&&other.state==='executed'&&other.executed_at&&localDay(other.executed_at)>=observation.period.before_start&&localDay(other.executed_at)<=observation.period.after_end).map(other=>'같은 기간의 다른 시도: '+other.proposal.title);
  await feedback.verification(e.id,{method:'seller_confirmation',confirmed:true,evidence:'크모 실험실에서 판매자가 실제 변경 내용의 적용을 확인',idempotency_key:'lab_'+body.idempotency_key});
  const r=await feedback.insert('performance_reviews',{
    id:uid('perf'),execution_id:e.id,product_id:e.product_id,store_id:storeId,created_at:now(),status:'observed',
    outcome_type:'observational',attribution:'전후 변화 관측; 대응의 인과 효과를 확정하지 않음',
    ...observation.period,source:'collector_snapshot',snapshot_id:meta.snapshot_id,
    evidence:'네이버 API 수집 '+meta.snapshot_id+' / '+meta.collected_at+' / 같은 일수의 실행 전후 집계. 최초 주문 기준이며 취소·환불 반영 순매출과 다름.',
    metrics,comparison:comparisons(metrics),concurrent_changes:[...body.concurrent_changes,...overlaps],request,idempotency_key:body.idempotency_key,
  },['execution_id','idempotency_key']);
  const caseRecord=await feedback.review(r.id,{reviewed:true,note:request.note});
  return {performance_review:r,case:caseRecord};
}
