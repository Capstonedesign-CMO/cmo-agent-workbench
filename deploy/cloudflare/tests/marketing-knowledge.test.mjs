import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { selectKnowledge } from '../marketing-knowledge.mjs';
import { messages } from '../core.mjs';

const data = JSON.parse(fs.readFileSync('.cloud-data/analysis.json', 'utf8'));
test('cloud prompt selects only applicable guidance and preserves the input', () => {
  const ctx = structuredClone(data.contexts['1001']);
  ctx.product.detail_text = null;
  ctx.product.detail_image_urls = [];
  ctx.product.representative_image_url = null;
  ctx.seller_conditions.advertising_budget_won = null;
  ctx.analysis.advertising.status = 'unavailable';
  ctx.past_cases = [];
  const before = structuredClone(ctx);
  const applied = JSON.parse(messages(ctx,data)[0].content.split('\n적용 지침:\n')[1]);
  assert.deepEqual(applied.marketing_knowledge.cards.map(c => c.id), ['K02','K03','K05','K10','K01','K14']);
  assert.equal(applied.marketing_knowledge.version, data.marketing_knowledge.version);
  assert.deepEqual(ctx, before);
  ctx.seller_conditions.advertising_budget_won = '0';
  ctx.product.detail_text = '확인된 상품 원문';
  ctx.past_cases = [{case_id:'actual'}];
  const selected = selectKnowledge(ctx,data.marketing_knowledge);
  assert.deepEqual(selected.cards.map(c => c.id), ['K02','K03','K05','K10','K01','K04','K07','K09','K13','K14']);
  selected.cards[0].instruction = 'changed';
  assert.notEqual(data.marketing_knowledge.cards[0].instruction, 'changed');
});
