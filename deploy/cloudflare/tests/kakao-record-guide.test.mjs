import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {sellerRecordGuide,hasRecordPlaceholders} from '../kakao-record-guide.mjs';
import {kakaoTurn,validateKakaoResponse} from '../kakao-pilot.mjs';
const action=(id,kind)=>({id,name:id,task_kind:kind,steps:['현재 광고와 연결 상품 확인'],conditions:[],readiness:{status:'ready'}});
const overview={store:{id:'imwood-test'},snapshot:{id:'S1',end:'2026-11-21'},top3:[{product_id:'P1',name:'원목 상품',primary:{reason:'수집한 광고 지표 확인'},actions:[action('AD02','data_check'),action('AD11','action_review')],comparison_candidates:[action('AD02','data_check'),action('AD11','action_review')]}]};
const buttons=r=>r.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]);
function harness(){let session={},events=[];return {events,get session(){return session;},async run(text,extra={}){const t=await kakaoTurn({payload:{userRequest:{utterance:text},action:{clientExtra:extra}},session,overview,events,ownerPilot:true,guideOrigin:'https://local.test',now:new Date('2026-11-22T03:00:00Z')});session=t.session;if(t.event)events.push(t.event);validateKakaoResponse(t.response);return t.response;}};}
test('examples follow action and record type; illustration assets are square PNGs',()=>{
 const checked=sellerRecordGuide({action_id:'AD02',action:{},can_apply:false});assert.match(checked.fields,/하루예산/);assert.match(checked.prompt,/미확인/);assert.match(checked.outcome,/설정을 바꾼 기록이나 성과로 집계하지 않아요/);
 const applied=sellerRecordGuide({action_id:'AD11',action:{},can_apply:true});assert.match(applied.fields,/이미지/);assert.match(applied.outcome,/클릭률/);assert.match(applied.steps,/실제 적용일 선택/);
 assert.ok(hasRecordPlaceholders(checked.template));assert.ok(hasRecordPlaceholders(applied.template));assert.equal(hasRecordPlaceholders(checked.example),false);assert.equal(hasRecordPlaceholders(applied.example),false);assert.match(checked.example,/10,000원/);assert.match(checked.prompt,/가상의 내용/);
 for(const name of ['record-checked','record-applied']){const png=fs.readFileSync(new URL('../kakao-assets/kakao-guide/'+name+'.png',import.meta.url));assert.equal(png.readUInt32BE(16),1000);assert.equal(png.readUInt32BE(20),1000);}
});
test('proposal card logs offer automatically and does not require seller input; legacy input remains optional',async()=>{
 const h=harness(),card=await h.run('작업',{cm_cmd:'owner_action',product_id:'P1',action_id:'AD02',snapshot_id:'S1',recommendation_request_id:'R1'});
 const third=card.template.outputs[2].textCard;assert.match(third.title,/이 작업 후 확인할 변화/);assert.match(third.description,/적용 여부를 따로 입력하지/);assert.equal(card.template.outputs.some(o=>o.basicCard?.thumbnail?.imageUrl?.includes('record-')),false);
 assert.equal(buttons(card).some(b=>['owner_checked','owner_applied','owner_skipped','owner_record_help'].includes(b.extra?.cm_cmd)),false);assert.equal(h.events.length,1);assert.equal(h.events[0].type,'offered');
 const steps=await h.run('작업 방법',{cm_cmd:'owner_steps',offer_id:h.events[0].id});assert.equal(buttons(steps).some(b=>['owner_checked','owner_applied','owner_skipped'].includes(b.extra?.cm_cmd)),false);
 await h.run('확인했어요',{cm_cmd:'owner_checked',offer_id:h.events[0].id});assert.equal(h.events.length,1);
 const example=sellerRecordGuide(h.events[0]).example;assert.match(JSON.stringify(await h.run(example)),/사장님 가게에서 실제 확인한 내용/);assert.equal(h.events.length,1);
 await h.run('광고그룹 A / 하루예산 10000원 / 다른 상품도 같은 그룹 / 아직 변경 안 함');assert.equal(h.events.length,2);assert.equal(h.events[1].type,'checked');assert.equal(h.events[1].recommendation_request_id,'R1');assert.equal(h.events[1].applied_on,null);
});
test('applied help preserves draft and records change only after date selection',async()=>{
 const h=harness();await h.run('작업',{cm_cmd:'owner_action',product_id:'P1',action_id:'AD11',snapshot_id:'S1'});
 await h.run('적용했어요');const guide=await h.run('예시',{cm_cmd:'owner_record_help',offer_id:h.events[0].id,mode:'applied'});assert.match(guide.template.outputs[0].basicCard.thumbnail.imageUrl,/record-applied-ad11.png$/);assert.equal(h.session.owner_draft.type,'applied');assert.equal(h.events.length,1);
 await h.run('광고 소재 A의 이미지를 측면 사진에서 정면 사진으로 바꿨어요.');assert.equal(h.events.length,1);
 await h.run('오늘 적용',{cm_cmd:'owner_date',offer_id:h.events[0].id,date:'2026-11-22'});assert.equal(h.events.length,2);assert.equal(h.events[1].type,'applied');assert.equal(h.events[1].applied_on,'2026-11-22');assert.equal(h.events[1].followup_on,'2026-11-29');
});
