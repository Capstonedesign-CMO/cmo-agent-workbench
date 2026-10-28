import {validV2Ticket} from './mvp-v2-auth.mjs';
// Isolated read-only service binding; existing MVP API remains untouched.
import {buildMvpV2,readV2Records} from './mvp-v2.mjs';
let cached=null;
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
export async function overviewFromDb(binding){
 const db={rows:async(sql,...args)=>(await binding.prepare(sql).bind(...args).all()).results};
 const rows=await db.rows("SELECT s.body FROM collector_active a JOIN collector_snapshots s ON s.id=a.snapshot_id WHERE a.store_id=?",'imwood');
 if(!rows.length)return null;
 const meta=JSON.parse(rows[0].body),today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),key=meta.id+':'+today;
 if(cached?.key===key&&Date.now()-cached.at<15000)return cached.value;
 const records=await readV2Records(db,meta),first=records[0];
 const catalog={store_id:'imwood',name:'아임우드',snapshot_id:meta.snapshot_id,product_snapshot_at:meta.collected_at,collection_start:meta.start,sales_period_end:meta.end,previous:first?.periods?.previous,recent:first?.periods?.recent,items:records.map(r=>({product_id:r.product.product_id,product_ref:'N'+r.product.product_id,name:r.product.name,price:r.product.price,sale_status:r.product.sale_status,image_url:r.product.representative_image_url,metrics:{paid_quantity:r.orders.initial_quantity,payment_amount:r.orders.initial_payment_amount}}))};
 const value=buildMvpV2(catalog,records,{today});cached={key,at:Date.now(),value};return value;
}
export default {async fetch(request,env){
 if(!await validV2Ticket(request.headers.get('X-CMO-V2-Ticket'),env.MVP_V2_SERVICE_KEY))return json({detail:'인증된 워크벤치에서 접속해 주세요.'},401);
 if(new URL(request.url).pathname!=='/mvp-v2/overview')return json({detail:'경로를 찾을 수 없습니다'},404);
 if(!['GET','HEAD'].includes(request.method))return json({detail:'자료 조회만 지원합니다'},405);
 try{const value=await overviewFromDb(env.DB);return value?json(value):json({detail:'수집 자료를 먼저 연결해 주세요'},409);}
 catch(e){console.error('MVP_V2_READ_FAILED',e.name);return json({detail:'상품 자료를 읽지 못했어요. 잠시 후 다시 확인해 주세요.'},503);}
}};
