import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {reviewSeo} from '../seo-review.mjs';
import {ACTION_CATALOG as current} from '../generated/action-catalog-v05.mjs';
import {ACTION_CATALOG as old} from '../generated/action-catalog-v03.mjs';

test('received 51 cases add source basis while IDs and 50 inherited Action links stay stable',()=>{
 assert.deepEqual(current.case_catalog.cases.map(c=>c.id),old.case_catalog.cases.map(c=>c.id));
 assert.deepEqual(current.case_to_actions,old.case_to_actions);
 assert.deepEqual(current.actions.map(a=>[a.id,a.case_ids]),old.actions.map(a=>[a.id,a.case_ids]));
 assert.ok(current.case_catalog.cases.every(c=>c.basis?.source_ids.length));
 const ids=new Set(Object.keys(current.case_catalog.sources));
 assert.ok(current.case_catalog.cases.every(c=>c.basis.source_ids.every(id=>ids.has(id))));
 assert.equal(current.provenance.received_action_v05,false);
 assert.equal(current.actions.find(a=>a.id==='CT03').local_revision,'seo-review.1');
 const frozen=JSON.parse(readFileSync(new URL('../../../config/decision-v2/catalog.v03.json',import.meta.url)));
 assert.equal(frozen.version,'0.3');
});
test('zero, two or ten usable tags alone do not trigger a quality issue',()=>{
 for(const tags of [[],['룸미러','차걸이'],Array.from({length:10},(_,i)=>({text:`태그${i}`}))]){
  const s=reviewSeo({name:'원목 십자가',seo:{sellerTags:tags}});
  assert.deepEqual(s.tag_issues,[]);assert.equal(s.tags_status,'unassessed_semantics_and_dictionary');
 }
 assert.equal(reviewSeo({name:'원목 십자가'}).tags_status,'not_collected');
});
test('tag text, not code/object string or tag count, is matched to captured fields',()=>{
 const s=reviewSeo({name:'원목 십자가',store_name:'아임우드',search_fields:{brand:'IM WOOD',category_names:['종교용품']},seo:{sellerTags:[{code:12,text:'imwood'},'종교용품','아임우드',{text:'무료 배송'},'성탄선물']}});
 assert.deepEqual(s.tag_issues.map(x=>x.text),['imwood','종교용품','아임우드','무료 배송']);
 assert.ok(s.tag_issues.every(x=>x.kind!=='unrelated'));
});
test('restricted-tag evidence requires a dated explicit flag and same product snapshot',()=>{
 const p={name:'원목 십자가',collected_at:'2026-10-28T00:00:00Z',seo:{sellerTags:[{text:'테스트태그'}]}};
 for(const r of [{text:'테스트태그',restricted:true},{text:'테스트태그',restricted:false,checked_at:'2026-10-28',evidence_ref:'E1',product_collected_at:p.collected_at},{text:'테스트태그',restricted:true,checked_at:'2026-10-28',evidence_ref:'E1',product_collected_at:'2026-10-20'}]){
  assert.deepEqual(reviewSeo({...p,seo:{...p.seo,restricted_tag_checks:[r]}}).tag_issues,[]);
 }
 const r={text:'테스트태그',restricted:true,checked_at:'2026-10-28',evidence_ref:'E1',product_collected_at:p.collected_at};
 assert.equal(reviewSeo({...p,seo:{...p.seo,restricted_tag_checks:[r]}}).tag_issues[0].kind,'restricted_tag');
});
test('title checks handle repeats, narrow promotion patterns and decorative symbols',()=>{
 const s=reviewSeo({name:'★ 원목 원목 십자가 무료배송'});
 assert.deepEqual(s.title_issues.map(x=>x.kind),['repeated_tokens','promotional_text','decorative_symbols']);
 assert.deepEqual(reviewSeo({name:'십자가 10cm (월넛/오크)'}).title_issues,[]);
 assert.equal(reviewSeo({name:'무관한특징 '.repeat(1)+'가'.repeat(120)}).title_issues.length,0);
});
test('missing semantic/context evidence never produces an official rank or assumed irrelevance',()=>{
 const s=reviewSeo({name:'나무 십자가',seo:{sellerTags:[{code:10},{text:'여름휴가'},null,13]}});
 assert.deepEqual(s.tag_issues,[]);assert.equal(s.ranking_score,null);assert.ok(s.unchecked.length);
});
