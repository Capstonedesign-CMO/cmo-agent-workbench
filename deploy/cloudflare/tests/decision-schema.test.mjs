import test from 'node:test';
import assert from 'node:assert/strict';
import {decisionSchema,withoutVerifiedIdentifiers} from '../decision-schema.mjs';
const context={product:{product_id:'11101827140',channel_product_ids:['11154378767']},analysis:{orders:{initial_quantity:{unit:'개',recent:'0',status:'complete'}},advertising:{items:[{ad_id:'nad-a001-02-000000399247384',product_id:'11101827140',verification:'verified'},{ad_id:'nad-a001-02-000000999999999',product_id:'wrong',verification:'verified'}],metrics:{cost:{unit:'원',recent:'13335',status:'partial'}}}}};
test('transport restricts metric paths without altering the validation schema or context',()=>{
 const s={type:'object',properties:{follow_up_metric_refs:{type:'array',maxItems:3,items:{type:'string'}}}},saved=JSON.stringify([s,context]);
 const out=decisionSchema(s,context);assert.deepEqual(out.properties.follow_up_metric_refs.items.enum,['/analysis/orders/initial_quantity','/analysis/advertising/metrics/cost']);assert.equal(out.properties.follow_up_metric_refs.maxItems,3);assert.equal(JSON.stringify([s,context]),saved);
 assert.ok(!out.properties.follow_up_metric_refs.items.enum.includes('/analysis/orders/initial_quantity /analysis/orders/initial_quantity'));
});
test('only exact selected-product and verified linked-ad IDs are excluded from metric prose',()=>{
 const known='상품번호 11101827140, 채널상품번호 11154378767, 광고 nad-a001-02-000000399247384';
 assert.doesNotMatch(withoutVerifiedIdentifiers(known,context),/[0-9]/);
 for(const text of ['상품번호 11101827141','광고 nad-a001-02-000000999999999','11101827140원','11154378767 개','가격 13335원','전환 0건','상품번호 111018271400'])assert.match(withoutVerifiedIdentifiers(text,context),/[0-9]/);
});
