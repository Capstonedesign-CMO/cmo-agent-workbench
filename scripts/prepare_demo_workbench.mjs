// Create local preview inputs from the synthetic fixtures built by build_cloudflare.py.
import {readFile, mkdir, writeFile, access} from 'node:fs/promises';
import {constants} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {readV2Records} from '../deploy/cloudflare/mvp-v2.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const generated=path.join(root,'deploy/cloudflare/.cloud-data');
const output=path.join(root,'var/mvp-v2');
const targets=['catalog.json','records.json'];
for(const name of targets){
  try{
    await access(path.join(output,name),constants.F_OK);
    throw Error('Preview inputs already exist. Keep them or move var/mvp-v2 before creating demo data.');
  }catch(error){
    if(error.code!=='ENOENT')throw error;
  }
}

const analysis=JSON.parse(await readFile(path.join(generated,'analysis.json'),'utf8'));
const contexts=Object.values(analysis.contexts);
if(!contexts.length||contexts.some(context=>context.source_mode!=='mock')){
  throw Error('Expected synthetic fixtures. Run scripts/build_cloudflare.py with fixtures/demo first.');
}
const database=new DatabaseSync(':memory:');
database.exec('CREATE TABLE collector_products(product_id TEXT,snapshot_id TEXT,body TEXT); CREATE TABLE product_seller_state(product_id TEXT,body TEXT);');
try{
  const insert=database.prepare('INSERT INTO collector_products VALUES(?,?,?)');
  for(const context of contexts){
    const observations=JSON.parse(await readFile(path.join(generated,'observations-'+context.product.product_id+'.json'),'utf8'));
    insert.run(context.product.product_id,'demo',JSON.stringify({context,observations}));
  }
  const records=await readV2Records({
    rows:async(sql,...args)=>database.prepare(sql).all(...args),
  },{id:'demo'});
  const first=contexts[0];
  const catalog={
    source_mode:'demo',
    store_id:first.store_id,
    name:'크모 합성 데이터',
    snapshot_id:first.snapshot_id,
    product_snapshot_at:first.product.collected_at,
    collection_start:records[0].order_daily[0]?.date,
    sales_period_end:first.periods.recent.end,
    previous:first.periods.previous,
    recent:first.periods.recent,
    items:contexts.map(({product,analysis:metrics})=>({
      product_id:product.product_id,
      product_ref:'N'+product.product_id,
      name:product.name,
      price:product.price,
      sale_status:product.sale_status,
      metrics:{
        paid_quantity:metrics.orders.initial_quantity,
        payment_amount:metrics.orders.initial_payment_amount,
      },
    })),
  };
  await mkdir(output,{recursive:true});
  for(const [name,value] of [['catalog.json',catalog],['records.json',records]]){
    await writeFile(path.join(output,name),JSON.stringify(value,null,2),{flag:'wx'});
  }
  console.log(JSON.stringify({source:'fixtures/demo',products:records.length,output}));
}finally{
  database.close();
}
