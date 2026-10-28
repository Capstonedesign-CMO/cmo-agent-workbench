// Reproduce the saved product candidate ranking with the current unmodified planner.
// Local files only: no DB, model, NAVER or network calls.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {planCatalog} from '../deploy/cloudflare/store-planning.mjs';
const source='var/deploy/product-identity-multi-20261012/catalog.json';
const catalog=JSON.parse(fs.readFileSync(source,'utf8'));
const contexts=Object.fromEntries(catalog.items.map(p=>[p.product_id,{analysis:{advertising:{status:p.advertising_status,items:[]}}}]));
const replay=planCatalog(catalog,contexts,catalog.planning);
assert.deepEqual(replay.items.map(p=>({product_id:p.product_id,score:p.score})),catalog.items.map(p=>({product_id:p.product_id,score:p.score})));
for(const p of replay.items)assert.deepEqual(p.selection,catalog.items.find(x=>x.product_id===p.product_id).selection);
const before=replay.items.filter(p=>p.selection.eligible&&p.score>0).slice(0,3);
const checks={score_and_order_match_all_52:true,selection_guards_match_all_52:true,
  scope:'Saved product-candidate ranking; weekly task diversification, execution state and later live changes are not replayed',
  source,source_sha256:createHash('sha256').update(fs.readFileSync(source)).digest('hex'),
  module:'deploy/cloudflare/store-planning.mjs',module_sha256:createHash('sha256').update(fs.readFileSync('deploy/cloudflare/store-planning.mjs')).digest('hex'),
  before:before.map(p=>({product_id:p.product_id,name:p.name,score:p.score,selection:p.selection,quantity:p.metrics.paid_quantity}))};
fs.mkdirSync('tmp/forecast-top3',{recursive:true});
fs.writeFileSync('tmp/forecast-top3/baseline.json',JSON.stringify(checks,null,2));
console.log(JSON.stringify({status:'passed',products_checked:replay.items.length,before:checks.before.map(p=>p.product_id)}));
