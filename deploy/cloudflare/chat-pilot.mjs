// Seller-confirmed pilot records. Does not mutate Commerce/Ad APIs or invoke models.
import {adLinksCover,adStats,windowTotal} from './mvp-v2.mjs';
import {ACTION_CATALOG} from './generated/action-catalog-v05.mjs';
import {stateVector,reviewedFeedbackCase} from './action-feedback.mjs';

const TYPES=new Set(['note','applied','deferred','rejected','reviewed','content_brief']);
export class ChatError extends Error{constructor(message,status=400){super(message);this.status=status;}}
export const koreaDay=(now=new Date())=>now.toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
const fail=(text,status=400)=>{throw new ChatError(text,status);};
function day(value){return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
const text=(value,max)=>typeof value==='string'&&value.trim().length<=max?value.trim():fail('입력 길이와 형식을 확인해 주세요.');
const orderCheck='적용 전후 상품 주문 수량을 비교해요.';
const adCheck='연결이 확인된 상품의 광고비·클릭·광고 구매를 함께 비교해요.';
export function ownerMeasurement(actionId){
 if(['CT01','CT03','CT07'].includes(actionId))return {detail:'바꾼 검색어를 남기고 같은 검색 조건에서 상품의 자연검색 노출 여부와 순위를 확인해요. 검색어별 방문 수는 현재 자동 수집하지 않아요.',manual:true};
 if(actionId==='CT02')return {detail:'상품명 변경 후 광고 클릭률과 노출·구매를 비교해요. 자연검색 노출·순위는 같은 검색 조건으로 직접 확인해 주세요.',manual:true,ad:true,ctr:true};
 if(['AD05','AD06','AD07','AD08'].includes(actionId))return {detail:'대상 검색어·키워드를 남기고 광고주센터에서 해당 항목의 클릭·비용을 확인해요. 자동 집계는 상품 전체 광고비·구매·ROAS를 비교해요.',manual:true,ad:true,roas:true};
 if(['AD09','AD10'].includes(actionId))return {detail:'바꾼 기기·요일·시간대의 ROAS를 광고주센터에서 확인해요. 자동 집계는 상품 전체 광고비·구매·ROAS를 비교해요.',manual:true,ad:true,roas:true};
 if(['AD11','AD12','CT06'].includes(actionId))return {detail:'상품과 연결된 광고의 클릭률·노출·클릭·구매가 어떻게 달라졌는지 비교해요.',ad:true,ctr:true,cvr:true};
 if(['AD03','AD04'].includes(actionId))return {detail:'클릭당 광고비(CPC)·노출·광고 구매·ROAS를 비교해요. 검색 순위는 관리자 화면에서 직접 확인해 주세요.',ad:true,cpc:true,roas:true};
 if(actionId.startsWith('AD'))return {detail:adCheck+' 광고비 대비 전환매출(ROAS)도 확인해요.',ad:true,roas:true};
 if(actionId==='CH07')return {detail:'홍보글의 전용 상품 링크로 유효 클릭을 확인해요. 조회수가 있어야 클릭률을 계산할 수 있어요.',manual:true};
 if(['CT04','CT05','CT08','CT09','CT10','CH02','CH05','CH06','PR04','PR05','PR06','PR08','OP01','OP02','OP03','OP04','OP05','OP06'].includes(actionId))return {detail:`상품 주문 수량은 자동 비교해요. ${ACTION_CATALOG.actions.find(a=>a.id===actionId)?.follow_up_description||'작업별 세부 결과'}는 관리자 화면에서 확인한 내용을 함께 남겨 주세요.`,manual:true};
 if(actionId.startsWith('OB'))return {detail:'자료 확인 결과와 연결·누락 상태를 기록해요. 설정을 바꾼 성과로 집계하지 않아요.',manual:true};
 return {detail:orderCheck};
}
export async function prepareChatEvent(input,overview,events=[],now=new Date(),{ownerPilot=false}={}){
 if(!input||Array.isArray(input)||!(ownerPilot?['offered','checked','applied','rejected'].includes(input.type):TYPES.has(input.type)))fail('기록 종류를 확인해 주세요.');
 if(typeof input.request_id!=='string'||!/^[-a-zA-Z0-9_]{8,100}$/.test(input.request_id))fail('요청 식별값을 확인해 주세요.');
 const offer=ownerPilot&&input.type!=='offered'?events.find(e=>e.pilot==='imwood-owner-v1'&&e.id===input.offer_id&&e.type==='offered'):null;
 if(ownerPilot&&input.type!=='offered'&&(!offer||offer.store_id!==overview?.store?.id||offer.product_id!==input.product_id||offer.action_id!==input.action_id||offer.snapshot_id!==input.snapshot_id))fail('추천 카드를 다시 열어 주세요.',409);
 if(!overview?.store?.id||!offer&&input.snapshot_id!==overview.snapshot.id)fail('상품 자료가 바뀌었어요. 새 자료를 확인한 뒤 기록해 주세요.',409);
 const note=text(input.note,2000);if(!note)fail('적용 내용이나 이유를 입력해 주세요.');
 const today=koreaDay(now),parent=events.find(e=>e.id===input.parent_id&&e.store_id===overview.store.id&&e.type==='applied');
 const product=overview.top3.find(p=>p.product_id===input.product_id);
 const candidate=product?.comparison_candidates?.find(a=>a.id===input.action_id)||product?.actions?.find(a=>a.id===input.action_id);
 if(input.type==='reviewed'){
  if(!parent||parent.product_id!==input.product_id||parent.action_id!==input.action_id)fail('결과를 확인할 적용 기록이 없습니다.');
 }else if(!offer){
  if(!product)fail('현재 추천 목록의 상품을 선택해 주세요.');
  if(input.type!=='content_brief'&&!candidate)fail('해당 상품의 작업 후보를 선택해 주세요.');
 }
 let applied_on=null,followup_on=null;
 if(input.type==='applied'){
  if(!day(input.applied_on)||input.applied_on>today)fail('실제로 적용한 날짜를 확인해 주세요.');
  if(!day(input.followup_on)||input.followup_on<input.applied_on)fail('결과 확인일은 적용일 이후로 정해 주세요.');
  applied_on=input.applied_on;followup_on=input.followup_on;
 }
 if(input.type==='deferred'){
  if(!day(input.followup_on)||input.followup_on<today)fail('다시 확인할 날짜를 정해 주세요.');
  followup_on=input.followup_on;
 }
 const channel=input.type==='content_brief'?input.channel:null;
 if(channel&&!['blog','threads','instagram'].includes(channel))fail('홍보 채널을 확인해 주세요.');
 if(input.type==='content_brief'&&!channel)fail('홍보 채널을 선택해 주세요.');
 const canonical={store_id:overview.store.id,type:input.type,product_id:input.product_id,action_id:input.type==='content_brief'?null:input.action_id,note,applied_on,followup_on,parent_id:input.type==='reviewed'?parent.id:null,channel,snapshot_id:input.snapshot_id,...(ownerPilot?{pilot:'imwood-owner-v1',offer_id:offer?.id??null}:{})};
 const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical))))].map(x=>x.toString(16).padStart(2,'0')).join('');
 const existing=events.find(e=>e.id===input.request_id);
 if(existing){if(existing.request_hash!==hash)fail('같은 요청 번호에 다른 내용이 들어왔습니다.',409);return existing;}
 if(input.type==='reviewed'&&events.some(e=>e.type==='reviewed'&&e.parent_id===parent.id))fail('이미 결과 확인 메모가 저장된 적용 기록입니다.',409);
 if(input.type==='reviewed'&&!chatFollowups(events,overview,today).some(f=>f.event.id===parent.id&&f.ready))fail('결과 확인일과 적용 후 새 수집 자료를 먼저 확인해 주세요.',409);
 const event={schema:'chat-pilot.event.v1',id:input.request_id,store_id:overview.store.id,created_at:now.toISOString(),request_hash:hash,...canonical,
  product_name:offer?.product_name||product?.name||parent.product_name,action: offer?.action||(candidate?{id:candidate.id,name:candidate.name,task_kind:candidate.task_kind,steps:candidate.steps,conditions:candidate.conditions,follow_up:candidate.follow_up,evidence_refs:candidate.evidence_refs}:parent?.action||null),
  source:offer?.source||{snapshot:overview.snapshot,periods:overview.periods,metrics:product?.metrics||null,ad_period:product?.ad_period||null,feedback_state:stateVector(product)},
  origin:input.type==='offered'?'system_offer':'seller_confirmed',store_write:false};
 if(input.type==='reviewed'){
  const before={start:pilotDayOffset(parent.applied_on,-7),end:pilotDayOffset(parent.applied_on,-1)},after={start:pilotDayOffset(parent.applied_on,1),end:pilotDayOffset(parent.applied_on,7)};
  const daily=overview.pilot_observations?.[parent.product_id]?.orders;
  const previous=windowTotal(daily,before.end,7,r=>r?.initial_quantity),recent=windowTotal(daily,after.end,7,r=>r?.initial_quantity);
  const memory=reviewedFeedbackCase({applied:parent,review:event,before,after,previous,recent,snapshot_id:overview.snapshot.id});
  if(memory)event.feedback_case=memory;
 }
 return event;
}
export function chatFollowups(events,overview,today=koreaDay()){
 const reviews=new Set(events.filter(e=>e.type==='reviewed').map(e=>e.parent_id));
 const latest=new Map();for(const e of events)if(['applied','deferred','rejected'].includes(e.type))latest.set(e.product_id+':'+e.action_id,e);
 return [...latest.values()].filter(e=>e.type==='applied'&&!reviews.has(e.id)).map(e=>{
  const product=overview.top3.find(p=>p.product_id===e.product_id),newer=overview.snapshot.id!==e.source.snapshot.id&&overview.snapshot.end>e.source.snapshot.end&&overview.snapshot.end>e.applied_on;
  const due=e.followup_on<=today,ready=due&&newer&&!!product;
  return {event:e,due,ready,reason:!due?'확인일 전입니다.':!newer?'적용 후의 새 수집 자료를 기다리고 있어요.':!product?'현재 Top3에서 빠진 상품입니다. 전체 상품 조회 연결이 필요해요.':'새 자료가 도착했어요. 변화와 함께 바뀐 조건을 확인해 주세요.',current:ready?{metrics:product.metrics,ad_period:product.ad_period,snapshot:overview.snapshot,periods:overview.periods}:null};
 });
}
export function chatMetrics(events){
 const decisions=events.filter(e=>['applied','deferred','rejected'].includes(e.type));
 return {applied:decisions.filter(e=>e.type==='applied').length,deferred:decisions.filter(e=>e.type==='deferred').length,rejected:decisions.filter(e=>e.type==='rejected').length,notes:events.filter(e=>e.type==='note').length,reviewed:events.filter(e=>e.type==='reviewed').length,content_briefs:events.filter(e=>e.type==='content_brief').length,definition:'판매자가 확인해 저장한 기록 건수. 적용률·성과 향상 점수가 아닙니다.'};
}
export const OWNER_PILOT_DAYS=7;
export function pilotDayOffset(date,days){
 return new Date(Date.parse(date+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
}
export function ownerPilotResults(events,overview){
 const rows=events.filter(e=>e.pilot==='imwood-owner-v1');
 const offers=rows.filter(e=>e.type==='offered');
 const decisions=rows.filter(e=>e.type!=='offered');
 const outcomes=decisions.filter(e=>e.type==='applied').map(event=>{
  const date=event.applied_on, days=OWNER_PILOT_DAYS;
  const measurement=event.action?.measurement||ownerMeasurement(event.action_id);
  const before={start:pilotDayOffset(date,-days),end:pilotDayOffset(date,-1)};
  const after={start:pilotDayOffset(date,1),end:pilotDayOffset(date,days)};
  if(overview.snapshot.end<after.end)return {event,before,after,measurement,status:'waiting'};
  const history=overview.pilot_observations?.[event.product_id];
  const orders=[before,after].map(({end})=>windowTotal(history?.orders,end,days,r=>r?.initial_quantity));
  // Require the same verified ad-to-product mapping across both periods and the application date.
  const ad=measurement.ad&&adLinksCover(history?.advertising,event.product_id,before.start,after.end)
   ? [before,after].map(({end})=>adStats(history.advertising,event.product_id,end,days)):[];
  const completeOrders=orders.every(value=>value!=null)?orders:null;
  const completeAds=ad.length&&ad.every(Boolean)?ad:null;
  const primaryObserved=!measurement.manual&&(measurement.ad?!!completeAds&&(!measurement.ctr||completeAds.every(a=>a.ctr!=null)):!!completeOrders);
  return {event,before,after,measurement,primary_observed:primaryObserved,status:completeOrders||completeAds?'observed':'missing',orders:completeOrders,ad:completeAds,snapshot_id:overview.snapshot.id};
 });
 return {served:offers.length,apply_eligible:offers.filter(e=>e.can_apply).length,responded:new Set(decisions.map(e=>e.offer_id)).size,checked:decisions.filter(e=>e.type==='checked').length,
  applied:outcomes.length,skipped:decisions.filter(e=>e.type==='rejected').length,observed:outcomes.filter(e=>e.status==='observed').length,primary_observed:outcomes.filter(e=>e.primary_observed).length,outcomes};
}
export async function readChatEvents(db,storeId){const rows=await db.prepare('SELECT body FROM cmo_chat_events WHERE store_id=? ORDER BY created_at DESC, rowid DESC LIMIT 500').bind(storeId).all();return rows.results.map(r=>JSON.parse(r.body)).reverse();}
export async function handleChatEvents(request,db,overview){
 try{
  if(!['GET','POST'].includes(request.method))return {status:405,body:{detail:'지원하지 않는 요청입니다.'}};
  if(!overview)return {status:409,body:{detail:'수집 자료를 먼저 연결해 주세요.'}};
  const events=await readChatEvents(db,overview.store.id);
  if(request.method==='GET')return {status:200,body:{events,followups:chatFollowups(events,overview),metrics:chatMetrics(events),storage:'server',source_mode:'live',snapshot_id:overview.snapshot.id}};
  const raw=await request.text();if(raw.length>12000)throw new ChatError('기록 크기 제한을 초과했습니다.',413);
  let input;try{input=JSON.parse(raw);}catch{throw new ChatError('JSON 형식을 확인해 주세요.');}
  const event=await prepareChatEvent(input,overview,events);
  await db.prepare('INSERT INTO cmo_chat_events(id,store_id,created_at,request_hash,body) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING').bind(event.id,event.store_id,event.created_at,event.request_hash,JSON.stringify(event)).run();
  const saved=await db.prepare('SELECT body FROM cmo_chat_events WHERE id=?').bind(event.id).first();
  if(!saved)throw new Error('CHAT_INSERT_FAILED');
  const value=JSON.parse(saved.body);if(value.request_hash!==event.request_hash||value.store_id!==overview.store.id)throw new ChatError('같은 요청 번호의 내용이 다릅니다.',409);
  return {status:200,body:{event:value,storage:'server'}};
 }catch(e){if(e instanceof ChatError)return {status:e.status,body:{detail:e.message}};console.error('CHAT_EVENT_STORAGE_UNAVAILABLE',e.name);return {status:503,body:{detail:'피드백 저장소 연결을 확인해 주세요. 저장되지 않았습니다.'}};}
}
