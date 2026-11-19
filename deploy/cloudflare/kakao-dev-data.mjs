import {buildMvpV2} from './mvp-v2.mjs';
import {koreaDay} from './chat-pilot.mjs';
import {safeImageURL} from './product-visual.mjs';

export function devDecisionOverview(now = new Date(), images = {}) {
  const today = koreaDay(now);
  const day = daysAgo => new Date(Date.parse(today + 'T00:00:00Z') - daysAgo * 86400000).toISOString().slice(0, 10);
  const end = day(1);
  const collectedAt = today + 'T00:00:00+09:00';
  const examples = [
    {name: '테스트 원목 받침대', before: 2, recent: 1, adCost: 1200, conversions: 0},
    {name: '테스트 나무 수납함', before: 2, recent: 0, adCost: 0, conversions: 0},
    {name: '테스트 원목 찻상', before: 1, recent: 3, adCost: 0, conversions: 0},
  ];
  const records = examples.map((example, index) => {
    const id = 'DEV-' + (index + 1);
    return {
      product: {product_id: id, name: example.name, sale_status: 'SALE', collected_at: collectedAt},
      order_daily: Array.from({length: 180}, (_, i) => ({
        date: day(180 - i), status: 'complete', initial_quantity: i < 152 ? example.before : example.recent,
      })),
      advertising: example.adCost ? {
        status: 'available',
        items: [{product_id: id, verification: 'verified', valid_from: day(180), valid_to: end}],
        daily: Array.from({length: 28}, (_, i) => ({
          date: day(28 - i), status: 'complete',
          metrics: {cost: example.adCost, clicks: 10, impressions: 500, purchase_conversions: example.conversions, purchase_revenue: 0},
        })),
      } : {status: 'unavailable'},
    };
  });
  const catalog = {
    store_id: 'kakao-development', name: '크모 개발용 · 상품 사진 예시 · 지표는 가상', snapshot_id: 'kakao-dev-' + end,
    product_snapshot_at: collectedAt, collection_start: day(180), sales_period_end: end,
    items: records.map(({product}, index) => ({
      ...product,
      image_url: safeImageURL(images?.[product.product_id]),
      metrics: {paid_quantity: {previous: 28 * examples[index].before, recent: 28 * examples[index].recent}},
    })),
  };
  return buildMvpV2(catalog, records, {today,includeQaProducts:true});
}
