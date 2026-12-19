import test from 'node:test';
import assert from 'node:assert/strict';
import {kakaoTurn,validateKakaoResponse} from '../kakao-pilot.mjs';

const products=Array.from({length:13},(_,i)=>({product_id:`P${i+1}`,name:`원목 상품 ${i+1}`,image_url:`https://shop-phinf.pstatic.net/test${i+1}.jpg`}));
const overview={store:{id:'test'},snapshot:{id:'S1'},top3:products.slice(0,3),qa_products:products};
const buttons=r=>r.template.outputs.flatMap(o=>Object.values(o)[0].buttons||[]);
const items=r=>r.template.outputs[0].listCard.items;
function harness(initial=overview){let session={},current=initial;return {
 setOverview(o){current=o;},
 async say(utterance,extra={}){const turn=await kakaoTurn({payload:{userRequest:{utterance},action:{clientExtra:extra}},overview:current,session,events:[],ownerPilot:true});session=turn.session;validateKakaoResponse(turn.response);return turn.response;},
 async tap(b){assert.ok(b);return this.say(b.messageText,b.extra);},
};}
test('seller browses every product with images, navigates back, and selects a non-Top3 product',async()=>{
 const h=harness(),start=await h.say('홍보글 만들기');
 let page=await h.tap(buttons(start).find(b=>b.label==='전체 상품 보기'));
 const ids=[];
 for(let p=0;p<3;p++){
  assert.match(page.template.outputs[0].listCard.header.title,new RegExp(`${p+1}/3`));
  ids.push(...items(page).map(x=>x.extra.product_id));
  assert.ok(items(page).every(x=>x.imageUrl&&x.extra.snapshot_id==='S1'));
  if(p<2)page=await h.tap(buttons(page).find(b=>b.label==='다음 상품'));
 }
 assert.deepEqual(ids,products.map(p=>p.product_id));
 assert.equal(buttons(page).some(b=>b.label==='다음 상품'),false);
 page=await h.tap(buttons(page).find(b=>b.label==='이전 상품'));
 assert.equal(items(page)[0].extra.product_id,'P6');
 assert.match(items(page)[0].title,/^6\./);
 const channels=await h.tap(items(page)[0]);
 assert.deepEqual(items(channels).map(x=>x.extra.channel),['blog','threads','x','daangn']);
 assert.ok(items(channels).every(x=>x.extra.product_id==='P6'));
});
test('catalog exits a pending search and rejects stale page and product buttons',async()=>{
 const h=harness();await h.say('상품명으로 찾기');
 const first=await h.say('전체 상품 보기');assert.equal(items(first).length,5);
 const next=buttons(first).find(b=>b.label==='다음 상품');
 h.setOverview({...overview,snapshot:{id:'S2'}});
 const stale=await h.tap(next);assert.match(JSON.stringify(stale),/상품 목록이 갱신/);
 const refreshed=await h.tap(buttons(stale).find(b=>b.label==='전체 상품 보기'));
 assert.ok(items(refreshed).every(x=>x.extra.snapshot_id==='S2'));
 assert.match(JSON.stringify(await h.tap(items(first)[0])),/상품 자료가 바뀌었어요/);
});
test('empty, single-page and invalid page inputs stay within Kakao list limits',async()=>{
 assert.match(JSON.stringify(await harness({...overview,top3:[],qa_products:[]}).say('전체 상품 보기')),/자료가 아직 없어요/);
 const h=harness({...overview,qa_products:products.slice(0,1)});
 for(const page of [-2,999,'2',1.5]){
  const result=await h.say('목록',{cm_cmd:'content_catalog',page});
  assert.equal(items(result).length,1);
  assert.equal(buttons(result).some(b=>['다음 상품','이전 상품'].includes(b.label)),false);
 }
});
