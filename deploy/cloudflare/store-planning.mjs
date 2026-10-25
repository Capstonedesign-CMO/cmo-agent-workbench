import {clone, fault, now, compareDecimal} from './core.mjs';
import {encoded} from './storage.mjs';

export const OBJECTIVES={unknown:'미확인',revenue:'전체 매출 확대',profit:'수익성 개선',focus:'주력 상품 육성',capacity:'현재 공급 여력 안에서 운영'};
export const ROLES={unknown:'미확인',core:'상시·주력',seasonal:'시즌',test:'시험할 상품'};
export function defaults(){return {profile:{objective:'unknown',focus_product_ids:[],product_roles:{},notes:''},selection:{minimum_previous_quantity:5,suppress_large_order_decline:true,exclude_not_on_sale:true,focus_weight:3},ad_product_links:[]};}
export async function currentPlanning(db){const rows=await db.rows('SELECT body FROM store_planning WHERE store_id=?','imwood');return rows.length?JSON.parse(rows[0].body):{store_id:'imwood',revision:0,settings:defaults(),updated_at:null,author:'기본 설정',change_note:'팀 검토 전 기본값'};}
const dateOK=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const same=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join()===keys.sort().join();
export function validatePlanning(v,productIds){
 const fail=m=>fault(422,m),ids=new Set(productIds);
 if(!same(v,['profile','selection','ad_product_links'])||!same(v.profile,['objective','focus_product_ids','product_roles','notes'])||!same(v.selection,['minimum_previous_quantity','suppress_large_order_decline','exclude_not_on_sale','focus_weight']))fail('가게 목표·상품 선정·광고 연결 설정 규격을 확인하세요');
 const p=v.profile,s=v.selection;
 if(!Object.hasOwn(OBJECTIVES,p.objective)||!Array.isArray(p.focus_product_ids)||p.focus_product_ids.length>20||new Set(p.focus_product_ids).size!==p.focus_product_ids.length||p.focus_product_ids.some(id=>!ids.has(id))||typeof p.notes!=='string'||p.notes.length>1000||!p.product_roles||Array.isArray(p.product_roles)||typeof p.product_roles!=='object'||Object.entries(p.product_roles).some(([id,role])=>!ids.has(id)||!Object.hasOwn(ROLES,role)))fail('상품·목표·역할은 현재 상품 목록에서 선택하세요');
 for(const k of ['minimum_previous_quantity','focus_weight'])if(typeof s[k]!=='number'||!Number.isFinite(s[k])||s[k]<0||s[k]>(k==='focus_weight'?1000:1000000))fail('상품 선정 수치의 범위를 확인하세요');
 if(typeof s.suppress_large_order_decline!=='boolean'||typeof s.exclude_not_on_sale!=='boolean')fail('상품 선정 조건은 체크 여부로 입력하세요');
 if(!Array.isArray(v.ad_product_links)||v.ad_product_links.length>1000)fail('광고 연결은 최대 천 건입니다');
 for(const l of v.ad_product_links){
  if(!same(l,['ad_id','product_id','valid_from','valid_to','verification','evidence'])||typeof l.ad_id!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(l.ad_id)||!ids.has(l.product_id)||!dateOK(l.valid_from)||!dateOK(l.valid_to)||l.valid_from>l.valid_to||!['verified','current_only','unverified'].includes(l.verification)||typeof l.evidence!=='string'||!l.evidence.trim()||l.evidence.length>1000)fail('광고 ID·상품·적용 기간·확인 근거를 모두 입력하세요');
 }
 for(let i=0;i<v.ad_product_links.length;i++)for(let j=i+1;j<v.ad_product_links.length;j++){const a=v.ad_product_links[i],b=v.ad_product_links[j];if(a.ad_id===b.ad_id&&a.verification==='verified'&&b.verification==='verified'&&a.valid_from<=b.valid_to&&b.valid_from<=a.valid_to)fail('같은 광고의 확인된 적용 기간이 겹칩니다');}
 return clone(v);
}
export async function savePlanning(db,body,productIds){
 const active=await currentPlanning(db);
 if(!same(body,['settings','expected_revision','author','change_note'])||!Number.isInteger(body.expected_revision)||body.expected_revision!==active.revision)fault(409,'최신 가게 설정을 다시 불러온 뒤 저장하세요');
 if(typeof body.author!=='string'||body.author.length>80||typeof body.change_note!=='string'||!body.change_note.trim()||body.change_note.length>500)fault(422,'작성자와 변경 이유를 확인하세요');
 const next={store_id:'imwood',revision:active.revision+1,settings:validatePlanning(body.settings,productIds),updated_at:now(),author:body.author.trim()||'팀원',change_note:body.change_note.trim()},text=encoded(next);
 const result=await db.db.batch([db.stmt('INSERT OR IGNORE INTO store_planning(store_id,revision,body) VALUES (?,?,?)','imwood',active.revision,encoded(active)),db.stmt('UPDATE store_planning SET revision=?,body=? WHERE store_id=? AND revision=?',next.revision,text,'imwood',active.revision),db.stmt('INSERT OR IGNORE INTO store_planning_versions SELECT store_id,revision,body FROM store_planning WHERE store_id=? AND revision=? AND body=?','imwood',next.revision,text)]);
 if(result[1].meta.changes!==1)fault(409,'다른 팀원이 먼저 변경했습니다. 최신 설정을 다시 불러오세요');return next;
}

