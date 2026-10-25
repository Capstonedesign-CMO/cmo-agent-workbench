import { clone, fault, hash, now, compareDecimal } from './core.mjs';
import { marketingPlan, validatePlan, calculate, sourceFromContext, marketingWeight } from './marketing.mjs';
import { encoded } from './storage.mjs';
export const FIELDS = {
  comparison_days:{label:'장기 비교·기준선 기간',min:7,max:180,integer:true,unit:'일'},
  short_days:{label:'단기 비교 기간',min:1,max:28,integer:true,unit:'일'},
  max_detail_chars:{label:'입력 상세 텍스트 최대 길이',min:100,max:50000,integer:true,unit:'자'},
  minimum_previous_quantity: {label:'감소 판단에 필요한 이전 수량',min:0,max:1000000,unit:'개'},
  quantity_decline_percent: {label:'주문·광고 클릭 감소 기준',min:-100,max:0,unit:'%'},
  large_order_share_percent: {label:'대량 주문 영향 확인 기준',min:0,max:100,unit:'%'},
  max_past_cases: {label:'입력에 포함할 과거 사례 수',min:0,max:20,integer:true,unit:'건'},
};
export const WEIGHTS = {
  ORDER_QUANTITY_DOWN:'주문 수량 감소', SALES_REPORT_QUANTITY_DOWN:'판매분석 결제 수량 감소',
  AD_CLICKS_DOWN:'광고 클릭 감소', LARGE_ORDER_INFLUENCE:'대량 주문 영향', NOT_ON_SALE:'판매 중이 아님',
};
export function settings(policy) {
  return {...Object.fromEntries(Object.keys(FIELDS).map(k=>[k,Number(policy[k])])),
    marketing_plan:marketingPlan(policy),domain_rules:clone(policy.domain_rules),ranking_weights:Object.fromEntries(Object.keys(WEIGHTS).map(k=>[k,Number(policy.ranking_weights[k] ?? (k==='SALES_REPORT_QUANTITY_DOWN'?3:0))]))};
}
export function validateSettings(value) {
  if(!value || Array.isArray(value) || typeof value!=='object' || Object.keys(value).sort().join()!==[...Object.keys(FIELDS),'ranking_weights','marketing_plan','domain_rules'].sort().join())fault(422,'설정 항목을 모두 전달하세요. 임의의 계산 코드나 추가 항목은 저장할 수 없습니다');
  for(const [key,spec] of Object.entries(FIELDS)){
    const n=value[key];
    if(typeof n!=='number' || !Number.isFinite(n) || n<spec.min || n>spec.max || (spec.integer && !Number.isInteger(n)))fault(422,`${spec.label}: ${spec.min}~${spec.max}${spec.integer?' 정수':''} 범위로 입력하세요`);
  }
  if(value.short_days>value.comparison_days)fault(422,'단기 기간은 기준선 기간보다 길 수 없습니다');
  validatePlan(value.marketing_plan);
  if(!Array.isArray(value.domain_rules)||value.domain_rules.length>50||value.domain_rules.some(r=>!r||Object.keys(r).sort().join()!=='id,instruction'||typeof r.id!=='string'||!r.id.length||r.id.length>100||typeof r.instruction!=='string'||!r.instruction.trim()||r.instruction.length>2000)||new Set(value.domain_rules.map(r=>r.id)).size!==value.domain_rules.length)fault(422,'도메인 지침의 ID·문구를 확인하세요');
  const w=value.ranking_weights;
  if(!w || typeof w!=='object' || Array.isArray(w) || Object.keys(w).sort().join()!==Object.keys(WEIGHTS).sort().join())fault(422,'점검 가중치 항목을 모두 전달하세요');
  for(const n of Object.values(w))if(typeof n!=='number'||!Number.isFinite(n)||n<0||n>1000)fault(422,'점검 가중치는 0~1000 범위로 입력하세요');
  return clone(value);
}
export async function currentPolicy(store, defaults) {
  const rows=await store.rows("SELECT body FROM domain_policy_state WHERE id='active'");
  return rows.length ? JSON.parse(rows[0].body) : {
    revision:0,policy:clone(defaults),policy_digest:await hash(defaults,24),created_at:null,author:'기본 설정',change_note:'배포 기본 기준',
  };
}
export async function candidatePolicy(active, body) {
  if(!body || Object.keys(body).some(k=>!['settings','expected_revision','author','change_note','sample_request'].includes(k)) || !Number.isInteger(body.expected_revision) || body.expected_revision<0)fault(422,'설정과 현재 revision을 전달하세요');
  if(body.expected_revision!==active.revision)fault(409,'다른 팀원이 기준을 변경했습니다. 최신 기준을 다시 불러온 뒤 수정하세요');
  const patch=validateSettings(body.settings), policy={...clone(active.policy),...patch,ranking_weights:{...active.policy.ranking_weights,...patch.ranking_weights}};
  const revision=active.revision+1;
  policy.version=`workbench-r${revision}`;
  return {revision,policy,policy_digest:await hash(policy,24),created_at:now(),author:String(body.author||'팀원').trim().slice(0,80),change_note:String(body.change_note||'').trim().slice(0,500)};
}
export async function savePolicy(store, active, body) {
  if(typeof body.change_note!=='string' || !body.change_note.trim() || body.change_note.length>500 || (body.author!=null && (typeof body.author!=='string' || body.author.length>80)))fault(422,'변경 이유를 1~500자로 입력하세요. 작성자 이름은 80자 이하입니다');
  const next=await candidatePolicy(active,body), serialized=encoded(next);
  const result=await store.db.batch([
    store.stmt("INSERT OR IGNORE INTO domain_policy_state(id,revision,body) VALUES ('active',?,?)",active.revision,encoded(active)),
    store.stmt("INSERT OR IGNORE INTO domain_policy_versions(revision,body) SELECT revision,body FROM domain_policy_state WHERE id='active' AND revision=0"),
    store.stmt("UPDATE domain_policy_state SET revision=?,body=? WHERE id='active' AND revision=?",next.revision,serialized,active.revision),
    store.stmt("INSERT INTO domain_policy_versions(revision,body) SELECT ?,? WHERE EXISTS (SELECT 1 FROM domain_policy_state WHERE id='active' AND revision=? AND body=?) AND NOT EXISTS (SELECT 1 FROM domain_policy_versions WHERE revision=?)",next.revision,serialized,next.revision,serialized,next.revision),
  ]);
  if(result[2].meta.changes!==1)fault(409,'다른 팀원이 기준을 변경했습니다. 최신 기준을 다시 불러온 뒤 수정하세요');
  return next;
}
// Only reclassify calculated evidence. Never fill missing observations or infer causes.
export function applyPolicy(base, policy, digest, source=null, {catalogOnly=false}={}) {
  const ctx=catalogOnly?{...base,analysis:{...base.analysis}}:clone(base), p=policy;
  ctx.policy_version=p.version;ctx.policy_digest=digest;
  if(!catalogOnly)ctx.input_harness.domain_rules=clone(p.domain_rules);
  const dynamic=new Set(['ORDER_QUANTITY_DOWN','LOW_BASELINE_QUANTITY','LARGE_ORDER_INFLUENCE','AD_CLICKS_DOWN','SALES_REPORT_QUANTITY_DOWN']);
  const signals=ctx.analysis.signals.filter(s=>!dynamic.has(s.code));
  const add=(code,kind,metric_ref,evidence_refs=[])=>signals.push({code,kind,metric_ref,evidence_refs});
  const metric=ctx.analysis.orders.initial_quantity;
  if(metric.previous!=null){
    if(compareDecimal(metric.previous,p.minimum_previous_quantity)<0)add('LOW_BASELINE_QUANTITY','data_limitation',null,metric.evidence_refs);
    else if(metric.change_percent!=null && compareDecimal(metric.change_percent,p.quantity_decline_percent)<=0)add('ORDER_QUANTITY_DOWN','observed_change','/analysis/orders/initial_quantity',metric.evidence_refs);
  }
  const large=ctx.analysis.orders.large_order;
  if([large.previous_max_share_percent,large.recent_max_share_percent].some(n=>n!=null && compareDecimal(n,p.large_order_share_percent)>=0))add('LARGE_ORDER_INFLUENCE','observed_change','/analysis/orders/large_order',metric.evidence_refs);
  const clicks=ctx.analysis.advertising.metrics?.clicks;
  if(clicks?.change_percent!=null && compareDecimal(clicks.change_percent,p.quantity_decline_percent)<=0)add('AD_CLICKS_DOWN','observed_change','/analysis/advertising/metrics/clicks',clicks.evidence_refs);
  const q=ctx.analysis.sales_report?.metrics?.paid_quantity;
  if(q?.previous!=null && q.change_percent!=null && compareDecimal(q.previous,p.minimum_previous_quantity)>=0 && compareDecimal(q.change_percent,p.quantity_decline_percent)<=0)add('SALES_REPORT_QUANTITY_DOWN','observed_change','/analysis/sales_report/metrics/paid_quantity',q.evidence_refs);
  const computed=calculate(source||sourceFromContext(base),policy,base,{signalsOnly:catalogOnly});
  if(!catalogOnly)ctx.analysis.marketing=computed.analysis;
  ctx.analysis.signals=[...signals.filter(s=>!s.code.startsWith('MARKETING_')),...computed.signals];
  if(catalogOnly)return ctx;
  if(source?.product_detail_text!=null){ctx.product.detail_text=source.product_detail_text;ctx.product.detail_text_status='available';}
  if(ctx.product.detail_text && ctx.product.detail_text.length>policy.max_detail_chars){ctx.product.detail_text=ctx.product.detail_text.slice(0,policy.max_detail_chars);ctx.product.detail_text_status='truncated';}
  // Legacy figures remain explicitly labelled with their original observation windows.
  // New, configurable period calculations are available under analysis.marketing.

  return ctx;
}
export function applyData(data, active) {
  return {...data,domain:active.policy,contexts:Object.fromEntries(Object.entries(data.contexts).map(([id,c])=>[id,applyPolicy(c,active.policy,active.policy_digest,data.marketing_sources?.[id])]))};
}
export function rank(contexts, policy) {
  return Object.entries(contexts).map(([id,c])=>({product_id:id,name:c.product.name,score:c.analysis.signals.reduce((sum,s)=>sum+Number(policy.ranking_weights[s.code]||0)+marketingWeight(s.code,policy),0),signals:c.analysis.signals.map(s=>s.code)})).sort((a,b)=>b.score-a.score||a.product_id.localeCompare(b.product_id));
}
export function catalogWithPolicy(catalog, bases, active) {
  const rows=rank(bases,active.policy), byId=new Map(rows.map(r=>[r.product_id,r]));
  return {...clone(catalog),policy_version:active.policy.version,policy_digest:active.policy_digest,ranking_basis:`이전 결제 수량 ${active.policy.minimum_previous_quantity}개 이상·변화율 ${active.policy.quantity_decline_percent}% 이하 등 조건별 가중치 합. 확인 우선순위이며 원인·대응 효과 점수가 아님.`,items:catalog.items.map(item=>({...item,score:byId.get(item.product_id)?.score||0,signals:bases[item.product_id]?.analysis.signals||[]})).sort((a,b)=>b.score-a.score||a.product_id.localeCompare(b.product_id))};
}
