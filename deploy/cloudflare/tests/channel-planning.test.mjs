import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import {webcrypto} from 'node:crypto';
import {compareChannels,checkChannelClaims} from '../channel-planning.mjs';
import {makeContext,messages,referenceCatalog,checkOutput,promptBudget} from '../core.mjs';
globalThis.crypto ||= webcrypto;
const at='2026-10-12T01:00:00Z';
const post=(channel,n,clicks,extra={})=>({link_id:channel+n,product_id:'p',channel,published_at:'2026-09-'+String(n+1).padStart(2,'0')+'T01:00:00Z',measurement_started_at:'2026-08-01T01:00:00Z',period:{before_end:'2026-09-15'},brief:{goal:'introduce',audience:'선물을 찾는 분',focus:'원목 소재',offer_confirmed:false},metric:{previous:String(clicks)},...extra});
const fixture=()=>[1,2,3].flatMap(n=>[post('blog',n,12),post('threads',n,4)]);
test('unequal lifetime totals cannot beat equal matched first-week per-post clicks',()=>{
 const input=fixture();input.push(post('threads',20,300,{brief:{goal:'offer'}}));
 const c=compareChannels(input,'p',at),p=c.pairs.blog__threads;
 assert.equal(c.priority_channel,'blog');assert.equal(p.metrics.blog.posts.recent,'3');assert.equal(p.metrics.threads.posts.recent,'3');assert.equal(p.metrics.blog.clicks_per_post.recent,'12.000000');assert.equal(p.metrics.threads.clicks.recent,'12');assert.equal(p.matched.length,3);assert.equal(new Set(p.matched.flatMap(p=>[p.left,p.right])).size,6);
});
test('cross-product, goal, audience, offer, focus and distant publications never get matched',()=>{
 for(const extra of [{product_id:'other'},{brief:{goal:'purchase'}},{brief:{goal:'introduce',audience:'다른 대상'}},{brief:{goal:'introduce',audience:'선물을 찾는 분',focus:'원목 소재',offer_confirmed:true,verified_offer:'무료 배송'}},{brief:{goal:'introduce',audience:'선물을 찾는 분',focus:'다른 소구점'}},{published_at:'2026-10-01T01:00:00Z'}])assert.deepEqual(compareChannels([post('blog',1,10),post('threads',1,5,extra)],'p',at).pairs,{});
});
test('unfinished, late tracking, missing brief and known unmeasurable observations are excluded, never zero',()=>{
 const c=compareChannels([post('blog',1,10,{period:{before_end:'2026-10-12'}}),post('blog',2,10,{measurement_started_at:'2026-09-10T01:00:00Z'}),post('threads',1,10,{brief:null}),post('threads',2,10,{metric:{previous:null}})],'p',at);
 assert.deepEqual(c.excluded,{unfinished:1,late_tracking:1,missing_brief:1,unmeasurable:1});assert.deepEqual(c.pairs,{});assert.equal(c.priority_channel,null);
});
test('small samples, ties and small advantages trigger pilots rather than optimal-channel rankings',()=>{
 for(const items of [[post('blog',1,300),post('threads',1,1)],fixture().map(p=>({...p,metric:{previous:'0'}})),fixture().map(p=>({...p,metric:{previous:p.channel==='blog'?'11':'10'}}))]){const c=compareChannels(items,'p',at);assert.equal(c.priority_channel,null);assert.equal(c.status,'more_data');}
 const empty=compareChannels([],'p',at);assert.deepEqual(empty.test_channels,['blog','threads']);assert.equal(empty.next_test.metric.recent,null);assert.equal(empty.next_test.check_after_publish_days,8);
});
test('conflicting pair winners are not collapsed into a universal best channel',()=>{
 const rows=fixture().concat([1,2,3].flatMap(n=>[post('blog',n+10,2,{brief:{goal:'purchase'}}),post('x',n+10,20,{brief:{goal:'purchase'}})]));
 const c=compareChannels(rows,'p',at);assert.equal(c.status,'mixed');assert.equal(c.priority_channel,null);
});
test('result is order-independent, uses each post at most once per channel pair and never imports ad clicks',()=>{
 const rows=fixture().concat(post('blog',1,500,{link_id:'extra',advertising_clicks:10000}));const c=compareChannels(rows,'p',at),d=compareChannels([...rows].reverse(),'p',at);assert.deepEqual(c,d);assert.doesNotMatch(JSON.stringify(c),/advertising_clicks/);
});
function proposal(){return {action_code:'CREATE_CHANNEL_CONTENT',context_refs:['/analysis/channel_response/comparison'],reason:'다음 소규모 시험을 진행합니다.',steps:['같은 조건으로 게시합니다.'],execution_plan:{mode:'change',target:'네이버 블로그 작성 화면의 제목과 첫 문장',replacement_text:'원목으로 만든 선물을 소개합니다.',record_fields:['게시 URL·실제 게시일·문안 버전'],follow_up_metric_refs:['/analysis/channel_response/comparison/next_test/metric']}};}
test('content harness rejects missing copy, location, channel, source and follow-up, preserves actionable proposal',()=>{
 const context={analysis:{channel_response:{comparison:compareChannels(fixture(),'p',at)}}};
 const run=p=>{const issues=[];checkChannelClaims({type:'proposals',proposals:[p]},context,(code,path,message)=>issues.push({code,path,message}));return issues;};assert.deepEqual(run(proposal()),[]);const english=proposal();english.context_refs=['/analysis/channel_response/comparison/pairs/blog__threads'];english.execution_plan.record_fields=['published_at'];assert.deepEqual(run(english),[]);
 for(const mutate of [p=>p.execution_plan.replacement_text=null,p=>p.execution_plan.mode='check',p=>p.execution_plan.target='홍보 화면',p=>p.context_refs=[],p=>p.execution_plan.follow_up_metric_refs=[],p=>p.execution_plan.record_fields=['변경 문안'],p=>p.reason='최적 채널로 통계적으로 검증했습니다.']){const p=proposal();mutate(p);assert.ok(run(p).length);}
});
test('compact prompt retains matched metric paths, limitations, exact values and next-test metric',async()=>{
 const data=JSON.parse(fs.readFileSync('.cloud-data/analysis.json')),ctx=await makeContext(data,'1001',{seller_conditions:{goal:'홍보 문안 시험'}},true),c=compareChannels(fixture(),'p',at);
 ctx.analysis.channel_response={comparison:c,items:[]};ctx.evidence.push({evidence_id:c.evidence_ref,source:'cmo_channel_comparison',fields:['clicks_per_post'],period:null,collected_at:at,note:'테스트 재현값'});
 assert.ok(referenceCatalog(ctx).includes('/analysis/channel_response/comparison/pairs/blog__threads/metrics/blog/clicks_per_post'));
 const m=messages(ctx,data);assert.ok(m[0].content.includes('같은 일주일'));assert.ok(m[1].content.includes('12.000000'));assert.doesNotMatch(m[1].content,/"left":"blog/);assert.ok(m[1].content.includes('노출수'));assert.equal(c.pairs.blog__threads.matched.length,3);assert.ok(promptBudget(m,ctx).within_limit);
});