// Six-decimal fixed point keeps totals exact; missing products never become zero.
const S=1000000n;
function dec(v){const s=String(v);if(!/^-?\d+(\.\d{1,6})?$/.test(s))throw Error('집계 수치 규격 오류');const [a,b='']=s.replace(/^-/,'').split('.');return (BigInt(a)*S+BigInt(b.padEnd(6,'0')))*(s.startsWith('-')?-1n:1n);}
function str(n){const sign=n<0n?'-':'';n=n<0n?-n:n;return sign+String(n/S)+(n%S?'.'+String(n%S).padStart(6,'0').replace(/0+$/,''):'');}
function percent(n,d){if(d===0n)return null;const x=n*100n*S,sign=x<0n?-1n:1n,a=x<0n?-x:x;return str((a/d+(a%d*2n>=d?1n:0n))*sign);}
function aggregate(items,key,label,unit){
 const rows=items.map(p=>p.metrics[key]),ok=rows.length>0&&rows.every(m=>m?.status==='complete'&&m.previous!=null&&m.recent!=null),refs=['E_STORE_CATALOG'];
 if(!ok)return {label,unit,previous:null,recent:null,difference:null,change_percent:null,status:'unavailable',evidence_refs:refs,reason:'전체 상품의 같은 기간 집계가 확보되지 않아 합계를 확정하지 않음'};
 const a=rows.reduce((n,m)=>n+dec(m.previous),0n),b=rows.reduce((n,m)=>n+dec(m.recent),0n);
 return {label,unit,previous:str(a),recent:str(b),difference:str(b-a),change_percent:percent(b-a,a),status:'complete',evidence_refs:refs,reason:a===0n?'이전 합계가 영이므로 변화율 계산 불가':null};
}
export function planCatalog(catalog,contexts,planning,meta=null){
 const {profile,selection,ad_product_links}=planning.settings;
 const items=catalog.items.map(item=>{
  const ctx=contexts[item.product_id],signals=item.signals.map(s=>typeof s==='string'?s:s.code),q=item.metrics.paid_quantity,large=signals.includes('LARGE_ORDER_INFLUENCE'),sparse=q.previous==null||compareDecimal(q.previous,selection.minimum_previous_quantity)<0;
  const reasons=[],suppressed=[];let score=item.score;
  if(sparse)reasons.push('이전 주문이 기준보다 적어 감소율 해석 제한');
  if(large)reasons.push('대량 주문 영향 확인 필요');
  // Rebuild from existing weights, supplied by the catalog, rather than subtracting an unknown weight.
  const weights=item.signal_weights||{};
  score=signals.reduce((n,code)=>{const sales=code==='ORDER_QUANTITY_DOWN'||code==='SALES_REPORT_QUANTITY_DOWN'||/^MARKETING_(REVENUE|ORDERS|UNITS_SOLD)_DOWN$/.test(code);if(sales&&(sparse||(large&&selection.suppress_large_order_decline))){suppressed.push(code);return n;}if(code==='NOT_ON_SALE'||code==='LARGE_ORDER_INFLUENCE')return n;return n+Number(weights[code]||0);},0);
  if(signals.includes('AD_CLICKS_DOWN')&&Number(weights.AD_CLICKS_DOWN||0)>0)reasons.unshift('광고 클릭 감소 확인 필요');
  const focus=profile.focus_product_ids.includes(item.product_id);if(focus){score+=selection.focus_weight;reasons.unshift('판매자가 지정한 주력·시험 상품');}
  const eligible=!(selection.exclude_not_on_sale&&item.sale_status!=='SALE');if(!eligible){score=0;reasons.unshift('판매 상태 확인 대상 · 성장 대응 후보에서 제외');}
  if(!focus&&score>0)reasons.unshift('기준을 통과한 관측 변화 점검');
  if(score===0&&eligible)reasons.push('자동 선정 근거 부족 · 상품을 직접 선택해 점검 가능');
  return {...item,score,selection:{eligible,focus,role:profile.product_roles[item.product_id]||'unknown',low_baseline:sparse,large_order:large,suppressed_signals:suppressed,reasons},advertising_status:ctx?.analysis?.advertising?.status||'unavailable',advertising_linked:(ctx?.analysis?.advertising?.items||[]).some(l=>['verified','current_only'].includes(l.verification))};
 }).sort((a,b)=>b.score-a.score||a.product_id.localeCompare(b.product_id));
 const quantity=aggregate(items,'paid_quantity','최초 주문 수량','개'),amount=aggregate(items,'payment_amount','최초 상품주문 결제금액','원'),mapped=items.filter(p=>['complete','partial'].includes(p.advertising_status)).length,linked=items.filter(p=>p.advertising_linked).length;
 const windows={previous:catalog.previous,recent:catalog.recent};
 const inventory=meta?.ad_inventory||[];
 const flags=[];
 if(quantity.status==='complete'&&amount.status==='complete'&&dec(quantity.difference)<0n&&dec(amount.difference)>0n)flags.push({code:'QUANTITY_DOWN_AMOUNT_UP',message:'수량은 줄고 결제금액은 늘었음 · 상품 구성·대량 주문 확인 필요'});
 if(profile.objective==='unknown')flags.push({code:'GOAL_UNKNOWN',message:'가게 목표와 주력·시험 상품을 먼저 확인하세요'});
 if(linked===0)flags.push({code:'AD_MAPPING_REQUIRED',message:'상품별 광고 지표 미연결 · 유입 부족과 구매 전환 문제를 구분할 수 없음'});
 if(linked>0&&mapped===0)flags.push({code:'AD_STATS_INCOMPLETE',message:'광고 상품 연결 완료 · 비교 기간의 광고 실적 확보 여부를 확인하세요'});
 const directions={unknown:['confirm_goal','목표와 주력·시험 상품을 먼저 확인합니다.'],revenue:['sales_and_acquisition_review','주문·결제금액·상품 구성과 확보한 광고 반응을 함께 확인합니다.'],profit:['profit_inputs_required','매출 확대보다 비용·원가·허용 예산을 확인하고 효율을 비교합니다.'],focus:['focused_product_experiment','판매자가 지정한 상품에서 작은 실행 가설을 검토합니다.'],capacity:['operating_conditions_review','공급 여력·납기·가능한 작업을 확인하고 운영 조건과 충돌하지 않는 대응을 검토합니다.']};
 const [direction,message]=directions[profile.objective];
 const overview={revision:planning.revision,profile:clone(profile),selection_policy:clone(selection),periods:windows,metrics:{quantity,amount},product_count:items.length,products_with_recent_quantity:quantity.status==='complete'?items.filter(p=>dec(p.metrics.paid_quantity.recent)>0n).length:null,products_with_ad_data:mapped,products_with_ad_links:linked,flags,diagnosis:{status:mapped===0?'measurement_first':'partial_measurement',direction,message:message+' 주문만으로 유입·구매 전환의 원인을 확정하지 않습니다.',basis:'판매자가 정한 목표에 따른 점검 방향 · 자동으로 확정한 문제 원인이 아님'},scope_note:'현재 수집 목록의 상품별 최초 주문 집계 합계. 취소·환불 반영 순매출·전체 고유 주문 건수·이익과 다름.',mapping:{saved_links:ad_product_links.length,applied_revision:meta?.mapping_revision??null,current_revision:planning.revision,inventory_status:meta?.ad_inventory?'collected':'awaiting_collector_update',ads_count:inventory.length,automatic_links:inventory.filter(a=>a.product_link).length,store_ads_count:inventory.filter(a=>!a.product_link&&a.landing_urls.some(u=>/^https?:\/\/(?:m\.)?smartstore\.naver\.com\/[^/]+\/?$/.test(u))).length},evidence_ref:'E_STORE_CATALOG'};
 return {...catalog,items,store_overview:overview,planning,ad_inventory:inventory,ranking_basis:'가게 목표와 판매자 지정 상품을 반영. 적은 주문·대량 주문의 감소 신호를 구분하고, 판매 상태 점검을 성장 후보와 분리. 가게 판단 화면에서 팀 기준 수정 가능.'};
}
export function planningContext(data,catalog,pid){
 const out=clone(data),c=out.contexts[pid];
 c.analysis.store_planning={...clone(catalog.store_overview),selected_product:clone(catalog.items.find(p=>p.product_id===pid)?.selection||{})};
 c.evidence.push({evidence_id:'E_STORE_CATALOG',source:'collector_catalog:'+catalog.snapshot_id,fields:['/analysis/store_planning'],period:catalog.recent,collected_at:catalog.product_snapshot_at,note:catalog.store_overview.scope_note});
 return out;
}
