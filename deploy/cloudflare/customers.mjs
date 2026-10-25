import {purchaseAssociations,associationDecision} from './purchase-associations.mjs';
import {fault,clone} from './core.mjs';
import {encoded} from './storage.mjs';
const VERSION='customer-purchases-1.0.0';
const statuses=['linked','missing_number','masked_number','invalid_number','not_collected','missing_order_id','conflicting_order'];
const dateOK=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const ref=(v,prefix)=>typeof v==='string'&&new RegExp('^'+prefix+'_[a-f0-9]{64}$').test(v);
const integer=n=>Number.isInteger(n)&&n>=0;
const value=v=>v===null||(typeof v==='string'&&/^\d{1,24}(?:\.0{1,6})?$/.test(v));
const big=v=>BigInt(v.split('.')[0]);
const error=()=>fault(422,'고객 구매 이력 규격을 확인하세요. 원본 고객 정보는 받지 않습니다.');
export function validCustomerMetadata(m,meta){
 return m&&Object.keys(m).sort().join()==='batch_count,coverage_days,key_version,row_count,source_field,version'&&m.version===VERSION&&m.source_field==='ordererNo'&&typeof m.key_version==='string'&&/^[A-Za-z0-9_-]{1,30}$/.test(m.key_version)&&integer(m.row_count)&&m.row_count<=250000&&integer(m.batch_count)&&m.batch_count===Math.ceil(m.row_count/250)&&Array.isArray(m.coverage_days)&&m.coverage_days.length<=366&&new Set(m.coverage_days).size===m.coverage_days.length&&m.coverage_days.every(d=>dateOK(d)&&d>=meta.start&&d<=meta.end);
}
export async function ingestCustomerBatch(db,meta,index,body){
 const m=meta.customer_linkage;
 if(!m||!/^(0|[1-9]\d*)$/.test(index)||Number(index)>=m.batch_count||!body||Object.keys(body).join()!=='rows'||!Array.isArray(body.rows)||body.rows.length!==Math.min(250,m.row_count-Number(index)*250))error();
 const seen=new Set();
 for(const r of body.rows){
  if(!r||Object.keys(r).sort().join()!=='customer_ref,initial_payment_amount,initial_quantity,line_ref,link_status,order_ref,payment_date,product_id,remaining_payment_amount,remaining_quantity'||!ref(r.line_ref,'line')||seen.has(r.line_ref)||!statuses.includes(r.link_status)||!meta.product_ids.includes(r.product_id)||!m.coverage_days.includes(r.payment_date)||![r.initial_quantity,r.remaining_quantity,r.initial_payment_amount,r.remaining_payment_amount].every(value))error();
  seen.add(r.line_ref);
  if(r.order_ref!==null&&!ref(r.order_ref,'ord'))error();
  if(r.link_status==='linked'?(!ref(r.customer_ref,'cust')||!r.order_ref):r.customer_ref!==null)error();
  if(r.initial_quantity!==null&&r.remaining_quantity!==null&&big(r.remaining_quantity)>big(r.initial_quantity))error();
  if(r.initial_payment_amount!==null&&r.remaining_payment_amount!==null&&big(r.remaining_payment_amount)>big(r.initial_payment_amount))error();
 }
 const serialized=encoded(body),prior=await db.rows('SELECT body FROM collector_customer_batches WHERE snapshot_id=? AND batch_index=?',meta.id,Number(index));
 if(prior.length){if(prior[0].body!==serialized)fault(409,'같은 고객 구매 이력 묶음을 변경할 수 없습니다');return {status:'accepted',batch_index:Number(index)};}
 if(meta.status!=='uploading')fault(409,'게시된 고객 구매 이력은 변경할 수 없습니다');
 const rowsJSON=JSON.stringify(body.rows);
 // D1 permits 100 bound parameters and 50 queries per free-tier invocation.
 // JSON projection keeps a 250-row upload at two bindings and two atomic writes.
 const conflicts=await db.rows("SELECT line_ref FROM customer_purchases WHERE snapshot_id=? AND line_ref IN (SELECT json_extract(value,'$.line_ref') FROM json_each(?))",meta.id,rowsJSON);
 if(conflicts.length)fault(409,'고객 구매 이력 묶음 사이에 중복 주문이 있습니다');
 // D1 batch is atomic: retry never exposes a partial set of purchase rows.
 await db.db.batch([db.stmt("INSERT INTO customer_purchases(snapshot_id,line_ref,customer_ref,order_ref,product_id,payment_date,body) SELECT ?,json_extract(value,'$.line_ref'),json_extract(value,'$.customer_ref'),json_extract(value,'$.order_ref'),json_extract(value,'$.product_id'),json_extract(value,'$.payment_date'),value FROM json_each(?)",meta.id,rowsJSON),db.stmt('INSERT INTO collector_customer_batches(snapshot_id,batch_index,row_count,body) VALUES (?,?,?,?)',meta.id,Number(index),body.rows.length,serialized)]);
 return {status:'accepted',batch_index:Number(index)};
}
export async function customerCommitCheck(db,meta){
 if(!meta.customer_linkage)return;
 const m=meta.customer_linkage,batches=await db.rows('SELECT batch_index,row_count FROM collector_customer_batches WHERE snapshot_id=? ORDER BY batch_index',meta.id);
 const count=(await db.rows('SELECT COUNT(*) AS n FROM customer_purchases WHERE snapshot_id=?',meta.id))[0].n;
 if(batches.length!==m.batch_count||batches.some((b,i)=>b.batch_index!==i)||count!==m.row_count)fault(409,'고객 구매 이력이 모두 도착하기 전에는 수집본을 전환하지 않습니다');
 const inconsistent=await db.rows('SELECT order_ref FROM customer_purchases WHERE snapshot_id=? AND customer_ref IS NOT NULL GROUP BY order_ref HAVING COUNT(DISTINCT customer_ref)>1 LIMIT 1',meta.id);
 if(inconsistent.length)fault(409,'한 주문에 서로 다른 고객 연결값이 있습니다');
 const dates=await db.rows('SELECT order_ref FROM customer_purchases WHERE snapshot_id=? AND order_ref IS NOT NULL GROUP BY order_ref HAVING COUNT(DISTINCT payment_date)>1 LIMIT 1',meta.id);
 if(dates.length)fault(409,'한 결제 주문의 날짜가 서로 다릅니다');
}
const total=(rows,field)=>rows.every(r=>r[field]!==null)?String(rows.reduce((s,r)=>s+big(r[field]),0n)):null;
export function summarizePurchases(rows,meta,pid=null,includeProfiles=false,names={}){
 const m=meta?.customer_linkage,period={start:meta?.start??null,end:meta?.end??null};
 if(!m)return {status:'not_collected',period,source_field:'ordererNo',message:'고객 연결값을 포함한 수집본을 기다리고 있습니다.',profiles:[],groups:[],products:[]};
 const scoped=pid?rows.filter(r=>r.product_id===pid):rows;
 const bycustomer=new Map();
 for(const r of scoped){if(r.link_status!=='linked')continue;const group=bycustomer.get(r.customer_ref)||[];group.push(r);bycustomer.set(r.customer_ref,group);}
 const expectedDays=Math.round((Date.parse(meta.end)-Date.parse(meta.start))/86400000)+1;
 const aggregate=list=>({initial_quantity:total(list,'initial_quantity'),initial_payment_amount:total(list,'initial_payment_amount'),remaining_quantity:total(list,'remaining_quantity'),remaining_payment_amount:total(list,'remaining_payment_amount')});
 const profiles=[...bycustomer].map(([customer_ref,list])=>{const orders=new Set(list.map(r=>r.order_ref)),dates=list.map(r=>r.payment_date).sort();return {customer_ref,order_count:orders.size,product_count:new Set(list.map(r=>r.product_id)).size,first_payment_date:dates[0],last_payment_date:dates.at(-1),group:orders.size>=2?'repeat_in_period':'single_in_period',...aggregate(list),products:[...new Set(list.map(r=>r.product_id))].map(product_id=>({product_id,name:names[product_id]||product_id,...aggregate(list.filter(r=>r.product_id===product_id))}))};});
 profiles.sort((a,b)=>b.order_count-a.order_count||a.customer_ref.localeCompare(b.customer_ref));
 const linked=scoped.filter(r=>r.link_status==='linked'),reasons={};for(const r of scoped.filter(r=>r.link_status!=='linked'))reasons[r.link_status]=(reasons[r.link_status]||0)+1;
 const repeat=profiles.filter(p=>p.group==='repeat_in_period').length;
 const metrics={};
 const metric=(key,label,unit,recent)=>{metrics[key]={label,unit,previous:null,recent:recent===null?null:String(recent),difference:null,change_percent:null,status:recent===null?'unavailable':'complete',evidence_refs:['E_CUSTOMER_PURCHASES']};};
 metric('customer_count','수집 기간 내 연결 구매자','명',profiles.length);metric('repeat_customer_count','수집 기간 내 두 번 이상 구매자','명',repeat);metric('checkout_count','수집 기간 내 연결 주문','건',new Set(linked.map(r=>r.order_ref)).size);
 for(const [key,label,unit] of [['initial_quantity','연결 주문의 최초 수량','개'],['initial_payment_amount','연결 주문의 최초 상품 결제금액','원'],['remaining_quantity','연결 주문의 잔여 수량','개'],['remaining_payment_amount','연결 주문의 잔여 상품 결제금액','원']])metric(key,label,unit,total(linked,key));
 const groups=['single_in_period','repeat_in_period'].map(code=>{const selected=profiles.filter(p=>p.group===code),refs=new Set(selected.map(p=>p.customer_ref));return {code,label:code==='single_in_period'?'기간 내 한 번 구매':'기간 내 두 번 이상 구매',customer_count:selected.length,checkout_count:new Set(linked.filter(r=>refs.has(r.customer_ref)).map(r=>r.order_ref)).size,...aggregate(linked.filter(r=>refs.has(r.customer_ref)))};});
 return {status:m.coverage_days.length===expectedDays&&linked.length===scoped.length?'complete':'partial',period,snapshot_id:meta.snapshot_id,key_version:m.key_version,source_field:m.source_field,metrics,coverage:{expected_days:expectedDays,complete_days:m.coverage_days.length,product_order_rows:scoped.length,linked_product_order_rows:linked.length,unlinked_product_order_rows:scoped.length-linked.length,reasons},customer_count:profiles.length,repeat_customer_count:repeat,checkout_count:new Set(linked.map(r=>r.order_ref)).size,...aggregate(linked),groups,products:pid?[]:[...new Set(linked.map(r=>r.product_id))].map(product_id=>{const list=linked.filter(r=>r.product_id===product_id);return {product_id,name:names[product_id]||product_id,customer_count:new Set(list.map(r=>r.customer_ref)).size,checkout_count:new Set(list.map(r=>r.order_ref)).size,...aggregate(list)};}),profiles:includeProfiles?profiles.slice(0,100):[],profile_count:profiles.length,interpretation:'결제일 기준 수집 기간 내 최초 주문과 잔여 수량·금액. 한 주문의 여러 상품 행은 주문 한 건으로 셉니다. 두 번 이상 구매는 이 기간 안의 관측이며 평생 신규·단골 구분이 아닙니다. 이름·연령·성별·구매 목적·실제 수요는 추정하지 않습니다. 취소·반품의 영향을 확인하려면 잔여 수량·금액도 함께 봅니다.'};
}
export async function customerSummary(db,meta,pid=null,includeProfiles=false){
 if(pid&&(!meta||!meta.product_ids.includes(pid)))fault(404,'수집 목록에 없는 상품입니다');
 const rows=meta?.customer_linkage?(await db.rows('SELECT body FROM customer_purchases WHERE snapshot_id=?',meta.id)).map(r=>JSON.parse(r.body)):[];
 const products=meta?await db.rows("SELECT product_id,json_extract(body,'$.context.product.name') AS name,json_extract(body,'$.context.product.sale_status') AS sale_status,json_extract(body,'$.context.product.collected_at') AS collected_at,substr(json_extract(body,'$.context.product.detail_text'),1,300) AS detail_text_excerpt FROM collector_products WHERE snapshot_id=?",meta.id):[];
 const names=Object.fromEntries(products.map(r=>[r.product_id,r.name])),facts=Object.fromEntries(products.map(r=>[r.product_id,{sale_status:r.sale_status??null,collected_at:r.collected_at||meta.collected_at,detail_text_excerpt:r.detail_text_excerpt||null,detail_scope:'최대 삼백 글자의 일부 원문. 전체 조건이나 실제 사용 관계를 입증하지 않음',source:'collector_product_snapshot',snapshot_id:meta.snapshot_id}]));
 const summary=summarizePurchases(rows,meta,pid,includeProfiles,names);
 if(meta?.customer_linkage){
  const associations=purchaseAssociations(rows,meta,pid,names);
  for(const pair of associations.pairs){for(const product of [pair.anchor_product,pair.companion_product])product.facts=facts[product.product_id]||null;}
  const state=pid?(await db.rows('SELECT body FROM product_seller_state WHERE product_id=?',pid)).map(r=>JSON.parse(r.body))[0]:null;
  summary.associations=associationDecision(associations,state||{});
 }
 return summary;
}
export async function addCustomerContext(db,meta,record,data){
 if(!meta?.customer_linkage)return data;
 const summary=await customerSummary(db,meta,record.context.product.product_id);
 delete summary.profiles;delete summary.products;delete summary.profile_count;delete summary.key_version;
 const result=clone(data),c=result.contexts[record.context.product.product_id];
 c.analysis.customer_purchase=summary;
 c.evidence.push({evidence_id:'E_PURCHASE_ASSOCIATIONS',source:'collector_customer_snapshot:'+meta.snapshot_id,fields:['/analysis/customer_purchase/associations'],period:{...summary.period,days:summary.coverage.expected_days},collected_at:meta.collected_at,note:summary.associations.interpretation+' 상대 상품의 이름·판매 상태는 같은 수집본의 상품 자료이며 seller_confirmation은 해당 수집본과 상품 조합에 대한 판매자 답변입니다.'});
 c.evidence.push({evidence_id:'E_CUSTOMER_PURCHASES',source:'collector_customer_snapshot:'+meta.snapshot_id,fields:['/analysis/customer_purchase'],period:{...summary.period,days:summary.coverage.expected_days},collected_at:meta.collected_at,note:summary.interpretation});
 return result;
}
