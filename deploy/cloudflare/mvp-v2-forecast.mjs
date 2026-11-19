// Snapshot-bound Python Prophet output. Workers only validate and consume it.
export const FORECAST_METHOD='prophet_weekly_simple';
export const FORECAST_SCHEMA='cmo.prophet-weekly-simple.v1';
const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const validNumber=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
export function salesSeries(record){
 const rows=record.order_daily||[],out=[],seen=new Set();
 for(const r of rows){
  const value=r.initial_quantity;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(r.date||'')||seen.has(r.date)||r.status!=='complete'||value==null||value===''||!validNumber(Number(value)))return null;
  seen.add(r.date);out.push([r.date,Number(value)]);
 }
 return out.sort((a,b)=>a[0].localeCompare(b[0]));
}
export function validatedForecast(record,catalog){
 const f=record.prophet_forecast,missing=reason=>({status:'unavailable',method:FORECAST_METHOD,reason});
 if(!f)return missing('not_computed_for_snapshot');
 if(f.schema!==FORECAST_SCHEMA||f.method!==FORECAST_METHOD||f.snapshot_id!==catalog.snapshot_id||String(f.product_id)!==String(record.product.product_id)||f.source_end!==catalog.sales_period_end)return missing('snapshot_product_or_method_mismatch');
 const source=salesSeries(record);
 if(!source||JSON.stringify(source)!==JSON.stringify(f.source_series))return missing('sales_series_mismatch');
 if(source.length<56||source.at(-1)[0]!==catalog.sales_period_end||source.some((x,i)=>i>0&&x[0]!==shift(source[i-1][0],1)))return missing('incomplete_history');
 if(f.status!=='ready')return missing(f.reason||'forecast_unavailable');
 if(f.settings?.weekly_seasonality!==1||f.settings?.yearly_seasonality!==false||f.settings?.daily_seasonality!==false||f.settings?.seasonality_prior_scale!==1||f.settings?.interval_width!==.8||f.settings?.uncertainty_samples!==200)return missing('settings_mismatch');
 const actual=new Map(source),end=catalog.sales_period_end;
 for(const [key,start] of [['retrospective',shift(end,-13)],['future',shift(end,1)]]){
  const w=f[key];
  if(!w||w.start!==start||w.end!==shift(start,13)||w.training_end!==shift(start,-1)||w.training_start!==source[0][0]||!Array.isArray(w.points)||w.points.length!==14)return missing('window_mismatch');
  if(w.points.some((p,i)=>p.date!==shift(start,i)||![p.prediction,p.lower,p.upper].every(validNumber)||p.lower>p.upper||(key==='retrospective'&&p.actual!==actual.get(p.date))))return missing('invalid_points');
  const total=w.points.reduce((s,p)=>s+p.prediction,0);
  if(!validNumber(w.expected_total)||Math.abs(w.expected_total-total)>1e-6)return missing('invalid_total');
  if(key==='retrospective'&&w.actual_total!==w.points.reduce((s,p)=>s+p.actual,0))return missing('invalid_actual');
 }
 const r=f.retrospective;
 return {status:'ready',method:FORECAST_METHOD,label:'Prophet · 주간성 단순화',schema:FORECAST_SCHEMA,generated_at:f.generated_at,snapshot_id:f.snapshot_id,product_id:f.product_id,settings:f.settings,
  retrospective:r,future:f.future,below_dates:r.points.filter(p=>p.actual<p.lower-1e-9).map(p=>p.date),above_dates:r.points.filter(p=>p.actual>p.upper+1e-9).map(p=>p.date),
  interval_scope:'일별 80% 예측 구간. 14일 합계의 80% 구간이나 원인 판정으로 사용하지 않음.',evidence_ref:`forecast:${f.snapshot_id}:${f.product_id}:${FORECAST_METHOD}`};
}
