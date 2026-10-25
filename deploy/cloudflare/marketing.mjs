import { SPEC } from './marketing-spec.mjs';
const copy=v=>structuredClone(v);
export const marketingPlan=p=>copy(p.marketing_plan||SPEC.defaults);
export function validatePlan(v){
 const fail=m=>{throw Object.assign(Error(m),{status:422});},same=(a,b)=>Object.keys(a||{}).sort().join()===Object.keys(b).sort().join();
 const num=(x,a,b,i=false)=>{if(typeof x!=='number'||!Number.isFinite(x)||x<a||x>b||(i&&!Number.isInteger(x)))fail('수치 설정 범위 오류');};
 if(!v||!same(v,SPEC.defaults)||v.schema_version!==1)fail('마케팅 설정 항목·버전을 확인하세요');
 for(const [k,opts] of Object.entries({revenue_basis:['initial','remaining'],quantity_basis:['initial','remaining'],order_basis:['product_order','distinct_order']}))if(!opts.includes(v[k]))fail('집계 기준 오류: '+k);
 num(v.rounding_digits,0,6,true);num(v.trend_threshold_percent,0,1000);num(v.trend_minimum_days,2,28,true);
 if(!same(v.metrics,SPEC.defaults.metrics)||!same(v.questions,SPEC.defaults.questions))fail('지표·질문 항목을 모두 전달하세요');
 const operands=new Set([...Object.keys(SPEC.sources),...Object.keys(SPEC.defaults.metrics)]);
 for(const [k,m] of Object.entries(v.metrics)){
  if(!same(m,SPEC.defaults.metrics[k])||m.group!==SPEC.defaults.metrics[k].group||typeof m.enabled!=='boolean'||!['total','ratio','difference'].includes(m.operation)||!operands.has(m.numerator)||(m.denominator!==null&&!operands.has(m.denominator)))fail('지표 계산식 오류: '+k);
  if(m.operation==='ratio'&&m.denominator===null)fail('비율 계산에는 분모가 필요합니다');
  if(!Array.isArray(m.subtract)||m.subtract.length>10||m.subtract.some(x=>!operands.has(x)))fail('차감 항목 오류');
  for(const key of ['label','unit'])if(typeof m[key]!=='string'||!m[key].length||m[key].length>100)fail('지표 이름·단위 오류');
  num(m.multiplier,0,1000);num(m.decline_percent,-100,0);num(m.rise_percent,0,10000);num(m.minimum_baseline,0,1e9);num(m.weight,0,1000);
 }
 const visiting=new Set(),done=new Set();
 const walk=k=>{if(visiting.has(k))fail('계산식의 순환 참조: '+k);if(done.has(k))return;visiting.add(k);const m=v.metrics[k];for(const x of [m.numerator,...(m.operation==='ratio'?[m.denominator]:m.operation==='difference'?m.subtract:[])])if(!Object.hasOwn(SPEC.sources,x))walk(x);visiting.delete(k);done.add(k);};
 Object.keys(v.metrics).forEach(walk);
 for(const [k,q] of Object.entries(v.questions)){
  const b=SPEC.defaults.questions[k];
  if(!same(q,b)||q.type!==b.type||typeof q.enabled!=='boolean'||typeof q.required!=='boolean')fail('질문 규격 오류: '+k);
  for(const [key,limit] of [['label',100],['reason',500]])if(typeof q[key]!=='string'||!q[key].length||q[key].length>limit)fail('질문 문구 오류');
  if(!Array.isArray(q.on_signals)||q.on_signals.length>100||q.on_signals.some(x=>typeof x!=='string'||x.length>100))fail('질문 적용 신호 오류');
  if(!Array.isArray(q.options)||q.options.map(o=>o.value).join()!==b.options.map(o=>o.value).join()||q.options.some(o=>!same(o,{value:0,label:0})||typeof o.label!=='string'||!o.label.length||o.label.length>100))fail('선택지 연결값은 유지하고 표시 문구를 수정하세요');
  num(q.minimum,0,1e9);num(q.maximum,q.minimum,1e9);
 }
 return copy(v);
}
const S=1000000000000000000n;
function div(n,d){if(d===0n)return null;const neg=(n<0n)!==(d<0n);n=n<0n?-n:n;d=d<0n?-d:d;return (n/d+(n%d*2n>=d?1n:0n))*(neg?-1n:1n);}
const D=v=>{if(v==null)return null;const s=typeof v==='number'?v.toFixed(6):String(v);if(!/^[+-]?\d+(\.\d{1,6})?$/.test(s))throw Error('수치는 소수점 6자리 이내');const neg=s[0]==='-',parts=s.replace(/^[+-]/,'').split('.');return (BigInt(parts[0])*S+BigInt((parts[1]||'').padEnd(18,'0')))*(neg?-1n:1n);};
const abs=n=>n<0n?-n:n;
const ratio=(n,d,f=100)=>n==null||d==null||d===0n?null:div(n*D(f),d);
const shift=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export function windows(end,long,short){const w=(e,n)=>({start:shift(e,1-n),end:e,days:n}),recent=w(end,long),rs=w(end,short);return {previous:w(shift(recent.start,-1),long),recent,previous_short:w(shift(rs.start,-1),short),recent_short:rs};}
export function mergeSource(source,extra){
 const out=copy(source||{daily:[],periods:[]});if(!extra)return out;
 const by=new Map(out.daily.map(r=>[r.date,r]));
 for(const r of extra.daily||[]){const row=by.get(r.date)||{date:r.date,values:{}};Object.assign(row.values,r.values);by.set(r.date,row);}
 out.daily=[...by.values()].sort((a,b)=>a.date.localeCompare(b.date));out.periods.push(...copy(extra.periods||[]));return out;
}
export function calculate(source,policy,context=null,{signalsOnly=false}={}){
 const cfg=policy.marketing_plan||SPEC.defaults,digits=cfg.rounding_digits,factor=10n**BigInt(18-digits);
 const fmt=v=>{if(v==null)return null;let n=div(v,factor);const sign=n<0n?'-':'';n=abs(n);const u=10n**BigInt(digits);return sign+String(n/u)+(digits?'.'+String(n%u).padStart(digits,'0'):'');};
 const refs=source.evidence_refs||[],rows=new Map((source.daily||[]).map(r=>[r.date,r.values])),ws=windows(source.period_end,policy.comparison_days,policy.short_days);
 const aliases={revenue:cfg.revenue_basis+'_revenue',units_sold:cfg.quantity_basis+'_quantity',orders:cfg.order_basis==='product_order'?'product_orders':'distinct_orders',canceled_orders:cfg.order_basis==='product_order'?'canceled_product_orders':'canceled_distinct_orders',completed_orders:cfg.order_basis==='product_order'?'completed_product_orders':'completed_distinct_orders',refunded_orders:cfg.order_basis==='product_order'?'refunded_product_orders':'refunded_distinct_orders'};
 const dates=new Map(),rawCache=new Map();
 const windowDates=w=>{const id=w.start+w.end;if(!dates.has(id))dates.set(id,Array.from({length:w.days},(_,i)=>shift(w.start,i)));return dates.get(id);};
 function rawUncached(key,w){const k=aliases[key]||key,period=(source.periods||[]).filter(p=>p.start===w.start&&p.end===w.end&&p.status==='complete'&&p.values[k]!=null).at(-1);if(period)return D(period.values[k]);if(['visitors','buyers'].includes(key))return null;let sum=0n;for(const day of windowDates(w)){const v=rows.get(day)?.[k];if(v==null)return null;sum+=D(v);}return sum;}
 function raw(key,w){const id=key+w.start+w.end;if(!rawCache.has(id))rawCache.set(id,rawUncached(key,w));return rawCache.get(id);}
 const cache=new Map();
 const value=(k,w)=>Object.hasOwn(SPEC.sources,k)?raw(k,w):metric(k,w);
 function metric(k,w){const id=k+w.start+w.end;if(cache.has(id))return cache.get(id);const m=cfg.metrics[k];let v=value(m.numerator,w);if(!m.enabled)v=null;else if(m.operation==='ratio')v=ratio(v,value(m.denominator,w),m.multiplier);else{if(m.operation==='difference')for(const x of m.subtract){const other=value(x,w);v=v!=null&&other!=null?v-other:null;}if(v!=null)v=div(v*D(m.multiplier),S);}cache.set(id,v);return v;}
 function comparison(m,a,b,reason){const diff=a!=null&&b!=null?b-a:null;return {label:m.label,unit:m.unit,previous:fmt(a),recent:fmt(b),difference:fmt(diff),change_percent:fmt(ratio(diff,a==null?null:abs(a))),status:diff!=null?'complete':a!=null||b!=null?'partial':'unavailable',reason:diff==null?reason:a===0n?'이전 값이 0이므로 변화율 계산 불가':null,evidence_refs:refs};}
 const issue=(code,source,message)=>({code,source,message});
 function explain(k,w,isMetric=false){
  if((isMetric?metric(k,w):value(k,w))!=null)return [];
  if(isMetric||!Object.hasOwn(SPEC.sources,k)){
   const m=cfg.metrics[k];if(!m.enabled)return [issue('DISABLED',k,'도메인 기준에서 이 지표를 사용하지 않도록 설정했습니다.')];
   const out=explain(m.numerator,w),deps=m.operation==='ratio'?[m.denominator]:m.operation==='difference'?m.subtract:[];
   for(const dep of deps)out.push(...explain(dep,w));
   if(m.operation==='ratio'&&value(m.denominator,w)===0n)out.push(issue('ZERO_DENOMINATOR',m.denominator,(SPEC.sources[m.denominator]||cfg.metrics[m.denominator].label)+' 값이 0이므로 나눗셈을 할 수 없습니다.'));
   return [...new Map(out.map(i=>[i.code+':'+i.source,i])).values()];
  }
  const actual=aliases[k]||k,label=SPEC.sources[k];
  if(['visitors','buyers'].includes(k))return [issue('PERIOD_AGGREGATION_REQUIRED',k,label+'의 동일 기간 중복 제거 집계가 없습니다. 일별 인원을 더해 대신하지 않습니다.')];
  const present=windowDates(w).filter(day=>rows.get(day)?.[actual]!=null).length;
  if(present)return [issue('MISSING_DATES',k,`${label}: ${w.days}일 중 ${w.days-present}일의 값이 없어 기간 합계를 계산하지 않습니다.`)];
  const ads=context?.analysis?.advertising;
  if(['ad_spend','impressions','clicks','ad_conversions','ad_revenue'].includes(k)&&ads?.reason){const r=ads.reason,mapping=r.includes('상품')&&r.includes('광고')&&r.includes('연결');return [issue(mapping?'AD_MAPPING_REQUIRED':'AD_DATA_UNAVAILABLE',k,r)];}
  if(['completed_orders','refunded_orders'].includes(k))return [issue('COHORT_AGGREGATION_REQUIRED',k,label+'의 동일 주문 집단 기준 집계가 없습니다.')];
  if(['cogs','variable_costs','ad_profit'].includes(k))return [issue('COST_INPUT_REQUIRED',k,label+' 자료를 입력하거나 연결해야 합니다.')];
  if(['product_views','product_visits','add_to_cart'].includes(k)&&context?.source_mode==='capture')return [issue('SOURCE_NOT_CONNECTED',k,label+' 자료가 현재 수집본에 연결되어 있지 않습니다.')];
  return [issue('SOURCE_UNAVAILABLE',k,label+'의 해당 기간 원자료가 제공되지 않았습니다.')];
 }
 function annotate(c,k,previous,recent){
  const issues=[...explain(k,previous,true).map(i=>({period:'previous',...i})),...explain(k,recent,true).map(i=>({period:'recent',...i}))];
  if(metric(k,previous)===0n&&c.recent!=null)issues.push({period:'change_percent',...issue('ZERO_BASELINE',k,'이전 값이 0이므로 변화율을 계산할 수 없습니다. 차이는 계산 가능합니다.')});
  c.issues=issues;if(issues.length){const names={previous:'이전',recent:'최근',change_percent:'변화율'};c.reason=issues.map(i=>names[i.period]+': '+i.message).join(' / ');}return c;
 }
 const signals=[];
 const signal=(k,m,a,b)=>{const pct=fmt(ratio(a!=null&&b!=null?b-a:null,a==null?null:abs(a)));if(m.enabled&&a!=null&&abs(a)>=D(m.minimum_baseline)&&pct!=null){const n=D(pct),direction=n<=D(m.decline_percent)?'DOWN':n>=D(m.rise_percent)?'UP':null;if(direction)signals.push({code:'MARKETING_'+k.toUpperCase()+'_'+direction,kind:'observed_change',metric_ref:'/analysis/marketing/metrics/'+k+'/short',evidence_refs:refs});}};
 // Catalog ranking needs short-window signals, not every metric's explanation and trend.
 if(signalsOnly){for(const [k,m] of Object.entries(cfg.metrics))if(m.enabled)signal(k,m,metric(k,ws.previous_short),metric(k,ws.recent_short));return {signals};}
 const output={};
 for(const [k,m] of Object.entries(cfg.metrics)){
  const vals=Object.fromEntries(Object.entries(ws).map(([name,w])=>[name,metric(k,w)])),reason=m.enabled?'필요 원자료·전체 날짜 커버리지 미확보 또는 분모 0':'지표 사용 안 함';
  const long=annotate(comparison(m,vals.previous,vals.recent,reason),k,ws.previous,ws.recent),short=annotate(comparison(m,vals.previous_short,vals.recent_short,reason),k,ws.previous_short,ws.recent_short),additive=m.operation!=='ratio'&&!['visitors','buyers'].includes(m.numerator);
  const avg7=additive&&vals.recent_short!=null?div(vals.recent_short,BigInt(ws.recent_short.days)):null,avg28=additive&&vals.recent!=null?div(vals.recent,BigInt(ws.recent.days)):null;
  const b7=additive?avg7:vals.recent_short,b28=additive?avg28:vals.recent,uniqueCount=m.operation!=='ratio'&&['visitors','buyers'].includes(m.numerator),vs=uniqueCount?null:ratio(b7!=null&&b28!=null?b7-b28:null,b28==null?null:abs(b28));
  const points=Array.from({length:ws.recent_short.days},(_,i)=>{const d=shift(ws.recent_short.start,i);return metric(k,{start:d,end:d,days:1});});let trend=null,change=null;
  if(m.enabled&&points.length>=cfg.trend_minimum_days&&points.every(v=>v!=null)){
   const n=points.length,xm=(n-1)/2,ym=points.reduce((s,v)=>s+Number(v)/1e18,0)/n,slope=points.reduce((s,v,i)=>s+(i-xm)*(Number(v)/1e18-ym),0)/points.reduce((s,v,i)=>s+(i-xm)**2,0);
   const c=ym===0?null:slope*(n-1)/Math.abs(ym)*100;change=c===null?null:D(c.toFixed(6));trend=c===null||Math.abs(c)<=cfg.trend_threshold_percent?'FLAT':c>0?'UP':'DOWN';
  }
  output[k]={...long,group:m.group,enabled:m.enabled,formula:Object.fromEntries(['operation','numerator','denominator','subtract','multiplier'].map(x=>[x,m[x]])),short,recent_daily_average:fmt(avg7),baseline_daily_average:fmt(avg28),vs_baseline_percent:fmt(vs),baseline_comparison_basis:additive?'일평균':uniqueCount?'기간 길이가 달라 순 인원 기준선 비교하지 않음':'기간별 비율 비교',trend,trend_change_percent:fmt(change),trend_method:'일별 값의 최소제곱 직선 기울기 × (일수−1) / |일평균| × 100',trend_reason:trend?null:'일별 자료·최소 관측 일수 미충족',variable_aliases:policy.short_days===7&&policy.comparison_days===28?{[k+'_last_7d']:short.recent,[k+'_prev_7d']:short.previous,[k+'_wow_rate']:short.change_percent,[k+'_avg_7d']:fmt(avg7),[k+'_avg_28d']:fmt(avg28),[k+'_vs_28d_rate']:fmt(vs),[k+'_trend_7d']:trend}:{}};
  signal(k,m,vals.previous_short,vals.recent_short);
 }
 return {analysis:{periods:ws,metrics:output,definition:{order_basis:cfg.order_basis,revenue_basis:cfg.revenue_basis,quantity_basis:cfg.quantity_basis,unique_count_rule:'순 방문자·구매자 수는 동일 기간 중복 제거 집계만 사용',baseline_note:'최근 기준선은 단기 기간을 포함. 전후 효과를 검증하는 대조군이 아님',missing_rule:'누락·분모 0은 null, 관측한 0만 0'},source_notes:source.notes||[]},signals};
}
export function sourceFromContext(ctx){
 const by=new Map();for(const r of ctx.analysis.orders.daily)by.set(r.date,{date:r.date,values:{initial_revenue:r.initial_payment_amount,remaining_revenue:r.remaining_payment_amount,initial_quantity:r.initial_quantity,remaining_quantity:r.remaining_quantity,product_orders:r.product_order_count}});
 const mapping={cost:'ad_spend',purchase_conversions:'ad_conversions',purchase_revenue:'ad_revenue'};
 for(const r of ctx.analysis.advertising.daily){const row=by.get(r.date)||{date:r.date,values:{}};for(const [k,v] of Object.entries(r.metrics))row.values[mapping[k]||k]=v;by.set(r.date,row);}
 return {period_end:ctx.periods.recent.end,daily:[...by.values()],periods:[],evidence_refs:ctx.evidence.filter(e=>/ORDERS|ADS/.test(e.evidence_id)).map(e=>e.evidence_id),notes:[]};
}
export function questionMissing(cfg,c,codes){return Object.entries(cfg.questions).flatMap(([key,q])=>{const related=q.on_signals.filter(x=>codes.has(x)).sort(),answered=c[key]!=null||(key==='marketing_goal'&&c.goal);return q.enabled&&q.required&&(!q.on_signals.length||related.length)&&!answered?[{key,reason:q.reason,related_signals:related,blocks:['판매자 조건에 맞춘 최종 대응 선택']}]:[];});}
export function questionConstraints(c){const out=[];if(c.fulfillment_capacity==='at_limit'||['low','nearly_out'].includes(c.inventory_status)||['maintain','none'].includes(c.ad_budget_flexibility))out.push('광고비 증액·즉시 수요 확대');if(c.available_actions!=null)for(const [k,l] of [['price','가격 조정'],['discount','쿠폰·할인'],['detail','상세페이지 수정'],['ad_increase','광고비 증액'],['ad_decrease','광고비 감액'],['title_thumbnail','상품명·썸네일 수정']])if(!c.available_actions.includes(k))out.push(l);return out;}
export function marketingWeight(code,p){const m=code.match(/^MARKETING_(.+)_(UP|DOWN)$/);return m?Number((p.marketing_plan||SPEC.defaults).metrics[m[1].toLowerCase()]?.weight||0):0;}
export function validateSource(extra){
 if(!extra)return;extra.daily??=[];extra.periods??=[];
 const fail=m=>{throw Object.assign(Error(m),{status:422});},allowed=new Set([...Object.keys(SPEC.sources).filter(k=>!['revenue','orders','units_sold','canceled_orders','completed_orders','refunded_orders'].includes(k)),'initial_revenue','remaining_revenue','initial_quantity','remaining_quantity','product_orders','distinct_orders','canceled_product_orders','canceled_distinct_orders','completed_product_orders','completed_distinct_orders','refunded_product_orders','refunded_distinct_orders']),seen=new Set();
 if(new Set(extra.daily.map(r=>r.date)).size!==extra.daily.length)fail('일별 자료 날짜 중복');
 for(const r of [...extra.daily,...extra.periods]){
  if(r.start){const delta=(Date.parse(r.end)-Date.parse(r.start))/86400000;if(!Number.isFinite(delta)||delta<0||delta>365)fail('기간 순서·길이 오류');}
  for(const [k,v] of Object.entries(r.values)){
   if(!allowed.has(k))fail('알 수 없는 원자료 필드: '+k);
   if(r.date&&['visitors','buyers'].includes(k))fail('순 방문자·구매자는 기간별 중복 제거 집계로 전달하세요');
   if(r.start){const id=r.start+r.end+k;if(seen.has(id))fail('기간·지표 집계 중복');seen.add(id);}
   try{if(v!=null&&(D(v)<0n&&k!=='ad_profit'))fail('음수 원자료');}catch{fail('원자료는 유한한 수치·소수점 6자리 이내로 전달하세요');}
  }
 }
}
export function validateConditions(cfg,c){
 for(const [key,q] of Object.entries(cfg.questions)){
  const value=c[key];if(value==null)continue;
  if(q.type==='number'){if(!Number.isInteger(value)||value<q.minimum||value>q.maximum)throw Object.assign(Error(q.label+': 입력 범위 오류'),{status:422});}
  else{const keys=new Set(q.options.map(o=>o.value));if((q.type==='multiselect'?value:[value]).some(v=>!keys.has(v)))throw Object.assign(Error(q.label+': 선택지 연결값 오류'),{status:422});}
 }
}
export function actionConflict(action,b,c){
 const key={ADJUST_PRICE:'price',UPDATE_PRODUCT_DESCRIPTION:'detail',REVISE_PRODUCT_TITLE:'title_thumbnail'}[action];
 if(c.available_actions!=null&&key&&!c.available_actions.includes(key))return '판매자가 허용하지 않은 변경';
 if(action==='ADJUST_AD_BUDGET'&&b!=null){const up=D(b)>0n;if(c.available_actions!=null&&!c.available_actions.includes(up?'ad_increase':'ad_decrease'))return '판매자가 허용하지 않은 광고비 변경';if(up&&questionConstraints(c).includes('광고비 증액·즉시 수요 확대'))return '공급·재고·예산 제약과 광고 확대가 충돌';}
 return null;
}
