// Describe only verified product-ad links overlapping the displayed period.
export function advertisingSource(meta, links = [], period = null) {
  const verified = links.filter(l => l.verification === 'verified' &&
    (!period || l.valid_from <= period.end && l.valid_to >= period.start));
  const inventory = new Map((meta?.ad_inventory || []).map(a => [a.ad_id, a]));
  const types = [...new Set(verified.map(l => inventory.get(l.ad_id)?.type || null))];
  return {
    platform: meta ? '네이버 검색광고' : '플랫폼 미확인',
    types: types.length ? types.map(t => ({code: t, label: t === 'SHOPPING_PRODUCT_AD' ? '쇼핑검색광고' : '광고 유형 미확인'})) : [{code: null, label: '광고 유형 미확인'}],
    linked_ads: verified.length,
    placement_note: '검색 결과·쇼핑 탭 등 실제 노출 지면은 이 집계에서 확인할 수 없어요.',
  };
}
