import test from 'node:test';
import assert from 'node:assert/strict';
import {dailyRecommendationKey,dailyRecommendationGroups,recommendationObservation,recommendationDisplay} from '../kakao-recommendation-tracking.mjs';
import {uniqueDeliveredRecommendations,attachPilotOutcomes} from '../kakao-activity.mjs';
import {kakaoTurn,validateKakaoResponse} from '../kakao-pilot.mjs';
const full='차량용십자가 탁상용십자가 세례선물 대부모 견진 축일 성물 성당성물/ 아임우드 심상무 O';
const offer=(id='O1',at='2026-11-23T01:00:00Z')=>({id,type:'offered',pilot:'imwood-owner-v1',store_id:'imwood',product_id:'P1',product_name:full,action_id:'AD02',created_at:at,source:{snapshot:{id:'FIRST'},ad_period:{recent:{cost:16980,purchase_conversions:0}}},action:{name:'일예산 감액 전 확인'}});
function view(end='2026-11-22'){
 const daily=['2026-11-21','2026-11-22','2026-11-23','2026-11-24','2026-11-25'].map(date=>({date,status:'complete',metrics:{cost:date==='2026-11-23'?999999:100,clicks:2,impressions:100,purchase_conversions:0,purchase_revenue:0}}));
 return {store:{id:'imwood'},snapshot:{id:'NEW',end},top3:[],pilot_observations:{P1:{advertising:{items:[{verification:'verified',product_id:'P1',valid_from:'2026-01-01'}],daily}}}};
}
test('history groups by store, product, action and KST date; first source survives later requests',()=>{
 const a=offer(),b={...offer('O2','2026-11-23T02:00:00Z'),source:{snapshot:{id:'SECOND'}}};
 const groups=dailyRecommendationGroups([b,a]);assert.equal(groups.length,1);assert.equal(groups[0].first.source.snapshot.id,'FIRST');assert.equal(groups[0].latest.id,'O2');assert.equal(groups[0].deliveries,2);
 for(const change of [{store_id:'other'},{product_id:'P2'},{action_id:'AD03'},{created_at:'2026-11-23T15:00:00Z'}])assert.notEqual(dailyRecommendationKey(a),dailyRecommendationKey({...a,...change}));
 assert.equal(dailyRecommendationKey(a),dailyRecommendationKey({...a,created_at:'2026-11-22T15:00:00Z'}));
});
test('same-day history uses concise name and the current execution title for old records',()=>{
 const g=dailyRecommendationGroups([offer()])[0],d=recommendationDisplay(g);
 assert.equal(d.product_label,'심상무 O');assert.equal(d.title,'심상무 O 광고 유지·감액 점검');
});
test('no post-recommendation data waits without asking the seller to mark completion',()=>{
 const g=dailyRecommendationGroups([offer()])[0],o=recommendationObservation(g,view());
 assert.equal(o.status,'waiting');assert.match(o.message,/별도 입력은 필요 없어요/);assert.equal(o.actual_application,'not_determined');assert.equal(o.attribution,'not_established');
});
test('comparison excludes recommendation day and matches window lengths; zero is valid',()=>{
 const g=dailyRecommendationGroups([offer()])[0],v=view('2026-11-25'),o=recommendationObservation(g,v);
 assert.equal(o.days,2);assert.deepEqual(o.before,{start:'2026-11-21',end:'2026-11-22'});assert.deepEqual(o.after,{start:'2026-11-24',end:'2026-11-25'});
 assert.equal(o.status,'observing');assert.equal(o.metrics.find(m=>m.key==='ad_cost').before,200);assert.equal(o.metrics.find(m=>m.key==='ad_purchases').after,0);
 v.pilot_observations.P1.advertising.daily.at(-1).metrics.cost=0;
 const changed=recommendationObservation(g,v);assert.equal(changed.status,'changed');assert.equal(changed.actual_application,'not_determined');assert.equal(changed.attribution,'not_established');
 assert.equal(changed.metrics.find(m=>m.key==='ad_cost').after,100);
});
test('one available day uses a one-day baseline, not the stored 14-day total',()=>{
 const o=recommendationObservation(dailyRecommendationGroups([offer()])[0],view('2026-11-24'));
 assert.equal(o.days,1);assert.equal(o.metrics.find(m=>m.key==='ad_cost').before,100);assert.equal(o.status,'observing');
});
test('missing, duplicate, null and unverified advertising data cannot become zero or a detected change',()=>{
 const g=dailyRecommendationGroups([offer()])[0];
 for(const mutate of [v=>v.pilot_observations.P1.advertising.daily.pop(),v=>v.pilot_observations.P1.advertising.daily.push(v.pilot_observations.P1.advertising.daily.at(-1)),v=>v.pilot_observations.P1.advertising.daily.at(-1).metrics.cost=null,v=>v.pilot_observations.P1.advertising.items[0].verification='unverified']){
  const v=view('2026-11-25');mutate(v);const o=recommendationObservation(g,v);assert.equal(o.status,'checking');assert.deepEqual(o.metrics,[]);
 }
});
test('admin counts unique daily recommendations while preserving request logs and first baseline',()=>{
 const t={product_id:'P1',action_id:'AD02',product_name:full,action_name:'일예산 감액 전 확인',records:[],status:'proposed',source:{snapshot:{id:'FIRST'}},action:{name:'감액 확인'}};
 const requests=[{id:'R1',store_id:'imwood',audience:'seller',delivery:'returned',created_at:'2026-11-23T01:00:00Z',tasks:[t]}, {id:'R2',store_id:'imwood',audience:'seller',delivery:'sent',created_at:'2026-11-23T02:00:00Z',tasks:[{...t,source:{snapshot:{id:'SECOND'}}}]}, {id:'R3',store_id:'imwood',audience:'seller',delivery:'failed',created_at:'2026-11-23T03:00:00Z',tasks:[t]}];
 const unique=uniqueDeliveredRecommendations(requests);assert.equal(unique.length,1);assert.equal(unique[0].request_count,2);assert.equal(unique[0].first_source.snapshot.id,'FIRST');assert.equal(requests.length,3);
 const snapshot=attachPilotOutcomes({decisions:requests,daily_recommendations:unique},view());assert.equal(snapshot.daily_recommendations[0].observation.status,'waiting');assert.equal(snapshot.daily_recommendations[0].product_label,'심상무 O');
 assert.equal(uniqueDeliveredRecommendations([...requests,{...requests[0],id:'TEST',audience:'tester'}]).length,2);
});
test('Kakao shows one concise recommendation for repeated offers without creating records or completion buttons',async()=>{
 const events=[offer(),offer('O2','2026-11-23T02:00:00Z')];
 const result=await kakaoTurn({payload:{userRequest:{utterance:'작업 기록·성과 확인'}},session:{},overview:view(),events,ownerPilot:true,now:new Date('2026-11-23T03:00:00Z')});
 validateKakaoResponse(result.response);const text=JSON.stringify(result.response);
 assert.match(text,/최근 추천 기록 \(1건\)/);assert.match(text,/심상무 O 광고 유지·감액 점검/);assert.match(text,/새 자료 대기/);assert.ok(!text.includes(full));assert.ok(!/owner_applied|owner_checked|실제 적용 여부는 아직/.test(text));assert.equal(result.event,null);assert.equal(events.length,2);
});
