// The catalogue is generated from marketing_knowledge.py during the build.
export function selectKnowledge(document, catalog) {
  if (!catalog) return null;
  const product = document.product ?? {};
  const conditions = document.seller_conditions ?? {};
  const advertising = document.analysis?.advertising ?? {};
  const hasText = Boolean((product.detail_text ?? '').trim());
  const triggers = {
    always: true,
    advertising: ['complete', 'partial'].includes(advertising.status) || conditions.advertising_budget_won != null,
    detail_text: hasText,
    product_material: hasText || Boolean(product.detail_image_urls?.length) || Boolean(product.representative_image_url),
    past_cases: Boolean(document.past_cases?.length),
  };
  return {...structuredClone(catalog), cards: catalog.cards.filter(card => triggers[card.applies_when]).map(card => structuredClone(card))};
}
