import {clone, fault, now} from './core.mjs';
import {encoded} from './storage.mjs';
import {collectorContext, collectorObservations} from './generated/validators.mjs';
import {validateSource} from './marketing.mjs';
import {applyData, applyPolicy, rank} from './domain-settings.mjs';
import {marketingWeight} from './marketing.mjs';
import {currentPlanning, planCatalog} from './store-planning.mjs';
import {validCustomerMetadata,ingestCustomerBatch,customerCommitCheck} from './customers.mjs';

const storeId = 'imwood';
const idOK = id => /^sync_[a-f0-9]{24}$/.test(id || '');
const dateOK = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d;
const fail = () => fault(422, '수집 스냅샷의 연결값·자료 규격을 확인하세요');
// Backward-compatible metadata extension. Never accept arbitrary creative/API fields.
function validAdInventory(a, products) {
  const required=['ad_id','adgroup_id','candidate_product_ids','landing_urls','name','status','type'];
  if(!a||required.some(k=>!Object.hasOwn(a,k))||Object.keys(a).some(k=>!required.includes(k)&&k!=='product_link')||
     typeof a.ad_id!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(a.ad_id)||
     ['adgroup_id','name','status','type'].some(k=>typeof a[k]!=='string'||a[k].length>500)||
     !Array.isArray(a.candidate_product_ids)||a.candidate_product_ids.some(p=>!products.includes(p))||
     !Array.isArray(a.landing_urls)||a.landing_urls.length>2||a.landing_urls.some(u=>{
       if(typeof u!=='string'||u.length>2000)return true;
       try{const v=new URL(u);return !['http:','https:'].includes(v.protocol)||!!(v.username||v.password||v.search||v.hash)}catch{return true}
     }))return false;
  const l=a.product_link;
  return l===undefined||(l&&Object.keys(l).sort().join()==='ad_id,evidence,product_id,valid_from,valid_to,verification'&&
    l.ad_id===a.ad_id&&a.candidate_product_ids.length===1&&a.candidate_product_ids[0]===l.product_id&&products.includes(l.product_id)&&
    dateOK(l.valid_from)&&dateOK(l.valid_to)&&l.valid_from<=l.valid_to&&['verified','current_only'].includes(l.verification)&&
    typeof l.evidence==='string'&&l.evidence.trim().length>0&&l.evidence.length<=1000);
}
async function snapshot(db, id) {
  const rows = await db.rows('SELECT status,body FROM collector_snapshots WHERE id=?',id);
  if(!rows.length) fault(404,'수집 스냅샷을 찾을 수 없습니다');
  return {...JSON.parse(rows[0].body), status:rows[0].status};
}
export async function currentCapture(db) {
  const rows=await db.rows('SELECT s.body FROM collector_active a JOIN collector_snapshots s ON s.id=a.snapshot_id WHERE a.store_id=?',storeId);
  return rows.length ? JSON.parse(rows[0].body) : null;
}
export async function captureProduct(db, meta, pid) {
  const rows=await db.rows('SELECT body FROM collector_products WHERE snapshot_id=? AND product_id=?',meta.id,pid);
  if(!rows.length)fault(404,'최신 수집 자료에 없는 상품입니다');
  return JSON.parse(rows[0].body);
}
export async function syncRoute(db, path, method, body) {
  if(path.length===2 && path[1]==='status' && method==='GET') {
    const active=await currentCapture(db);
    return {connected:!!active,active};
  }
  if(path[1]!=='snapshots' || method!=='POST')fault(404,'수집 연결 경로를 찾을 수 없습니다');
  if(path.length===2) {
    if(!body || !idOK(body.id) || body.store_id!==storeId || !/^snap_[a-f0-9]{24}$/.test(body.snapshot_id||'') ||
       !Number.isFinite(Date.parse(body.collected_at)) || !dateOK(body.as_of) || !dateOK(body.start) || !dateOK(body.end) ||
       body.start>body.end || body.end>=body.as_of || !Array.isArray(body.product_ids) || !body.product_ids.length || body.product_ids.length>1000 ||
       body.product_ids.some(p=>typeof p!=='string'||!/^\d{1,30}$/.test(p)) || new Set(body.product_ids).size!==body.product_ids.length)fail();
    if(Object.keys(body).some(k=>!['id','store_id','snapshot_id','collected_at','as_of','start','end','product_ids','ad_inventory','mapping_revision','customer_linkage'].includes(k)))fail();
    if(body.customer_linkage!==undefined&&!validCustomerMetadata(body.customer_linkage,body))fail();
    if(body.mapping_revision!==undefined&&(!Number.isInteger(body.mapping_revision)||body.mapping_revision<0))fail();
    if(body.ad_inventory!==undefined&&(!Array.isArray(body.ad_inventory)||body.ad_inventory.length>5000||body.ad_inventory.some(a=>!validAdInventory(a,body.product_ids))))fail();
    const text=encoded(body);
    await db.run("INSERT OR IGNORE INTO collector_snapshots(id,status,body) VALUES (?,'uploading',?)",body.id,text);
    const prior=await snapshot(db,body.id);delete prior.status;
    if(encoded(prior)!==text)fault(409,'같은 수집 ID에 다른 자료를 덮어쓸 수 없습니다');
    return {id:body.id,status:'accepted'};
  }
  const id=path[2];if(!idOK(id))fail();
  const meta=await snapshot(db,id);
  if(meta.status==='uploading'&&['products','customers'].includes(path[3])){
    const active=await currentCapture(db);
    if(active&&Date.parse(active.collected_at)>=Date.parse(meta.collected_at))fault(409,'게시본보다 오래된 수집 자료는 이어서 업로드할 수 없습니다');
  }
  if(path[3]==='customers'&&path.length===5)return ingestCustomerBatch(db,meta,path[4],body);
  if(path[3]==='products' && path.length===5) {
    const pid=path[4];
    if(!meta.product_ids.includes(pid) || !body || Object.keys(body).sort().join()!=='context,marketing_source,observations' ||
       !collectorContext(body.context) || !collectorObservations(body.observations))fail();
    const c=body.context,o=body.observations,s=body.marketing_source;
    // Customer evidence is computed from separately validated purchase rows, never supplied inside Context.
    if(c.analysis.customer_purchase!=null)fail();
    if(c.product.product_id!==pid || o.product_id!==pid || c.snapshot_id!==meta.snapshot_id || o.snapshot_id!==meta.snapshot_id ||
       c.store_id!==storeId || c.source_mode!=='capture' || o.source_mode!=='capture' || c.past_cases.length || c.operation_events.length ||
       c.periods.recent.end!==meta.end || o.period.start!==meta.start || o.period.end!==meta.end || !s || s.period_end!==meta.end ||
       !Array.isArray(s.daily) || s.daily.length>366 || !Array.isArray(s.periods) || s.periods.length ||
       !Array.isArray(s.evidence_refs) || s.evidence_refs.some(e=>!c.evidence.some(x=>x.evidence_id===e)) ||
       s.daily.some(r=>!dateOK(r.date)||r.date<meta.start||r.date>meta.end))fail();
    validateSource(s);
    const serialized=encoded(body);
    const prior=await db.rows('SELECT body FROM collector_products WHERE snapshot_id=? AND product_id=?',id,pid);
    if(prior.length) {
      if(prior[0].body!==serialized)fault(409,'이미 업로드한 상품 자료는 변경할 수 없습니다');
      return {product_id:pid,status:'accepted'};
    }
    if(meta.status!=='uploading')fault(409,'게시된 스냅샷은 변경할 수 없습니다');
    await db.run('INSERT OR IGNORE INTO collector_products(snapshot_id,product_id,body) VALUES (?,?,?)',id,pid,serialized);
    const saved=await captureProduct(db,meta,pid);
    if(encoded(saved)!==serialized)fault(409,'동시 업로드 자료가 다릅니다');
    return {product_id:pid,status:'accepted'};
  }
  if(path[3]==='commit' && path.length===4) {
    const n=(await db.rows('SELECT COUNT(*) AS n FROM collector_products WHERE snapshot_id=?',id))[0].n;
    if(n!==meta.product_ids.length)fault(409,'모든 상품 자료가 도착하기 전에는 전환하지 않습니다');
    await customerCommitCheck(db,meta);
    const active=await currentCapture(db);
    if(active && active.id!==id && Date.parse(active.collected_at)>=Date.parse(meta.collected_at))fault(409,'더 최신 수집본이 이미 게시되었습니다');
    const prior=active?.id||'';
    const result=await db.db.batch([
      db.stmt("UPDATE collector_snapshots SET status='published' WHERE id=?",id),
      db.stmt('INSERT INTO collector_active(store_id,snapshot_id) VALUES (?,?) ON CONFLICT(store_id) DO UPDATE SET snapshot_id=excluded.snapshot_id WHERE collector_active.snapshot_id=?',storeId,id,prior),
    ]);
    if(result[1].meta.changes!==1)fault(409,'다른 수집본이 먼저 게시되었습니다');
    return {status:'published',snapshot_id:meta.snapshot_id,product_count:n,published_at:now()};
  }
  fault(404,'수집 연결 경로를 찾을 수 없습니다');
}
export function capturedData(original, record, active) {
  const pid=record.context.product.product_id;
  return applyData({...original,as_of:new Date(Date.parse(record.context.periods.recent.end)+86400000).toISOString().slice(0,10),contexts:{[pid]:record.context},marketing_sources:{[pid]:record.marketing_source}},active);
}
export async function captureCatalog(db, meta, original, active) {
  // Read only the fields used in catalog ranking. Detailed text, metric explanations and
  // advertising observations stay in the product record until that product is selected.
  const records=(await db.rows(`SELECT json_object(
    'context',json_object('product',json_object(
      'product_id',product_id,'name',json_extract(body,'$.context.product.name'),
      'price',json_extract(body,'$.context.product.price'),'sale_status',json_extract(body,'$.context.product.sale_status'),
      'representative_image_url',json_extract(body,'$.context.product.representative_image_url')),
      'periods',json_extract(body,'$.context.periods'),
      'analysis',json_object('orders',json_object(
        'initial_quantity',json_extract(body,'$.context.analysis.orders.initial_quantity'),
        'initial_payment_amount',json_extract(body,'$.context.analysis.orders.initial_payment_amount'),
        'large_order',json_extract(body,'$.context.analysis.orders.large_order')),
        'advertising',json_remove(json_extract(body,'$.context.analysis.advertising'),'$.daily'),
        'sales_report',json_extract(body,'$.context.analysis.sales_report'),
        'signals',json_extract(body,'$.context.analysis.signals'))),
    'marketing_source',json_remove(json_extract(body,'$.marketing_source'),'$.product_detail_text'),
    'observations',json_object('order_daily',json_extract(body,'$.observations.order_daily'))
  ) AS body FROM collector_products WHERE snapshot_id=?`,meta.id)).map(r=>JSON.parse(r.body));
  const data={contexts:Object.fromEntries(records.map(r=>[r.context.product.product_id,applyPolicy(r.context,active.policy,active.policy_digest,r.marketing_source,{catalogOnly:true})]))};
  const scores=new Map(rank(data.contexts,active.policy).map(r=>[r.product_id,r.score]));
  const items=records.map(r=>{
    const c=data.contexts[r.context.product.product_id],p=c.product;
    return {product_id:p.product_id,product_ref:'N'+p.product_id,name:p.name,price:p.price,sale_status:p.sale_status,image_url:p.representative_image_url,
      score:scores.get(p.product_id)||0,signals:c.analysis.signals,signal_weights:Object.fromEntries(c.analysis.signals.map(s=>[s.code,Number(active.policy.ranking_weights[s.code]||0)+marketingWeight(s.code,active.policy)])),metrics:{paid_quantity:c.analysis.orders.initial_quantity,payment_amount:c.analysis.orders.initial_payment_amount,ad_clicks:c.analysis.advertising.metrics?.clicks},
      weeks:r.observations.order_daily.map(d=>({week:d.date,units:d.status==='complete'?Number(d.initial_quantity):null}))};
  }).sort((a,b)=>b.score-a.score||a.product_id.localeCompare(b.product_id));
  const first=records[0]?.context;
  const catalog={store_id:storeId,name:'아임우드',source_mode:'capture',snapshot_id:meta.snapshot_id,product_snapshot_at:meta.collected_at,sales_period_end:meta.end,
    collection_start:meta.start,previous:first?.periods.previous,recent:first?.periods.recent,policy_version:active.policy.version,policy_digest:active.policy_digest,
    ranking_basis:'실제 API 수집 자료에 현재 도메인 기준을 적용한 확인 우선순위입니다. 원인·대응 효과를 확정하는 점수는 아닙니다.',items};
  return planCatalog(catalog,data.contexts,await currentPlanning(db),meta);
}
