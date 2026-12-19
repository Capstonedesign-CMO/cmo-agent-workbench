// Kakao Skill v2.0 adapter. Precomputed recommendations in; native Kakao messages out.
// No LLM, store mutation, outbound messaging, HTML forms or imaginary platform widgets.
import {prepareChatEvent,chatFollowups,koreaDay,ownerPilotResults,ownerMeasurement,OWNER_PILOT_DAYS,pilotDayOffset} from './chat-pilot.mjs';
import {safeImageURL} from './product-visual.mjs';
import {actionGuides,isGuideImage} from './kakao-guides.mjs';
import {storeBrief,briefTasks} from './kakao-store-brief.mjs';
import {sellerActionPlan,proposalFollowup} from './kakao-action-plan.mjs';
import {contentChannels,draftPages,draftText} from './kakao-content.mjs';
import {sellerFeedbackTurn} from './kakao-seller-feedback.mjs';
import {sellerRecordGuide,hasRecordPlaceholders} from './kakao-record-guide.mjs';
import {buildExecutionPlan,dailyStoreSummary} from './kakao-execution-plan.mjs';
import {dailyRecommendationGroups,recommendationObservation,recommendationDisplay} from './kakao-recommendation-tracking.mjs';
const cut=(v,n)=>[...String(v??'')].slice(0,n).join('');
const productLabel=(name,n)=>[...name].length<=n?name:`${cut(name,n-15)}…${[...name].slice(-14).join('')}`;
const simple=text=>({simpleText:{text:cut(text,950)}});
const button=(label,cmd,args={})=>({label:cut(label,14),action:'message',messageText:label,extra:{cm_cmd:cmd,...args}});
const link=(label,url)=>({label:cut(label,14),action:'webLink',webLinkUrl:url});
const card=(title,description,buttons=[])=>({textCard:{title:cut(title,48),description:cut(description,340),buttons:buttons.slice(0,3),buttonLayout:'vertical'}});
export function productCard(product,description,buttons=[]){
 const title=cut(product.name,48),imageUrl=safeImageURL(product.image_url);
 return imageUrl?{basicCard:{title,description:cut(description,230),thumbnail:{imageUrl,altText:title,fixedRatio:true},buttons:buttons.slice(0,2),buttonLayout:'horizontal'}}:card(title,description,buttons);
}
const reply=(outputs,quickReplies=[])=>({version:'2.0',template:{outputs,quickReplies}});
const fixedMenuLabels=new Set(['크모 메뉴','가게 현황','가게 현황·추천 작업','오늘의 제안','오늘 해볼 한 가지','홍보글 만들기','작업 기록·성과 확인','기록·결과']);
export function kakaoCardNavigation(outputs, buttons=[],{showMenu=false,preserveText=true}={}) {
 const rootCommands=new Set(['home','today','content','owner_results']);
 const contextual=buttons.filter(b=>showMenu||(!(fixedMenuLabels.has(b.label)&&(!b.extra?.cm_cmd||rootCommands.has(b.extra.cm_cmd)))&&!(b.extra?.cm_cmd==='owner_feedback'&&!b.extra.offer_id&&!b.extra.job_id&&!b.extra.feedback_id)));
 const next=[...outputs], remaining=[...contextual], last=next.at(-1);
 if(!preserveText&&remaining.length&&last?.simpleText&&[...last.simpleText.text].length<=340){
  next[next.length-1]=card('',last.simpleText.text,remaining.splice(0,3));
 }else if(remaining.length&&(last?.listCard||last?.textCard)){
  const type=last.listCard?'listCard':'textCard';
  const existing=last[type].buttons;
  next[next.length-1]={[type]:{...last[type],buttons:[...existing,...remaining.splice(0,3-existing.length)]}};
 }
 while(remaining.length&&next.length<3)next.push(card(showMenu?'크모 기능':'이어서 하기','',remaining.splice(0,3)));
 return {version:'2.0',template:{outputs:next}};
}
const ownerMenu=()=>[button('가게 현황·추천 작업','today'),button('홍보글 만들기','content'),button('작업 기록·성과 확인','owner_results'),button('피드백 남기기','owner_feedback')];
const homeButton=()=>button('크모 메뉴','home');
const draftFailed='홍보글을 작성하지 못했어요. 잠시 뒤 홍보글 만들기에서 다시 시도해 주세요.';
export function kakaoDraftReply(job, page=0) {
 if(job.status!=='done')return kakaoCardNavigation([simple(draftFailed)],ownerMenu());
 const {result,sample}=JSON.parse(job.output);
 const pages=draftPages(draftText(result));
 const start=Number.isInteger(page)&&page>=0&&page<pages.length?page:0;
 const header=[sample?'개발용 예시':'홍보글 초안',contentChannels.get(job.channel)].join(' · ');
 const buttons=[];
 if(start>0)buttons.push(button('이전 부분','content_status',{id:job.id,page:Math.max(0,start-2)}));
 if(start+2<pages.length)buttons.push(button('다음 부분','content_status',{id:job.id,page:start+2}));
 else buttons.push(button('게시했어요','content_posted',{id:job.id}),button('사용 안 할게요','content_unused',{id:job.id}));
 return validateKakaoResponse(kakaoCardNavigation([
  simple(header+'\n\n'+pages[start]),
  ...pages.slice(start+1,start+2).map(simple),
 ],buttons.length?[...buttons,button('피드백 남기기','owner_feedback',{job_id:job.id}),homeButton()]:ownerMenu()));
}
const menuButtons=()=>[button('가게 현황','today'),button('진행 중','progress'),button('결과 확인','results'),button('홍보글 준비','content')];
const plus=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const validDay=s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const names={applied:'적용',deferred:'보류',rejected:'부적합',note:'의견',reviewed:'결과 확인',content_brief:'홍보 기획안'};
const pool=p=>p.comparison_candidates||p.actions||[];
const number=v=>v==null?'미확인':Number(v).toLocaleString('ko-KR',{maximumFractionDigits:1});
const rootCommands=new Map(Object.entries({'시작':'home','처음':'home','메뉴':'home','오늘의 제안':'today','오늘 할 일':'today','진행 중':'progress','결과 확인':'results','홍보글 준비':'content','취소':'cancel','답변 확인':'qa_status','확인하고 저장':'confirm','적용 기록':'applied','보류':'deferred','맞지 않아요':'rejected','의견 남기기':'note','확인 결과 남기기':'note','근거·작업 순서':'evidence','진행상태 남기기':'status'}));
const appliedDayOffsets=new Map([['오늘 적용',0],['어제 적용',-1]]);
const followupDayOffsets=new Map([['3일 뒤',3],['7일 뒤',7],['14일 뒤',14]]);
const guideCommands=new Map([['그림으로 보기',0],['1단계 보기',0],['2단계 보기',1],['3단계 보기',2]]);
rootCommands.set('가게 현황','today');
rootCommands.set('가게 현황·추천 작업','today');
rootCommands.set('첫 작업 보기','qa_first_action');
const ownerCommands=new Map([['기록·결과','owner_results'],['작업 기록·성과 확인','owner_results'],['작업 방법','owner_steps'],['확인했어요','owner_checked'],['적용했어요','owner_applied'],['이번엔 안 할게요','owner_skipped'],['상품명으로 찾기','content_search'],['초안 확인','content_status'],['홍보글 기록','content_records'],['게시했어요','content_posted'],['사용 안 할게요','content_unused'],['오늘 게시','content_post_today'],['어제 게시','content_post_yesterday']]);
rootCommands.set('홍보글 만들기','content');
rootCommands.set('전체 상품 보기','content_catalog');
rootCommands.set('오늘 해볼 한 가지','today');
ownerCommands.set('기록 예시 보기','owner_record_help');
ownerCommands.set('상품번호만 보기','owner_product_number');
function ownerWebUrl(origin,screen,parameters={}){
 const url=new URL('/mvp',origin);
 for(const [key,value] of Object.entries(parameters))url.searchParams.set(key,value);
 url.hash=screen;
 return url.href;
}
const ownerActionName=action=>action.id==='OB02'?'판매·운영 상황 확인':action.task_kind==='data_check'&&!['OB01','OB03','AD14'].includes(action.id)?`${action.name} 전 확인`:action.name;
export function recentQaContext(session,overview,now){
 const context=session.qa_context;
 return context?.snapshot_id===overview.snapshot.id&&now.getTime()-context.at<20*60*1000?context:null;
}
export function preferredAction(product,actionId){
 return (product?.comparison_candidates||product?.actions||[])
  .find(action=>action.id===actionId&&action.readiness?.status!=='blocked')||product?.actions[0];
}
function actionChoices(product){
 const ordered=new Map();
 for(const action of (['jev_score','single_candidate'].includes(product.selector?.method)?product.actions:[...product.actions,...pool(product)])){
  if(action.readiness?.status!=='blocked'&&!ordered.has(action.id))ordered.set(action.id,action);
 }
 return [...ordered.values()].slice(0,4);
}
export function firstCheck(action){
 const missing=action.required_facts?.find(fact=>fact.status!=='observed');
 if(missing)return [missing.check_at,missing.label+' 확인'].filter(Boolean).join(' · ');
 return action.steps?.[0]||action.conditions?.[0]||'작업 순서와 운영 조건을 확인해 주세요.';
}
export function kakaoCommand(payload,ownerPilot=false){
 const extra=payload?.action?.clientExtra||{};
 const utterance=cut(payload?.userRequest?.utterance,2000).trim();
 const cmd=typeof extra.cm_cmd==='string'?extra.cm_cmd:ownerPilot&&['피드백','피드백 남기기','의견 남기기'].includes(utterance)?'owner_feedback':rootCommands.get(utterance)||(ownerPilot?ownerCommands.get(utterance):undefined)||(guideCommands.has(utterance)?'guide':undefined);
 return ownerPilot&&cmd==='daily_action'?'today':cmd;
}
export function validateKakaoResponse(value){
 if(value.version==='2.0'&&value.useCallback===true&&!value.template)return value;
 if(value.version!=='2.0'||!Array.isArray(value.template?.outputs)||value.template.outputs.length<1||value.template.outputs.length>3)throw Error('KAKAO_OUTPUT_COUNT');
 const checkButton=(b)=>{if(!b.label||[...b.label].length>14)throw Error('KAKAO_BUTTON_LABEL');if(b.action==='message'){if(!b.messageText)throw Error('KAKAO_MESSAGE');}else if(b.action==='webLink'){if(!/^https:\/\//.test(b.webLinkUrl))throw Error('KAKAO_LINK');}else throw Error('KAKAO_ACTION');};
 if((value.template.quickReplies?.length||0)>10)throw Error('KAKAO_QUICK_REPLY_COUNT');
 for(const b of value.template.quickReplies||[])checkButton(b);
 for(const o of value.template.outputs){
  if(o.simpleText){if([...o.simpleText.text].length>1000)throw Error('KAKAO_TEXT_LENGTH');}
  else if(o.textCard){const c=o.textCard;if([...c.title].length>50||[...c.title,...c.description].length>400||c.buttons.length>3||c.buttonLayout!=='vertical')throw Error('KAKAO_CARD_LIMIT');c.buttons.forEach(checkButton);}
  else if(o.basicCard){const c=o.basicCard;const imageUrl=c.thumbnail?.imageUrl;if(!(safeImageURL(imageUrl)||isGuideImage(imageUrl))||[...c.title].length>50||[...c.description].length>230||c.buttons.length>2||c.buttonLayout!=='horizontal')throw Error('KAKAO_PHOTO_CARD');c.buttons.forEach(checkButton);}
  else if(o.listCard){const c=o.listCard;if(!c.header.title||c.items.length<1||c.items.length>5)throw Error('KAKAO_LIST_LIMIT');for(const x of c.items){checkButton({label:cut(x.title,14),action:x.action,messageText:x.messageText});if(x.imageUrl&&!safeImageURL(x.imageUrl))throw Error('KAKAO_PHOTO_URL');}if((c.buttons?.length||0)>3)throw Error('KAKAO_LIST_BUTTONS');(c.buttons||[]).forEach(checkButton);}
  else throw Error('KAKAO_UNSUPPORTED_COMPONENT');
 }
 return value;
}
function list(title,rows){return {listCard:{header:{title:cut(title,40)},items:rows.slice(0,5).map(r=>{
 const imageUrl=safeImageURL(r.imageUrl);
 return {title:cut(r.title,40),description:cut(r.description,75),action:'message',messageText:r.message,extra:r.extra,...(imageUrl?{imageUrl}:{})};
}),buttons:[],buttonLayout:'vertical'}};}
export async function kakaoTurn({payload,session={},overview,events=[],now=new Date(),publicOrigin='https://cmo-agent-workbench.jip-search.workers.dev',decisionOnly=false,guideOrigin,ownerPilot=false,drafts}){
 if(ownerPilot)return ownerKakaoTurn({payload,session,overview,events,now,publicOrigin,guideOrigin,drafts});
 const utterance=cut(payload?.userRequest?.utterance,2000).trim(),today=koreaDay(now),state=structuredClone(session);
 let event=null,cmd=kakaoCommand(payload),extra=payload?.action?.clientExtra||{};
 const menu=()=>decisionOnly?menuButtons().slice(0,3):menuButtons();
 if(!overview?.snapshot?.id)return {response:reply([simple('스토어 자료를 아직 연결하지 못했어요. 잠시 후 오늘의 제안을 다시 눌러 주세요.')],menu()),session:state,event};
 const finish=(response)=>({response:validateKakaoResponse(response),session:state,event});
 if(state.draft&&Date.parse(state.draft.expires_at)<now.getTime()){delete state.draft;return finish(reply([simple('작성 중이던 기록의 시간이 지났어요. 상품을 다시 선택해 주세요.')],menu()));}
 if(cmd==='confirm'&&extra.token&&extra.token===state.last_confirmed?.token)return finish(state.last_confirmed.response);
 const selected=()=>{const s=state.selected;if(!s||s.snapshot_id!==overview.snapshot.id)return null;const p=overview.top3.find(p=>p.product_id===s.product_id),a=p&&pool(p).find(a=>a.id===s.action_id);return p&&a?{p,a}:null;};
 const choose=()=>reply([simple('먼저 오늘의 제안에서 상품과 작업을 선택해 주세요.')],menu());
 const expired=()=>{delete state.draft;delete state.selected;return finish(reply([simple('수집 자료가 바뀌었어요. 이전 카드의 내용을 저장하지 않고 새 상품 선택으로 안내할게요.')],menu()));};
 if(cmd==='qa_first_action'&&!state.draft){
  const context=recentQaContext(state,overview,now);
  if(!context)return finish(choose());
  const product=context.product_id==null?overview.top3[0]:overview.top3.find(p=>p.product_id===context.product_id);
  const actionId=context.product_id!=null&&state.selected?.product_id===context.product_id?state.selected.action_id:null;
  const action=preferredAction(product,actionId);
  if(!action)return finish(choose());
  cmd='action';
  extra={snapshot_id:overview.snapshot.id,product_id:product.product_id,action_id:action.id};
 }
 const promptFollow=()=>reply([simple('언제 다시 확인할까요? 작업·판매 주기에 맞춰 선택하거나 YYYY-MM-DD로 입력해 주세요.')],[button('3일 뒤','followup',{days:3}),button('7일 뒤','followup',{days:7}),button('14일 뒤','followup',{days:14}),button('취소','cancel')]);
 const confirmDraft=()=>{const d=state.draft;d.stage='confirm';const p=overview.top3.find(p=>p.product_id===d.product_id);return reply([card(`${names[d.type]} 기록 확인`,`${cut(p?.name||d.product_name,45)}\n${d.action_name||''}\n${d.note}\n${d.applied_on?'적용일 '+d.applied_on+'\n':''}${d.followup_on?'다음 확인 '+d.followup_on:''}${d.channel?'홍보 채널 '+d.channel:''}`,[button('확인하고 저장','confirm',{token:d.id}),button('취소','cancel')])]);};
 if(cmd==='cancel'){delete state.draft;return finish(reply([simple('작성 중인 내용은 저장하지 않았어요.')],menu()));}
 if(['home','today','progress','results','content'].includes(cmd))delete state.draft;
 if(cmd==='home'||(!utterance&&!cmd))return finish(reply([simple(decisionOnly?'크모 개발용 예시 자료예요. 오늘의 제안을 누르거나 예시 상품의 주문·광고를 물어보세요.':'사장님, 무엇을 확인할까요? 상품·작업을 고른 뒤 적용·보류와 의견을 남길 수 있어요.')],menu()));
 if(decisionOnly&&['content','content_product','channel'].includes(cmd))return finish(reply([simple('현재 개발 채널에서는 추천과 데이터 질문을 테스트할 수 있어요.')],menu()));
 if(cmd==='today'){
  const rows=overview.top3.filter(p=>{const a=p.actions[0],e=events.filter(e=>e.product_id===p.product_id&&e.action_id===a?.id&&['applied','deferred','rejected'].includes(e.type)).at(-1);return !e||e.type==='deferred'&&e.followup_on<=today||e.type==='rejected'&&e.source.snapshot.id!==overview.snapshot.id||e.type==='applied'&&events.some(r=>r.type==='reviewed'&&r.parent_id===e.id)&&e.source.snapshot.id!==overview.snapshot.id;});
  const lead=`${overview.store.name} · ${overview.snapshot.end} 기준`;
  return finish(reply(rows.length?[simple(lead),list('먼저 확인할 상품',rows.map((p,i)=>({title:`${i+1}. ${cut(p.name,35)}`,description:p.primary.reason,imageUrl:p.image_url,message:`${i+1}번 상품 보기`,extra:{cm_cmd:'product',product_id:p.product_id,snapshot_id:overview.snapshot.id}})))]:[simple(lead+'\n새로 점검할 상품이 없어요. 진행 중인 작업이나 결과를 확인할 수 있어요.')],menu()));
 }
 if(cmd==='content')return finish(reply(overview.top3.length?[list('홍보할 상품 선택',overview.top3.map((p,i)=>({title:cut(p.name,40),description:'목적·소구점 기획안 작성',message:`${i+1}번 상품 홍보`,extra:{cm_cmd:'content_product',product_id:p.product_id,snapshot_id:overview.snapshot.id}})))]:[simple('홍보할 상품 자료를 먼저 연결해 주세요.')],menu()));
 if(cmd==='product'||cmd==='content_product'){
  if(extra.snapshot_id!==overview.snapshot.id)return expired();const p=overview.top3.find(p=>p.product_id===extra.product_id);if(!p)return finish(choose());
  state.selected={product_id:p.product_id,action_id:p.actions[0]?.id,snapshot_id:overview.snapshot.id};
  delete state.qa_context;
  if(cmd==='content_product')return finish(reply([simple(`${cut(p.name,60)}\n어디에 올릴 홍보글을 준비할까요?`)],[button('블로그','channel',{channel:'blog'}),button('Threads','channel',{channel:'threads'}),button('인스타 기획안','channel',{channel:'instagram'}),button('취소','cancel')]));
  const choices=actionChoices(p);
  const outputs=[productCard(p,`${p.primary.name}\n${cut(p.primary.reason,170)}`)];
  if(choices.length)outputs.push(list('먼저 검토할 작업',choices.map((action,index)=>({
   title:`${index+1}. ${action.name}`,
   description:`${action.task_kind==='data_check'?'자료 확인':'작업 검토'} · ${firstCheck(action)}`,
   message:action.name,extra:{cm_cmd:'action',product_id:p.product_id,action_id:action.id,snapshot_id:overview.snapshot.id},
  }))));
  return finish(reply(outputs,menu()));
 }
 if(cmd==='action'){
  if(extra.snapshot_id!==overview.snapshot.id)return expired();const p=overview.top3.find(p=>p.product_id===extra.product_id),a=p&&pool(p).find(a=>a.id===extra.action_id&&a.readiness?.status!=='blocked');if(!a)return finish(choose());state.selected={product_id:p.product_id,action_id:a.id,snapshot_id:overview.snapshot.id};
  delete state.qa_context;
  const url=a.id.startsWith('AD')?'https://searchad.naver.com/':'https://sell.smartstore.naver.com/';
  const needsData=a.task_kind==='data_check';
  const heading=needsData?`자료 확인 · ${a.name}`:a.name;
  const description=[cut(p.name,50),'','추천 이유',cut(a.reason||p.primary.reason,110),'','지금 할 일',cut(firstCheck(a),140)].join('\n');
  const guide=actionGuides[a.id]&&guideOrigin?[button('그림으로 보기','guide',{...state.selected})]:[];
  return finish(reply([card(heading,description,[button('근거·작업 순서','evidence'),link('관리자센터 열기',url),button('진행상태 남기기','status')])],[...guide,button(needsData?'확인 결과 남기기':'적용 기록',needsData?'note':'applied'),button('보류','deferred'),button('가게 현황','today')]));
 }
 if(cmd==='guide'&&!state.draft){
  const s=selected(),steps=s&&actionGuides[s.a.id];
  if(!guideOrigin||!steps)return finish(choose());
  if(extra.snapshot_id&&(extra.snapshot_id!==state.selected.snapshot_id||extra.product_id!==s.p.product_id||extra.action_id!==s.a.id))return finish(choose());
  const index=guideCommands.get(utterance),step=steps[index];
  if(!step)return finish(choose());
  const title=`${index+1}/${steps.length} · ${step.title}`;
  const imageUrl=new URL(`/kakao-guide/${step.image}.png`,guideOrigin).href;
  const buttons=step.link?[link(...step.link)]:[];
  const navigation=[];
  if(index>0)navigation.push(button(`${index}단계 보기`,'guide',state.selected));
  if(index<steps.length-1)navigation.push(button(`${index+2}단계 보기`,'guide',state.selected));
  else navigation.push(button('진행상태 남기기','status'));
  navigation.push(button('근거·작업 순서','evidence'));
  return finish(reply([{basicCard:{title,description:step.description,thumbnail:{imageUrl,altText:title,fixedRatio:true},buttons,buttonLayout:'horizontal'}}],navigation));
 }
 if(cmd==='evidence'){
  const s=selected();if(!s)return finish(choose());const {p,a}=s;
  const order=p.metrics.paid_quantity,ad=p.ad_period?.recent;
  const orderLine=order?.previous!=null&&order?.recent!=null
   ? `주문 수량 · 직전 28일 ${number(order.previous)}개 → 최근 28일 ${number(order.recent)}개`
   : '28일 주문 수량 미확인';
  const adLine=ad?.cost!=null?`최근 14일 광고비 ${number(ad.cost)}원`:'최근 14일 상품 광고비 미확인';
  const purchaseLine=ad?.purchase_conversions!=null?`광고 구매 전환 ${number(ad.purchase_conversions)}건`:'최근 14일 광고 구매 전환 미확인';
  const steps=(a.steps||[]).map((step,index)=>`${index+1}. ${step}`);
  const detail=['작업 순서',...steps,'','다음 확인',a.follow_up?.description||'작업 후 관측'].join('\n');
  const needsData=a.task_kind==='data_check';
  return finish(reply([simple([`자료 기준일 ${overview.snapshot.end}`,orderLine,adLine,purchaseLine].join('\n')),simple(detail)],[button(needsData?'확인 결과 남기기':'적용 기록',needsData?'note':'applied'),button('보류','deferred'),button('메뉴','home')]));
 }
 if(cmd==='status')return finish(reply([simple('실제 진행 상황을 선택해 주세요. 관리자센터를 열었다는 이유만으로 적용 완료로 기록하지 않아요.')],[button('적용 기록','applied'),button('보류','deferred'),button('맞지 않아요','rejected'),button('의견 남기기','note'),button('취소','cancel')]));
 if(cmd==='progress'){
  const current=new Map();for(const e of events)if(['applied','deferred','rejected'].includes(e.type))current.set(e.product_id+':'+e.action_id,e);
  const rows=[...current.values()].filter(e=>e.type==='deferred'||e.type==='applied'&&!events.some(r=>r.type==='reviewed'&&r.parent_id===e.id));
  return finish(reply([simple(rows.length?rows.slice(-5).map(e=>`${names[e.type]} · ${cut(e.product_name,28)}\n${e.action.name}\n${cut(e.note,100)}\n${e.followup_on} 다시 확인`).join('\n\n'):'아직 진행 중인 작업이 없어요. 실제 적용하거나 보류할 때 기록해 주세요.')],menu()));
 }
 if(cmd==='results'){
  const rows=chatFollowups(events,overview,today);return finish(reply([simple(rows.length?rows.slice(-4).map(f=>`${cut(f.event.product_name,30)}\n${f.event.followup_on} 확인 예정\n${f.reason}`).join('\n\n'):'결과를 확인할 적용 기록이 없어요.')],rows.filter(f=>f.ready).slice(0,4).map((f,i)=>button(`${i+1}번 결과 확인`,'review',{parent_id:f.event.id})).concat(menu())));
 }
 if(cmd==='review'){
  const f=chatFollowups(events,overview,today).find(f=>f.event.id===extra.parent_id&&f.ready);if(!f)return finish(reply([simple('아직 결과 확인일 또는 적용 후 새 자료 조건이 충족되지 않았어요.')],menu()));
  state.selected={product_id:f.event.product_id,action_id:f.event.action_id,snapshot_id:overview.snapshot.id};state.draft={id:crypto.randomUUID(),type:'reviewed',parent_id:f.event.id,product_id:f.event.product_id,action_id:f.event.action_id,action_name:f.event.action.name,stage:'note',expires_at:new Date(now.getTime()+1200000).toISOString()};
  return finish(reply([simple(`기록 당시 / 새 자료\n28일 주문 ${number(f.event.source.metrics?.paid_quantity?.recent)} / ${number(f.current.metrics?.paid_quantity?.recent)}개\n14일 광고비 ${number(f.event.source.ad_period?.recent?.cost)} / ${number(f.current.ad_period?.recent?.cost)}원\n자료 종료 ${f.event.source.snapshot.end} / ${f.current.snapshot.end}\n기간이 겹칠 수 있어요. 함께 바뀐 조건과 유지·재점검 의견을 입력해 주세요.`)],[button('취소','cancel')]));
 }
 if(['applied','deferred','rejected','note'].includes(cmd)){
  const s=selected();if(!s)return finish(choose());state.draft={id:crypto.randomUUID(),type:cmd,product_id:s.p.product_id,action_id:s.a.id,action_name:s.a.name,stage:'note',expires_at:new Date(now.getTime()+1200000).toISOString()};
  const prompt={applied:'실제로 적용한 내용을 한 문장으로 알려주세요.',deferred:'보류하는 이유를 알려주세요.',rejected:'어떤 점이 맞지 않았나요?',note:utterance==='확인 결과 남기기'?'확인한 값이나 아직 확인이 필요한 항목을 알려주세요.':'이 작업에 대한 의견이나 상품 상황을 알려주세요.'}[cmd];
  return finish(reply([simple(prompt)],cmd==='deferred'?[button('재고 부족','reason',{text:'재고 부족'}),button('시간 부족','reason',{text:'시간 부족'}),button('이미 처리','reason',{text:'이미 처리'}),button('취소','cancel')]:[button('취소','cancel')]));
 }
 if(cmd==='channel'){
  const s=selected();if(!s||!['blog','threads','instagram'].includes(extra.channel))return finish(choose());state.draft={id:crypto.randomUUID(),type:'content_brief',product_id:s.p.product_id,channel:extra.channel,stage:'note',expires_at:new Date(now.getTime()+1200000).toISOString()};
  return finish(reply([simple(`누구에게 어떤 특징을 알릴지 입력해 주세요. 확인된 혜택이 있다면 조건도 적어 주세요.\n${extra.channel==='instagram'?'인스타그램은 기획안 기록까지만 지원해요.':'기획안 기록 후 기존 웹 제작 화면에서 초안을 만들 수 있어요.'}`)],[button('취소','cancel')]));
 }
 const d=state.draft;
 if(d&&state.selected?.snapshot_id!==overview.snapshot.id)return expired();
 if(cmd==='confirm'||utterance==='확인하고 저장'){
  if(!d||d.stage!=='confirm'||extra.token&&extra.token!==d.id)return finish(reply([simple('저장할 내용을 다시 확인해 주세요.')],menu()));
  event=await prepareChatEvent({request_id:'kakao_'+d.id,type:d.type,product_id:d.product_id,action_id:d.action_id,note:d.note,applied_on:d.applied_on,followup_on:d.followup_on,parent_id:d.parent_id,channel:d.channel,snapshot_id:overview.snapshot.id},overview,events,now);
  const outputs=[simple(`${names[d.type]} 기록을 저장했어요.\n${d.note}\n${d.applied_on?'실제 적용 '+d.applied_on+'\n':''}${d.followup_on?'다음 확인 '+d.followup_on:''}`)];
  if(d.type==='content_brief')outputs.push(card('콘텐츠 제작 이어가기','방금 기록한 목적·소구점으로 기존 제작 화면에서 초안을 만들 수 있어요. 기획안 자동 전달·채팅 내 본문 생성은 연결 전이에요.',[link('콘텐츠 제작 열기',publicOrigin+'/mvp#content')]));
  const response=reply(outputs,menu());state.last_confirmed={token:d.id,response};delete state.draft;return finish(response);
 }
 if(d?.stage==='note'){
  const note=cmd==='reason'?cut(extra.text,2000):utterance;if(!note||cmd&&cmd!=='reason')return finish(reply([simple('내용을 직접 입력해 주세요.')],[button('취소','cancel')]));d.note=note;
  if(d.type==='applied'){d.stage='applied_date';return finish(reply([simple('실제로 적용한 날짜를 알려주세요. 다른 날짜는 YYYY-MM-DD로 입력할 수 있어요.')],[button('오늘 적용','applied_date',{date:today}),button('어제 적용','applied_date',{date:plus(today,-1)}),button('취소','cancel')]));}
  if(d.type==='deferred'){d.stage='followup';return finish(promptFollow());}return finish(confirmDraft());
 }
 if(d?.stage==='applied_date'){
  const offset=appliedDayOffsets.get(utterance);
  const date=cmd==='applied_date'?extra.date:offset===undefined?utterance:plus(today,offset);if(typeof date!=='string'||!validDay(date)||date>today)return finish(reply([simple('실제로 적용한 날짜를 YYYY-MM-DD로 입력해 주세요. 미래 날짜는 적용 완료로 남길 수 없어요.')],[button('오늘 적용','applied_date',{date:today}),button('취소','cancel')]));d.applied_on=date;d.stage='followup';return finish(promptFollow());
 }
 if(d?.stage==='followup'){
  const offset=cmd==='followup'&&[3,7,14].includes(extra.days)?extra.days:followupDayOffsets.get(utterance);
  const date=offset===undefined?utterance:plus(today,offset);if(!validDay(date)||date<(d.applied_on||today))return finish(promptFollow());d.followup_on=date;return finish(confirmDraft());
 }
 if(d?.stage==='confirm')return finish(confirmDraft());
 return finish(reply([simple('아래 메뉴에서 확인할 내용을 골라주세요. 의견은 상품·작업을 선택한 뒤 남길 수 있어요.')],menu()));
}

async function ownerKakaoTurn({payload,session,overview,events,now,publicOrigin,guideOrigin,drafts}){
 const state=structuredClone(session),today=koreaDay(now),utterance=cut(payload?.userRequest?.utterance,2000).trim();
 const extra={...payload?.action?.clientExtra};
 let cmd=kakaoCommand(payload,true);
 const menu=ownerMenu(),home=homeButton();
 const finish=(outputs,buttons=menu,event=null)=>({response:validateKakaoResponse(kakaoCardNavigation(outputs,buttons,{showMenu:cmd==='home'||!utterance,preserveText:cmd!=='owner_steps'})),session:state,event});
 const say=(message,buttons=menu)=>finish([simple(message)],buttons);
 if(!overview?.snapshot?.id)return say('스토어 자료를 아직 불러오지 못했어요.');
 const rows=events.filter(e=>e.pilot==='imwood-owner-v1'&&e.store_id===overview.store.id);
 const offers=rows.filter(e=>e.type==='offered');
 let feedbackContext=null;
 if(cmd==='owner_feedback'&&extra.offer_id){
  const offer=offers.find(o=>o.id===extra.offer_id);
  if(!offer)return say('이 작업의 의견은 가게 현황에서 작업을 다시 열고 남겨주세요.');
  feedbackContext={topic:'decision',offer_id:offer.id,product_id:offer.product_id,product_name:offer.product_name,action_id:offer.action_id,action_name:offer.action?.name,recommendation_request_id:offer.recommendation_request_id||null,snapshot_id:offer.snapshot_id};
 }
 if(cmd==='owner_feedback'&&extra.job_id){
  const job=await drafts?.get(extra.job_id);
  if(!job)return say('이 홍보글의 의견은 본인의 완성글에서 다시 남겨주세요.');
  const output=job.output?JSON.parse(job.output):{};
  feedbackContext={topic:'content',job_id:job.id,product_id:job.product_id,product_name:(overview.qa_products||overview.top3).find(p=>p.product_id===job.product_id)?.name||null,channel:job.channel,generation_id:output.generation_id||null,title:output.result?.title||null};
 }
 const feedback=sellerFeedbackTurn({state,cmd,utterance,extra,context:feedbackContext,snapshot:overview.snapshot,now});
 if(feedback){
  if(cmd==='owner_feedback'){delete state.owner_draft;delete state.content_feedback;delete state.content_search_until;}
  return {...finish(feedback.outputs,feedback.buttons.length?feedback.buttons:menu),feedback:feedback.feedback};
 }
 const checked=new Set(rows.filter(e=>e.type==='checked').map(e=>e.offer_id));
 const closed=new Set(rows.filter(e=>e.type==='applied'||e.type==='rejected').map(e=>e.offer_id));
 const done=offer=>closed.has(offer.id)||!offer.can_apply&&!offer.can_record&&checked.has(offer.id);
 const sameWork=(e,p,a)=>e.product_id===p.product_id&&e.action_id===a.id;
 const changeable=(p,a)=>a.task_kind==='action_review'&&!['AD14','OP05'].includes(a.id)&&!a.id.startsWith('OB')&&
  (!p.cases?.some(c=>c.id==='I01')||a.daily_plan?.kind==='pause_unavailable_product_ad')&&overview.snapshot.end>=pilotDayOffset(today,-3);
 const labels={offered:'제안',checked:'확인',applied:'적용',rejected:'건너뜀'};
 const cancel=[button('취소','cancel')];
 if(['home','today','daily_action','owner_results','content','content_search','content_catalog','content_product','channel','content_start','content_status','owner_product','owner_alternatives','owner_action','content_records','cancel'].includes(cmd)){delete state.owner_draft;delete state.content_feedback;}
 if(state.owner_draft?.expires_at<=now.getTime())delete state.owner_draft;
 if(state.content_feedback?.expires_at<=now.getTime())delete state.content_feedback;
 if(cmd==='cancel'){
  const writing=state.content_search_until||state.content_choice;
  delete state.content_search_until;
  delete state.content_choice;
  return say(writing?'홍보글 선택을 닫았어요.':'기록을 취소했어요.');
 }
 const candidates=p=>actionChoices(p).filter(a=>!rows.some(e=>e.type==='applied'&&sameWork(e,p,a))&&
  !offers.some(e=>sameWork(e,p,a)&&e.snapshot_id===overview.snapshot.id&&done(e)));
 const contextFor=p=>({product_id:p.product_id,snapshot_id:overview.snapshot.id});
 const catalog=overview.qa_products||overview.top3;
 const contentProduct=catalog.find(p=>p.product_id===extra.product_id);
 let product=overview.top3.find(p=>p.product_id===extra.product_id);
 if(cmd==='qa_first_action'&&!state.owner_draft){
  const context=recentQaContext(state,overview,now);
  if(context?.product_id==null)product=overview.top3[0];
  else product=overview.top3.find(p=>p.product_id===context.product_id);
  if(!product)return say('오늘의 제안에서 점검할 상품을 골라주세요.');
  extra.snapshot_id=overview.snapshot.id;
  cmd='owner_product';
 }
 const productRows=(command,describe,items=overview.top3,offset=0)=>items.map((p,i)=>({title:`${offset+i+1}. ${productLabel(p.name,36)}`,description:describe(p),imageUrl:p.image_url,
  message:`${offset+i+1}번 ${productLabel(p.name,38)}`,extra:{cm_cmd:command,...contextFor(p)}}));
 if(cmd)delete state.content_search_until;
 if(!cmd&&state.content_search_until>now.getTime()){
  const query=utterance.normalize('NFKC').replace(/\s/g,'').toLowerCase().slice(0,80);
  const found=query?catalog.filter(p=>p.name.normalize('NFKC').replace(/\s/g,'').toLowerCase().includes(query)).slice(0,5):[];
  return found.length?finish([list('검색 결과',productRows('content_product',()=> '채널 선택',found))],[...cancel,home]):
   say('일치하는 상품이 없어요. 상품명 일부를 다시 입력해 주세요.',cancel);
 }
 if(cmd==='today'){
  if(overview.seller_flow){
   const tasks=briefTasks(overview,rows);state.last_decision_request={id:overview.recommendation_request_id,snapshot_id:overview.snapshot.id};
   if(overview.execution_flow){
    const task=tasks.find(t=>buildExecutionPlan(overview.top3.find(p=>p.product_id===t.product_id),t.action,overview));
    if(task)return ownerKakaoTurn({payload:{...payload,action:{...payload.action,clientExtra:{cm_cmd:'owner_action',...contextFor(overview.top3.find(p=>p.product_id===task.product_id)),action_id:task.action_id,recommendation_request_id:overview.recommendation_request_id,execution_today:true}}},session:state,overview,events,now,publicOrigin,guideOrigin,drafts});
    const summary=dailyStoreSummary(overview,today);
    return finish([card(summary.title,summary.description),card('오늘 할 일','현재 자료로 구체화할 수 있는 추천을 아직 확인하지 못했어요. 이전 추천 기록과 홍보글 작성은 메뉴에서 볼 수 있어요.')],[]);
   }
   const summary=storeBrief(overview)+(overview.selection_unavailable?'\n\n일부 작업의 추천 연결을 확인하고 있어요.':''
   );
   if(!tasks.length)return say(summary+'\n\n지금 바로 제안할 작업은 없어요. 이전 기록은 계속 확인할 수 있어요.');
   return finish([simple('가게 현황·추천 작업\n\n'+summary+'\n\n작업을 누르면 할 일과 성과 확인 방법을 볼 수 있어요.'),list('먼저 볼 작업',tasks.map((t,i)=>({title:`${i+1}. ${cut(ownerActionName(t.action),38)}`,description:productLabel(t.product_name,65),imageUrl:t.image_url,message:ownerActionName(t.action),extra:{cm_cmd:'owner_action',product_id:t.product_id,action_id:t.action_id,snapshot_id:overview.snapshot.id,recommendation_request_id:overview.recommendation_request_id}})))]);
  }
  if(!overview.top3.length)return say('오늘 우선 점검할 상품이 없어요. 홍보글 작성과 이전 기록은 메뉴에서 열 수 있어요.');
  return finish([list(`오늘의 점검 상품 · ${overview.snapshot.end}`,productRows('owner_product',p=>p.primary.reason||p.primary.name))]);
 }
 if(cmd==='content_records'){
  if(!drafts?.history)return say('홍보글 기록 연결을 확인하고 있어요.');
  const history=await drafts.history(),metrics=await drafts.metrics?.()||[];
  if(!history.length)return say('아직 작성한 홍보글이 없어요.');
  return finish([list('지난 홍보글',history.slice(0,5).map(j=>{
   const output=j.output?JSON.parse(j.output):{},posted=j.feedback?.find(f=>f.kind==='posted'&&f.state==='completed'),unused=j.feedback?.some(f=>f.kind==='unused'&&f.state==='completed');
   const performance=posted?metrics.find(m=>m.publication_id===posted.publication_id):null;
   return {title:cut(output.result?.title||catalog.find(p=>p.product_id===j.product_id)?.name||'홍보글',38),
    description:posted?`게시 ${posted.posted_at.slice(0,10)} · ${performance?`유효 클릭 ${performance.clicks}회`:'집계 확인 중'}`:unused?'사용하지 않음':j.status==='done'?'초안 완성 · 게시 여부 미확인':'작성 상태 확인 중',
    message:'이 홍보글 보기',extra:{cm_cmd:'content_status',id:j.id}};
  }))]);
 }
 if(['content_posted','content_unused'].includes(cmd)){
  const job=await drafts?.get(extra.id||state.content_choice?.id),id=job?.id;
  if(!job||job.status!=='done')return say('완성한 홍보글에서 기록 버튼을 눌러주세요.');
  if(cmd==='content_unused'){
   try{await drafts.feedback(id,'unused',{note:'판매자가 사용하지 않음으로 기록'});return say('사용하지 않은 글로 기록했어요.',[button('홍보글 기록','content_records'),...menu]);}
   catch{return say('이미 남긴 사용 기록이 있어요. 홍보글 기록에서 확인해 주세요.',[button('홍보글 기록','content_records'),...menu]);}
  }
  state.content_feedback={id,type:'posted',created_at:job.created_at,expires_at:now.getTime()+20*60000};
  return say('실제로 게시한 날짜를 알려주세요. 게시글에 크모가 만든 상품 링크를 그대로 넣어야 클릭을 확인할 수 있어요.',
   [button('오늘 게시','content_post_date',{id,date:today}),...(koreaDay(new Date(job.created_at))<today?[button('어제 게시','content_post_date',{id,date:plus(today,-1)})]:[]),...cancel]);
 }
 if(state.content_feedback?.type==='posted'&&(['content_post_date','content_post_today','content_post_yesterday'].includes(cmd)||!cmd&&utterance)){
  const draft=state.content_feedback,date=cmd==='content_post_today'?today:cmd==='content_post_yesterday'?plus(today,-1):cmd==='content_post_date'?extra.date:utterance;
  if(extra.id&&extra.id!==draft.id)return say('기록할 홍보글을 다시 선택해 주세요.',[button('홍보글 기록','content_records')]);
  if(!validDay(date)||date>today||date<koreaDay(new Date(draft.created_at)))return say('글을 만든 날부터 오늘까지의 실제 게시일을 YYYY-MM-DD로 입력해 주세요.',cancel);
  try{
   await drafts.feedback(draft.id,'posted',{posted_at:date+'T00:00:00+09:00',time_precision:'day',url:''});
   delete state.content_feedback;
   return say('게시 기록을 남겼어요. 이제 이 글의 상품 링크를 누른 유효 클릭을 확인할 수 있어요. 알려진 봇·미리보기와 반복 요청은 걸러 집계해요.',[button('홍보글 기록','content_records'),...menu]);
  }catch(e){return say(cut(e.message||'게시 기록을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.',220),[button('게시 기록 재시도','content_post_date',{id:draft.id,date}),...cancel]);}
 }
 if(cmd==='content'){
  delete state.content_choice;
  if(!catalog.length)return say('홍보할 상품 자료가 아직 없어요.');
  const items=overview.top3.length?overview.top3:catalog.slice(0,5);
  return finish([list('홍보할 상품을 골라주세요',productRows('content_product',()=> '채널 선택',items))],
   [button('전체 상품 보기','content_catalog'),button('상품명으로 찾기','content_search'),home]);
 }
 if(cmd==='content_catalog'){
  delete state.content_choice;
  if(!catalog.length)return say('홍보할 상품 자료가 아직 없어요.');
  if(extra.snapshot_id&&extra.snapshot_id!==overview.snapshot.id)
   return say('상품 목록이 갱신됐어요. 최신 목록을 다시 열어주세요.',[button('전체 상품 보기','content_catalog'),home]);
  const size=5,totalPages=Math.ceil(catalog.length/size);
  const page=Number.isInteger(extra.page)?Math.max(0,Math.min(extra.page,totalPages-1)):0;
  const offset=page*size,nav=[];
  const pageButton=(label,next)=>button(label,'content_catalog',{page:next,snapshot_id:overview.snapshot.id});
  if(page>0)nav.push(pageButton('이전 상품',page-1));
  if(page+1<totalPages)nav.push(pageButton('다음 상품',page+1));
  nav.push(button('상품명으로 찾기','content_search'),home);
  return finish([list(`전체 상품 · ${page+1}/${totalPages} · ${catalog.length}개`,
   productRows('content_product',()=> '이 상품으로 홍보글 쓰기',catalog.slice(offset,offset+size),offset))],nav);
 }
 if(cmd==='content_search'){
  state.content_search_until=now.getTime()+10*60_000;
  return say('홍보할 상품명 일부를 입력해 주세요.',cancel);
 }
 if((['owner_product','owner_alternatives','owner_action'].includes(cmd)&&(!product||extra.snapshot_id!==overview.snapshot.id))||
   (['content_product','channel'].includes(cmd)&&(!contentProduct||extra.snapshot_id!==overview.snapshot.id)))
  return say('상품 자료가 바뀌었어요. 메뉴를 다시 열어 상품을 골라 주세요.');
 if(cmd==='content_product'){
  state.content_channel_choices={...contextFor(contentProduct),ids:Object.fromEntries([...contentChannels.keys()].map(channel=>[channel,crypto.randomUUID()])),expires_at:now.getTime()+10*60_000};
  return finish([
   list('채널을 고르면 바로 작성해드려요', [...contentChannels].map(([channel,label])=>({
    title:label, message:label, extra:{cm_cmd:'channel',...contextFor(contentProduct),channel,selection_id:state.content_channel_choices.ids[channel]},
   }))),
  ],[button('다른 상품 고르기','content'),home]);
 }
 if(cmd==='channel'){
  const label=contentChannels.get(extra.channel);
  if(!label)return say('홍보글 만들기에서 채널을 다시 골라주세요.');
  const choices=state.content_channel_choices;
  if(!choices||choices.product_id!==contentProduct.product_id||choices.snapshot_id!==overview.snapshot.id||choices.expires_at<=now.getTime()||!extra.selection_id||choices.ids[extra.channel]!==extra.selection_id)
   return say('상품을 다시 고른 뒤 채널을 선택해 주세요. 채널을 고르면 바로 작성해드려요.',[button('홍보글 만들기','content'),home]);
  state.content_choice={id:extra.selection_id,...contextFor(contentProduct),channel:extra.channel,expires_at:choices.expires_at};
  extra.id=extra.selection_id;cmd='content_start';
 }
 if(cmd==='content_start'||cmd==='content_status'){
  const selection=state.content_choice;
  if(cmd==='content_start'&&(!selection||selection.id!==extra.id||selection.snapshot_id!==overview.snapshot.id||selection.expires_at<=now.getTime()))
   return say('홍보글 메뉴에서 상품과 채널을 다시 골라주세요.');
  if(!drafts)return say('홍보글 작성 서버를 연결하는 중이에요.');
  if(cmd==='content_start'&&drafts.canSend===false)return say('이 채팅에서 자동 답변을 보낼 수 없어요. 크모 카카오톡 운영 채널에서 다시 시도해 주세요.');
  const job=cmd==='content_start'?await drafts.start(selection):await drafts.get(extra.id);
  if(!job)return say(cmd==='content_start'?'홍보글 작성 서버를 연결하는 중이에요.':'아직 작성한 초안이 없어요. 홍보글 만들기에서 시작해 주세요.');
  if(job.callbackScheduled)return {response:{version:'2.0',useCallback:true,data:{text:'홍보글을 쓰고 있어요. 약 1~2분 정도 소요됩니다.\n완성되면 이 채팅으로 보내드릴게요.'}},session:state,event:null};
  if(['queued','running'].includes(job.status))return say('이미 홍보글을 쓰고 있어요. 약 1~2분 정도 소요됩니다.\n완성되면 이 채팅으로 보내드려요.',[home]);
  state.last_content_job=job.status==='done'?job.id:null;
  return {response:kakaoDraftReply(job,extra.page),session:state,event:null};
 }
 if(cmd==='owner_product'){
  const choices=candidates(product);
  if(!choices.length)return say(`${cut(product.name,56)}\n새로 제안할 작업이 없어요. 작업 기록·성과 확인에서 이전에 남긴 내용을 볼 수 있어요.`);
  return ownerKakaoTurn({payload:{...payload,action:{...payload.action,clientExtra:{...extra,cm_cmd:'owner_action',action_id:choices[0].id}}},session:state,overview,events,now,publicOrigin,guideOrigin,drafts});
 }
 if(cmd==='owner_alternatives'){
  const choices=candidates(product),others=choices.filter(a=>a.id!==extra.current_action_id);
  const back=button('대표 작업 보기','owner_product',{...contextFor(product),recommendation_request_id:extra.recommendation_request_id});
  if(!others.length)return say('이 상품에 지금 제안할 다른 작업이 없어요.',[back,home]);
  return finish([simple(`${cut(product.name,70)}\n다른 방법도 볼 수 있어요. 변경 전 확인이 필요한 작업은 자료 확인부터 진행해 주세요.`),list('다른 방법 보기',others.map((a,i)=>({
   title:`${i+1}. ${ownerActionName(a)}`,description:a.reason||firstCheck(a),message:`${i+1}번 작업 ${cut(ownerActionName(a),35)}`,
   extra:{cm_cmd:'owner_action',...contextFor(product),action_id:a.id,recommendation_request_id:extra.recommendation_request_id},
  })))],[back,home]);
 }
 if(cmd==='owner_action'){
  const p=product,a=candidates(p).find(a=>a.id===extra.action_id);
  if(!a)return say('이미 기록했거나 더 이상 표시할 수 없는 작업이에요. 오늘의 제안에서 다른 작업을 확인해 주세요.');
  const execution=overview.execution_flow?buildExecutionPlan(p,a,overview):null;
  if(overview.execution_flow&&!execution)return say('이 작업의 선택 근거를 확인하지 못했어요. 가게 현황에서 추천을 다시 열어주세요.');
  let offer=offers.find(e=>sameWork(e,p,a)&&e.snapshot_id===overview.snapshot.id&&(e.recommendation_request_id||null)===(extra.recommendation_request_id||null)),event=null;
  if(!offer){
   offer=await prepareChatEvent({request_id:'offer_'+crypto.randomUUID(),type:'offered',product_id:p.product_id,action_id:a.id,
    note:a.reason||p.primary.reason,snapshot_id:overview.snapshot.id},overview,rows,now,{ownerPilot:true});
   offer.can_apply=changeable(p,a);
   offer.can_record=!['AD14','OP05'].includes(a.id)&&!a.id.startsWith('OB');
   offer.recommendation_request_id=extra.recommendation_request_id||null;
   offer.record_mode='proposal_only';
   if(extra.execution_today)offer.presentation='inline_daily';
   offer.action.measurement=ownerMeasurement(a.id);
   offer.action.selection=structuredClone(p.selector||{method:'code_priority',model_called:false});
   offer.action.plan=a.daily_plan||sellerActionPlan(a,offer.can_apply);
   if(execution)offer.action.execution=execution;
   if(a.daily_plan)offer.action.daily=true;
   if(a.id==='OB02'&&a.case_ids?.some(id=>/^A0[1236]$/.test(id))){
    offer.action.steps=['최근에 이 상품이 품절됐거나 판매를 쉬었던 날이 있었는지 확인해 주세요.','최근 상품 정보나 광고 설정의 변경이 주문 감소 시점과 겹치는지 확인해 주세요.'];
    offer.action.conditions=[];
   }
   event=offer;
  }
  state.owner_offer_id=offer.id;
  const url=a.id.startsWith('AD')||a.id==='OB03'?'https://searchad.naver.com/':'https://sell.smartstore.naver.com/';
  const context={offer_id:offer.id};
  if(execution&&extra.execution_today){
   const summary=dailyStoreSummary(overview,today,execution),body=execution.mobile_text;
   return finish([card(summary.title,summary.description),
    productCard({...p,name:'오늘 할 일 · '+execution.title},[execution.product_label,execution.reason].filter(Boolean).join('\n\n'),[link('관리자센터 열기',execution.open_url),button('작업 순서 자세히','owner_steps',context)]),
    card(execution.decision_branches?'확인 후 이렇게 판단하세요':'이 순서로 해보세요',body,[button('상품번호만 보기','owner_product_number',context),button('이 작업에 의견 남기기','owner_feedback',context)]),
   ],[],event);
  }
  if(offer.action.daily&&offer.can_apply){
   const plan=offer.action.plan;
   return finish([productCard(p,'오늘 해볼 한 가지 · '+plan.title,[link(plan.open_label,plan.open_url),button('작업 방법','owner_steps',context)]),
    simple([plan.why,'',`변경 전: ${plan.before}`,'',`수정안: ${plan.after}`,'',`위치: ${plan.where}`,'',proposalFollowup(offer.action)].join('\n'))],
    [button('이 작업에 의견 남기기','owner_feedback',context)],event);
  }
  const alternatives=candidates(p).some(other=>other.id!==a.id)?[button('다른 방법 보기','owner_alternatives',{...contextFor(p),current_action_id:a.id,recommendation_request_id:offer.recommendation_request_id})]:[];
  const what=offer.action.plan?.what||offer.action.steps?.[0]||firstCheck(a);
  const reason=[productLabel(p.name,90),offer.note,`자료 기준 ${offer.source.snapshot.end}`].join('\n\n');
  const recordCard=card('③ 이 작업 후 확인할 변화',proposalFollowup(offer.action),[button('이 작업에 의견 남기기','owner_feedback',context)]);
  return finish([
   productCard({...p,name:'① 할 일 · '+ownerActionName(a)},what,[button('작업 방법 보기','owner_steps',context)]),
   card('② 추천 이유',reason,[link('관리자센터 열기',url),...alternatives]),
   recordCard,
  ],[],event);
 }
 if(cmd==='owner_results'){
  const report=ownerPilotResults(rows,overview);
  const grouped=dailyRecommendationGroups(rows),recent=grouped.slice(0,2);
  const contentResults=drafts?.history?[card('홍보글 게시·클릭 기록','게시 여부와 글별 유효 링크 클릭을 이 채팅에서 확인해요.',[button('홍보글 기록','content_records')])]:[];
  if(!recent.length)return finish([simple('추천 기록과 이후 변화\n\n아직 제공한 추천 작업이 없어요.'),...contentResults]);
  return finish([...recent.map((group,i)=>{
   const e=group.latest_record||group.latest,display=recommendationDisplay(group),observation=recommendationObservation(group,overview);
   const entry=report.outcomes.find(r=>r.event.id===e.id);
   const lines=[...(i===0?[`최근 추천 기록 (${grouped.length>2?`최근 2건 / 총 ${grouped.length}건`:grouped.length+'건'})`,'']:[]),`[🔍 ${observation.label}] ${display.product_label}`,`추천일 ${display.date}`,`제안 · ${display.title}`];
   if(e.type==='offered'){
    const ad=group.first.action?.execution?.baseline?.advertising?.recent||group.first.source?.ad_period?.recent;
    if(ad&&[ad.cost,ad.purchase_conversions].every(Number.isFinite))lines.push(`추천 당시 최근 14일 광고\n광고비 [${number(ad.cost)}원]\n광고 구매 [${number(ad.purchase_conversions)}건]`);
    lines.push(observation.message);
    if(observation.days&&observation.metrics.length){
     lines.push(`추천일 제외 · 전후 각 ${observation.days}일 비교\n전 ${observation.before.start}~${observation.before.end}\n후 ${observation.after.start}~${observation.after.end}`);
     for(const m of observation.metrics)lines.push(`${m.label}\n${number(m.before)}${m.unit} → ${number(m.after)}${m.unit}`);
    }
    lines.push(`자료 기준 ${overview.snapshot.end}`);
   }else lines.push(`${labels[e.type]} · ${cut(e.note,100)}`);
   if(entry){
    if(e.condition_verification==='seller_reported_unverified')lines.push('직접 변경 기록 · 사전 적용 조건은 미확인');
    lines.push(`적용일 ${e.applied_on}`,`전 ${entry.before.start}~${entry.before.end} / 후 ${entry.after.start}~${entry.after.end}`,`확인할 지표 · ${entry.measurement.detail}`);
    if(entry.measurement.manual)lines.push('이 작업의 주 지표는 직접 확인해 주세요. 아래 수치는 참고 자료예요.');
    if(entry.orders)lines.push(`주문 수량 ${number(entry.orders[0])} → ${number(entry.orders[1])}개`);
    if(entry.ad)lines.push(`광고비 ${number(entry.ad[0].cost)} → ${number(entry.ad[1].cost)}원`,
     `광고 클릭 ${number(entry.ad[0].clicks)} → ${number(entry.ad[1].clicks)}회`,
     `광고 구매 전환 ${number(entry.ad[0].purchase_conversions)} → ${number(entry.ad[1].purchase_conversions)}건`);
    for(const [key,label,suffix,scale] of [['cpc','클릭당 광고비','원',1],['cvr','광고 구매 전환율','%',100],['roas','광고비 대비 전환매출','%',100]])if(entry.measurement[key]&&entry.ad?.every(a=>a[key]!=null))lines.push(`${label} ${number(scale*entry.ad[0][key])}${suffix} → ${number(scale*entry.ad[1][key])}${suffix}`);
    if(entry.measurement.ctr&&entry.ad?.every(a=>a.ctr!=null))lines.push(`광고 클릭률 ${number(100*entry.ad[0].ctr)}% → ${number(100*entry.ad[1].ctr)}%`);
    if(entry.status!=='waiting'&&entry.measurement.ad&&!entry.primary_observed&&!entry.measurement.manual)lines.push('광고 지표를 비교할 자료가 부족해요.');
    lines.push({waiting:'적용 후 7일치 자료를 기다리는 중이에요.',missing:'두 기간을 비교할 수 있는 자료가 아직 없어요.',observed:`${overview.snapshot.end}까지 수집한 전후 변화예요. 같은 기간의 다른 변경·시즌 영향도 함께 확인해 주세요.`}[entry.status]);
   }
   return simple(lines.join('\n'));
  }),...contentResults]);
 }
 const draft=state.owner_draft;
 const ownerAction=['owner_steps','owner_checked','owner_applied','owner_skipped'].includes(cmd);
 const offer=offers.find(e=>e.id===((ownerAction||cmd==='owner_guide'||cmd==='owner_record_help'||cmd==='owner_product_number')?(extra.offer_id||state.owner_offer_id):draft?.offer_id));
 if(cmd==='owner_product_number')return offer?finish([simple(String(offer.product_id))],[]):say('추천 작업을 다시 열고 상품번호를 확인해 주세요.');
 const record=async(type,note,applied_on)=>{
  const followup_on=applied_on?plus(applied_on,OWNER_PILOT_DAYS):null;
  const event=await prepareChatEvent({request_id:offer.id+(type==='checked'?'_check':'_result'),offer_id:offer.id,type,note,applied_on,followup_on,
   product_id:offer.product_id,action_id:offer.action_id,snapshot_id:offer.snapshot_id},overview,rows,now,{ownerPilot:true});
  event.recommendation_request_id=offer.recommendation_request_id||null;
  if(type==='applied')event.condition_verification=offer.can_apply?'verified_for_review':'seller_reported_unverified';
  if(state.owner_draft?.withdrawn){event.recommendation_status='withdrawn_low_priority';event.condition_verification='seller_reported_after_withdrawal';}
  delete state.owner_draft;
  const buttons=type==='checked'&&offer.can_apply?[button('적용했어요','owner_applied',{offer_id:offer.id}),...menu]:menu;
  return finish([simple(`${labels[type]} 기록을 남겼어요.${followup_on?`\n${offer.action.measurement?.detail||ownerMeasurement(offer.action_id).detail}\n적용 당일을 뺀 전후 7일을 비교해요. ${followup_on}까지 자료가 쌓이면 작업 기록·성과 확인에서 볼 수 있어요.`:''}`)],buttons,event);
 };
 if(cmd==='owner_record_help'){
  if(!offer)return say('추천 작업을 다시 열고 기록 예시를 눌러주세요.');
  const mode=extra.mode==='applied'&&(offer.can_apply||offer.can_record)?'applied':'checked',guide=sellerRecordGuide(offer,mode);
  const picture=guideOrigin?[{basicCard:{title:'기록 순서 예시',description:'그림 속 문장은 가상의 예시예요. 실제 확인한 내용으로 바꿔 보내주세요.',thumbnail:{imageUrl:new URL(`/kakao-guide/${guide.image}.png`,guideOrigin).href,altText:guide.mode==='applied'?'변경 내용 입력 후 적용일을 선택하는 순서':'확인 내용 버튼을 누르고 채팅으로 입력하는 순서',fixedRatio:true},buttons:[],buttonLayout:'horizontal'}}]:[];
  return finish([...picture,simple(guide.prompt)],[...(!done(offer)?[button('내 내용 입력하기',mode==='applied'?'owner_applied':'owner_checked',{offer_id:offer.id})]:[]),button('작업·추적 안내','owner_steps',{offer_id:offer.id})]);
 }
 if(cmd==='owner_guide'){
  const guides=actionGuides[offer?.action_id],index=extra.step,step=Number.isInteger(index)?guides?.[index]:null;
  if(!step||!guideOrigin)return say('그림 안내가 없어요. 작업 방법에서 순서를 확인해 주세요.');
  const imageUrl=new URL(`/kakao-guide/${step.image}.png`,guideOrigin).href;
  const buttons=step.link?[link(step.link[0],step.link[1])]:[];
  const next=index+1<guides.length?[button(`${index+2}단계 보기`,'owner_guide',{offer_id:offer.id,step:index+1})]:[];
  return finish([{basicCard:{title:cut(`${index+1}. ${step.title}`,48),description:cut(step.description,230),thumbnail:{imageUrl,altText:step.title,fixedRatio:true},buttons,buttonLayout:'horizontal'}}],
   [...next,button('작업 방법','owner_steps',{offer_id:offer.id}),...menu]);
 }
 if(ownerAction){
  if(!offer)return say('오늘의 제안에서 작업 카드를 먼저 열어 주세요.');
  if(cmd==='owner_steps'&&offer.action?.execution){
   const x=offer.action.execution;
   return finish([card(x.title,`${x.product_name}\n\n상품번호\n${x.product_id}\n\n자료 기준 ${x.source_end}`,[link('관리자센터 열기',x.open_url)]),
    simple([`위치 · ${x.where}`,...x.steps.map((s,i)=>`${i+1}. ${s}`),...(x.decision_branches||[]).map((b,i)=>`[확인 ${i+1}] ${b.question}\n${b.rules.join('\n')}`),x.limit,`이후 확인 · ${x.watch}`,'추천은 자동 보관돼요. 적용 여부를 따로 입력하지 않으셔도 돼요.'].join('\n\n'))],
    [button('상품번호만 보기','owner_product_number',{offer_id:offer.id}),button('이 작업에 의견 남기기','owner_feedback',{offer_id:offer.id})]);
  }
  if(offer.action?.daily&&offer.action.plan?.version==='daily-action.1'&&['owner_steps','owner_applied'].includes(cmd)&&!extra.record_actual){
   return say('이전 상품명 중복 정리는 오늘 우선 할 일에서 제외했어요. 현재는 이 변경을 권하지 않아요.\n\n이미 직접 바꾸셨다면 변경 내용과 날짜를 기록할 수 있어요.',[button('변경한 내용 기록','owner_applied',{offer_id:offer.id,record_actual:true}),button('가게 현황·추천 작업','today'),home]);
  }
  if(cmd==='owner_steps')return finish([simple([ownerActionName(offer.action),...(offer.action.plan?[`할 일 · ${offer.action.plan.what}`,`위치 · ${offer.action.plan.where}`]:[]),...(offer.action.steps||[]).filter(step=>!/(알려|남겨|기록해|입력해|전송해)/.test(step)).slice(0,4).map((step,i)=>`${i+1}. ${cut(step,160)}`),
   ...(offer.action.conditions||[]).slice(0,3).map(condition=>`· ${cut(condition,100)}`),`자료 기준 ${offer.source.snapshot.end}`].join('\n')),simple(proposalFollowup(offer.action))],
   [...(guideOrigin&&actionGuides[offer.action_id]?[button('그림으로 보기','owner_guide',{offer_id:offer.id,step:0})]:[]),
    button('이 작업에 의견 남기기','owner_feedback',{offer_id:offer.id})]);
  if(done(offer)||cmd==='owner_checked'&&checked.has(offer.id))return say('이미 기록했어요. 작업 기록·성과 확인에서 확인할 수 있어요.');
  if(cmd==='owner_applied'&&!offer.can_apply&&!offer.can_record)return say('이 작업은 먼저 자료를 확인하는 단계예요. 확인한 내용을 남겨 주세요.',[button('확인했어요','owner_checked',{offer_id:offer.id}),button('홍보글 만들기','content')]);
  state.owner_draft={offer_id:offer.id,type:cmd==='owner_skipped'?'rejected':cmd==='owner_checked'?'checked':'applied',withdrawn:offer.action?.daily&&offer.action.plan?.version==='daily-action.1',expires_at:now.getTime()+1200000};
  if(cmd==='owner_skipped')return say('이번에 진행하지 않는 이유를 한 줄로 남겨주세요.',[button('이유 없이 저장','owner_skip_confirm',{offer_id:offer.id}),...cancel]);
  const guidance=sellerRecordGuide(offer,cmd==='owner_checked'?'checked':'applied');
  return say((cmd==='owner_applied'&&!offer.can_apply?'이미 직접 바꾼 작업만 기록해 주세요.\n\n':'')+guidance.prompt,cancel);
 }
 if(draft&&offer&&!done(offer)){
  if(draft.type==='rejected'){
   if(cmd==='owner_skip_confirm'&&extra.offer_id===offer.id)return record('rejected','이번에는 진행하지 않음');
   if(!cmd&&utterance)return record('rejected',utterance);
  }
  if(draft.type==='applied'&&draft.note){
   if(extra.offer_id&&extra.offer_id!==offer.id)return say('열려 있는 작업의 적용일을 선택해 주세요.',cancel);
   const offset=appliedDayOffsets.get(utterance),date=cmd==='owner_date'?extra.date:offset===undefined?utterance:plus(today,offset);
   if(typeof date!=='string'||!validDay(date)||date>today||date<koreaDay(new Date(offer.created_at)))return say('추천을 받은 날부터 오늘까지의 실제 적용일을 YYYY-MM-DD로 입력해 주세요.',cancel);
   return record('applied',draft.note,date);
  }
  if(!cmd&&utterance){
   if(hasRecordPlaceholders(utterance)||utterance===sellerRecordGuide(offer,draft.type).example)return say('예시 대신 사장님 가게에서 실제 확인한 내용을 적어 보내주세요. 모르는 항목은 ‘미확인’으로 적어도 돼요.',cancel);
   if(draft.type==='checked')return record('checked',utterance);
   draft.note=utterance;
   return say('실제 적용일을 선택하면 기록돼요. 다른 날은 YYYY-MM-DD로 입력해 주세요.',[button('오늘 적용','owner_date',{offer_id:offer.id,date:today}),...(koreaDay(new Date(offer.created_at))<today?[button('어제 적용','owner_date',{offer_id:offer.id,date:plus(today,-1)})]:[]),...cancel]);
  }
 }
 if(cmd==='home'||!utterance)return say('사장님, 가게 현황과 먼저 해볼 작업을 정리해드려요. 추천은 크모가 자동으로 보관하니 적용 여부를 따로 입력하지 않으셔도 돼요. 홍보글 작성과 이전 추천 기록은 아래 메뉴에서 볼 수 있고, 의견은 편하게 남겨주세요.',menu);
 return say('아래 메뉴에서 확인할 내용을 골라 주세요.');
}
