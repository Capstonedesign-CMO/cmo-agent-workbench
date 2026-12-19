// Pure comparisons over the read-only dashboard's complete daily aggregates.
window.CMODashboardPeriods=(()=>{
 const DAY=86400000;
 const parse=value=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))return null;const t=Date.parse(value+'T00:00:00Z');return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===value?t:null;};
 const shift=(date,days)=>new Date(parse(date)+days*DAY).toISOString().slice(0,10);
 function defaults(rows){const end=rows?.at(-1)?.date;if(parse(end)===null)return null;return{before_start:shift(end,-13),before_end:shift(end,-7),after_start:shift(end,-6),after_end:end};}
 function compare(rows,args,metric='quantity'){
  if(!['quantity','amount'].includes(metric))return{error:'비교할 지표를 선택해 주세요.'};
  const keys=['before_start','before_end','after_start','after_end'],dates=keys.map(k=>parse(args?.[k]));
  if(dates.some(t=>t===null))return{error:'비교할 네 날짜를 모두 입력해 주세요.'};
  const [bs,be,as,ae]=dates,days=(be-bs)/DAY+1,afterDays=(ae-as)/DAY+1;
  if(days<1||afterDays<1||days>366||afterDays>366)return{error:'시작일과 종료일을 확인해 주세요. 최대 366일까지 비교할 수 있어요.'};
  if(be>=as)return{error:'두 기간이 겹치지 않도록 비교 기간을 뒤에 지정해 주세요.'};
  if(days!==afterDays)return{error:'주문 합계를 비교하려면 두 기간의 일수를 같게 맞춰 주세요.'};
  const byDate=new Map(),duplicates=new Set();for(const r of rows||[]){if(byDate.has(r.date))duplicates.add(r.date);byDate.set(r.date,r);}
  const summarize=(start,end)=>{
   const values=[],missing=[];
   for(let t=start;t<=end;t+=DAY){const date=new Date(t).toISOString().slice(0,10),row=byDate.get(date),raw=row?.[metric],value=raw===null||raw===undefined||raw===''?null:Number(raw);
    if(duplicates.has(date)||value===null||!Number.isFinite(value)||value<0)missing.push(date);else values.push({date,value});}
   const total=values.reduce((sum,r)=>sum+r.value,0);
   return{start:new Date(start).toISOString().slice(0,10),end:new Date(end).toISOString().slice(0,10),days,complete:missing.length===0,missing,total:missing.length||!Number.isSafeInteger(total)?null:total,daily:values};
  };
  const before=summarize(bs,be),after=summarize(as,ae),complete=before.total!==null&&after.total!==null;
  return{metric,before,after,complete,difference:complete?after.total-before.total:null,change_percent:complete&&before.total>0?(after.total-before.total)/before.total*100:null};
 }
 return{defaults,compare};
})();
