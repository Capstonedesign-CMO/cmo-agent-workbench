// Offline replay of an authenticated real snapshot and saved Jev responses.
// Inputs stay in ignored var/; no keys, paid model calls or store writes.
import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';
import {withJevActions} from '../deploy/cloudflare/kakao-decision.mjs';
import {kakaoTurn,validateKakaoResponse} from '../deploy/cloudflare/kakao-pilot.mjs';
import {ownerPilotResults} from '../deploy/cloudflare/chat-pilot.mjs';
import {briefTaskCandidates} from '../deploy/cloudflare/kakao-store-brief.mjs';
import {fingerprint} from '../deploy/cloudflare/mvp-v2-compare.mjs';
const dir=path.resolve(process.argv[2]||'var/kakao-execution-20261123');
let overview=JSON.parse(await fs.readFile(path.join(dir,'overview.json'),'utf8'));
const results=JSON.parse(await fs.readFile(path.join(dir,'jev.json'),'utf8'));
for(const result of results){assert.equal(result.status,'completed');const p=overview.top3.find(p=>p.product_id===result.product_id);assert.ok(p);overview=withJevActions(overview,{...result,cache_key:await fingerprint(p,'jev')});}
overview={...overview,seller_flow:'store-brief.v1',execution_flow:true,recommendation_request_id:'real_replay_20261123'};
const now=new Date(process.env.CMO_REPLAY_NOW||new Date().toISOString());
const turn=await kakaoTurn({payload:{userRequest:{utterance:'가게 현황·추천 작업'}},session:{},overview,events:[],ownerPilot:true,now});validateKakaoResponse(turn.response);
assert.equal(turn.event.type,'offered');assert.equal(turn.event.action.selection.method,'jev_score');
const x=turn.event.action.execution;assert.equal(x.action_id,overview.top3[0].actions[0].id);assert.equal(x.product_id,overview.top3[0].product_id);
const text=JSON.stringify(turn.response);assert.ok(text.includes(x.product_id));assert.ok(text.includes(Number(overview.top3[0].ad_period.recent.cost).toLocaleString('ko-KR')));
const buttons=turn.response.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]);assert.equal(buttons.some(b=>['owner_checked','owner_applied'].includes(b.extra?.cm_cmd)),false);
assert.equal(ownerPilotResults([turn.event],overview).applied,0);
const task=briefTaskCandidates(overview).find(t=>t.product_id===x.product_id&&t.action_id===x.action_id);
const report={source:'real imwood snapshot + saved Jev response replay',snapshot:overview.snapshot,model_calls:0,store_writes:0,
 selected_product:x.product_id,selected_action:x.action_id,selection:x.selection,execution:x,response:turn.response,event:turn.event,
 request:{flow:'store-daily.v1',record_mode:'proposal_only',tasks:[{...task,execution:x}]},checks:{native_response:true,product_bound:true,action_bound:true,no_seller_record_required:true,applied_count:0}};
await fs.writeFile(path.join(dir,'execution-report.json'),JSON.stringify(report,null,2));
await fs.writeFile(path.join(dir,'selected-overview.json'),JSON.stringify(overview,null,2));
console.log(JSON.stringify({snapshot:overview.snapshot.end,product_id:x.product_id,action_id:x.action_id,model:x.selection.model,mode:x.mode,checks:report.checks}));
