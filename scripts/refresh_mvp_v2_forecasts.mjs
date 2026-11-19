// Refresh derived predictions for the active snapshot. Credentials stay in Wrangler.
// node scripts/refresh_mvp_v2_forecasts.mjs --remote [--publish]
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {validatedForecast} from '../deploy/cloudflare/mvp-v2-forecast.mjs';
const R=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),cloud=path.join(R,'deploy/cloudflare'),out=path.join(R,'var/mvp-v2/forecast');
if(!process.argv.includes('--remote'))throw Error('Explicit --remote required');
fs.mkdirSync(out,{recursive:true});
function run(command,args,options={}){const r=spawnSync(command,args,{cwd:R,encoding:'utf8',maxBuffer:24*1024*1024,...options});if(r.status!==0)throw Error('Forecast command failed: '+(r.stderr||r.stdout||r.error).slice(-1800));return r.stdout;}
function d1(args){return run(process.execPath,[path.join(cloud,'node_modules/wrangler/bin/wrangler.js'),'d1','execute','cmo-workbench','--remote','--config',path.join(cloud,'wrangler.mvp-v2.jsonc'),...args,'--json']);}
function parsed(text){const m=text.match(/(?:^|\n)(\[[\s\S]*\])\s*$/);return JSON.parse(m?m[1]:text);}
const sql=`SELECT json_extract(s.body,'$.snapshot_id') snapshot_id,json_extract(s.body,'$.end') source_end,p.product_id,
 (SELECT json_group_array(json_object('date',json_extract(d.value,'$.date'),'status',json_extract(d.value,'$.status'),'initial_quantity',json_extract(d.value,'$.initial_quantity'))) FROM json_each(p.body,'$.observations.order_daily') d) daily
 FROM collector_active a JOIN collector_snapshots s ON s.id=a.snapshot_id JOIN collector_products p ON p.snapshot_id=s.id WHERE a.store_id='imwood'`;
const result=parsed(d1(['--command',sql]));if(result.some(x=>!x.success))throw Error('D1_READ_FAILED');
const rows=result.flatMap(x=>x.results);if(!rows.length||rows.some(x=>x.snapshot_id!==rows[0].snapshot_id||x.source_end!==rows[0].source_end))throw Error('SNAPSHOT_MISMATCH');
const source={snapshot_id:rows[0].snapshot_id,source_end:rows[0].source_end,records:rows.map(r=>({product_id:r.product_id,daily:JSON.parse(r.daily)}))};
const input=path.join(out,'input.json'),output=path.join(out,'bundle.json');fs.writeFileSync(input,JSON.stringify(source));
console.log(JSON.stringify({snapshot:source.snapshot_id,end:source.source_end,products:rows.length}));
if(!process.argv.includes('--publish-only'))run(process.env.CMO_FORECAST_PYTHON||path.join(R,'.venv-forecast/bin/python'),[path.join(R,'scripts/build_mvp_v2_prophet.py'),'--input',input,'--output',output],{stdio:'inherit'});
const bundle=JSON.parse(fs.readFileSync(output)),ready=bundle.records.filter(x=>x.status==='ready').length;
if(!ready)throw Error('NO_READY_FORECASTS');
if(bundle.snapshot_id!==source.snapshot_id||bundle.source_end!==source.source_end||bundle.records.length!==rows.length)throw Error('STALE_BUNDLE');
for(const f of bundle.records.filter(x=>x.status==='ready')){
 const row=source.records.find(r=>r.product_id===f.product_id);
 if(!row||validatedForecast({product:{product_id:f.product_id},order_daily:row.daily,prophet_forecast:f},{snapshot_id:source.snapshot_id,sales_period_end:source.source_end}).status!=='ready')throw Error('INVALID_FORECAST_BEFORE_PUBLISH');
}
if(process.argv.includes('--publish')){
 const quote=s=>"'"+s.replaceAll("'","''")+"'";
 // Keep each SQL statement below D1's limit and expose only a completed run.
 const stage=bundle.method+':building:'+bundle.generated_at,where=`snapshot_id=${quote(bundle.snapshot_id)} AND method=${quote(stage)}`;
 const manifest={...bundle,status:'building',records:[]};
 const statements=[fs.readFileSync(path.join(cloud,'mvp-v2-forecast.sql'),'utf8'),`INSERT OR REPLACE INTO mvp_v2_forecasts VALUES(${[bundle.snapshot_id,stage,bundle.generated_at,JSON.stringify(manifest)].map(quote).join(',')});`,
 ...bundle.records.map(r=>`UPDATE mvp_v2_forecasts SET body=json_insert(body,'$.records[#]',json(${quote(JSON.stringify(r))})) WHERE ${where};`),
 `INSERT INTO mvp_v2_forecasts(snapshot_id,method,generated_at,body) SELECT snapshot_id,${quote(bundle.method)},generated_at,json_set(body,'$.status','ready') FROM mvp_v2_forecasts WHERE ${where} AND json_array_length(body,'$.records')=${rows.length} AND EXISTS(SELECT 1 FROM collector_active a JOIN collector_snapshots s ON s.id=a.snapshot_id WHERE a.store_id='imwood' AND json_extract(s.body,'$.snapshot_id')=${quote(bundle.snapshot_id)}) ON CONFLICT(snapshot_id,method) DO UPDATE SET generated_at=excluded.generated_at,body=excluded.body;`,
 `DELETE FROM mvp_v2_forecasts WHERE ${where};`];
 if(statements.some(s=>Buffer.byteLength(s)>90000))throw Error('SQL_STATEMENT_TOO_LARGE');
 const statement=statements.join('\n');
 const file=path.join(out,'publish.sql');fs.writeFileSync(file,statement);
 const published=parsed(d1(['--file',file]));if(published.some(x=>!x.success))throw Error('PUBLISH_FAILED');
 const count=parsed(d1(['--command',`SELECT snapshot_id,method,generated_at FROM mvp_v2_forecasts WHERE snapshot_id=${quote(bundle.snapshot_id)} AND method=${quote(bundle.method)}`])).flatMap(x=>x.results);
 if(count[0]?.generated_at!==bundle.generated_at)throw Error('ACTIVE_SNAPSHOT_CHANGED_BEFORE_PUBLISH');
}
console.log(JSON.stringify({ready,total:rows.length,snapshot_id:bundle.snapshot_id,published:process.argv.includes('--publish')}));
