import {customerSummary} from './customers.mjs';
import {advertisingSource} from './advertising-source.mjs';
// Read-only summaries of a single committed snapshot. No customer/order identifiers leave this module.
const number=v=>v===null||v===undefined||v===''?null:Number.isFinite(Number(v))&&Math.abs(Number(v))<=Number.MAX_SAFE_INTEGER?Number(v):null;
const sum=values=>values.length&&values.every(v=>v!==null)&&Number.isFinite(values.reduce((a,b)=>a+b,0))&&Math.abs(values.reduce((a,b)=>a+b,0))<=Number.MAX_SAFE_INTEGER?values.reduce((a,b)=>a+b,0):null;
const share=(n,d)=>n!==null&&d>0?n/d*100:null;
const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export function dashboardFacts(catalog,records=[],customers=null){
 const items=catalog.items||[],byId=new Map(records.map(r=>[r.product_id,r]));
 const products=items.map(p=>{
  const metric=p.metrics?.payment_amount,q=p.metrics?.paid_quantity;
  const previous=number(metric?.previous),recent=number(metric?.recent);
  return {product_id:p.product_id,product_ref:p.product_ref,name:p.name,image_url:p.image_url,sale_status:p.sale_status,
   previous,recent,difference:previous!==null&&recent!==null?recent-previous:null,
   previous_quantity:number(q?.previous),recent_quantity:number(q?.recent),status:metric?.status||'unavailable'};
 });
 const total=sum(products.map(p=>p.recent)),previous=sum(products.map(p=>p.previous));
 const ranked=products.filter(p=>p.recent!==null).sort((a,b)=>b.recent-a.recent||a.product_id.localeCompare(b.product_id));
 for(const p of products)p.share_percent=share(p.recent,total);
 const completeQuantity=products.every(p=>p.recent_quantity!==null),completeAmount=products.every(p=>p.recent!==null);
 const start=catalog.collection_start||catalog.previous?.start,end=catalog.sales_period_end||catalog.recent?.end;
 const daily=[],byDay=new Map(records.map(r=>[r.product_id,new Map((r.order_daily||[]).map(d=>[d.date,d]))]));
 if(start&&end)for(let day=start;day<=end&&daily.length<366;day=shift(day,1)){
  const values=items.map(p=>byDay.get(p.product_id)?.get(day));
  const complete=values.length>0&&values.every(r=>r?.status==='complete');
  daily.push({date:day,quantity:complete?sum(values.map(r=>number(r.initial_quantity))):null,amount:complete?sum(values.map(r=>number(r.initial_payment_amount))):null});
 }
 const seenAds=new Map();
 for(const r of records)for(const link of r.advertising?.items||[])if(link.verification==='verified'&&link.valid_from<=catalog.recent.end&&link.valid_to>=catalog.recent.start){const set=seenAds.get(link.ad_id)||new Set();set.add(r.product_id);seenAds.set(link.ad_id,set);}
 const ads=products.map(p=>{
  const r=byId.get(p.product_id),a=r?.advertising,period=r?.periods?.recent;
  const periodMatches=period?.start===catalog.recent.start&&period?.end===catalog.recent.end;
  const links=(a?.items||[]).filter(l=>l.verification==='verified'&&l.valid_from<=catalog.recent.end&&l.valid_to>=catalog.recent.start);
  const shared=links.some(l=>seenAds.get(l.ad_id)?.size>1);
  const metrics=Object.fromEntries(['cost','clicks','impressions','purchase_conversions','purchase_revenue','roas_percent'].map(k=>[k,periodMatches&&links.length?number(a?.metrics?.[k]?.recent):null]));
  return {product_id:p.product_id,product_ref:p.product_ref,name:p.name,metrics,status:a?.status||'unavailable',source:r?.ad_source||null,shared_ad:shared,linked:links.length>0,period_matches:periodMatches};
 }).sort((a,b)=>(b.metrics.cost??-1)-(a.metrics.cost??-1));
 const customerData=customers?{status:customers.status,period:customers.period,coverage:customers.coverage,
  customer_count:customers.customer_count??null,repeat_customer_count:customers.repeat_customer_count??null,checkout_count:customers.checkout_count??null,
  repeat_percent:share(customers.repeat_customer_count??null,customers.customer_count),
  associations:customers.associations?{status:customers.associations.status,coverage_status:customers.associations.coverage_status,period:customers.associations.period,metrics:customers.associations.metrics,
   pairs:(customers.associations.pairs||[]).map(p=>({anchor_product:{product_id:p.anchor_product.product_id,name:p.anchor_product.name},companion_product:{product_id:p.companion_product.product_id,name:p.companion_product.name},assessment:p.assessment,metrics:p.metrics}))}:null}:null;
 return {snapshot_id:catalog.snapshot_id,updated_at:catalog.product_snapshot_at,periods:{previous:catalog.previous,recent:catalog.recent,collection:{start,end}},product_count:items.length,
  sales:{previous,recent:total,difference:previous!==null&&total!==null?total-previous:null,change_percent:previous>0&&total!==null?(total-previous)/previous*100:null,
   quantity:sum(products.map(p=>p.recent_quantity)),previous_quantity:sum(products.map(p=>p.previous_quantity)),
   active_products:completeQuantity?products.filter(p=>p.recent_quantity>0).length:null,
   zero_products:completeQuantity?products.filter(p=>p.recent_quantity===0).length:null,
   top3_share_percent:completeAmount?share(sum(ranked.slice(0,3).map(p=>p.recent)),total):null,
   amount_coverage:products.filter(p=>p.recent!==null).length,quantity_coverage:products.filter(p=>p.recent_quantity!==null).length},
  products,daily,ads,customers:customerData,
  scope_note:'현재 수집 목록의 최초 상품주문 결제금액입니다. 취소·반품을 반영한 순매출이나 이익, 광고 기여 매출과 다릅니다.'};
}
export async function storeDashboard(db,meta,catalog){
 if(!meta)return {status:'unavailable',message:'API 수집 자료가 연결되면 가게 분석을 확인할 수 있어요.'};
 const [rows,customers]=await Promise.all([
  db.rows(`SELECT product_id,json_extract(body,'$.observations.order_daily') AS order_daily,json_remove(json_extract(body,'$.context.analysis.advertising'),'$.daily') AS advertising,json_extract(body,'$.context.periods') AS periods FROM collector_products WHERE snapshot_id=?`,meta.id),
  customerSummary(db,meta,null,false)
 ]);
 if(meta.customer_linkage&&customers.coverage?.product_order_rows!==meta.customer_linkage.row_count){
  customers.status='partial';customers.customer_count=null;customers.repeat_customer_count=null;customers.checkout_count=null;customers.associations=null;
 }
 const records=rows.map(r=>({product_id:r.product_id,order_daily:JSON.parse(r.order_daily||'[]'),advertising:JSON.parse(r.advertising||'null'),periods:JSON.parse(r.periods||'null')}));
 for(const r of records)r.ad_source=advertisingSource(meta,r.advertising?.items||[],catalog.recent);
 return {status:'ready',...dashboardFacts(catalog,records,customers)};
}
