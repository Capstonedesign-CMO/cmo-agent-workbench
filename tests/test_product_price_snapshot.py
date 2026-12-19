from conftest import edit


def test_catalog_discount_and_policy_reach_context_with_distinct_observation_times(workspace, client):
    path, _, _ = workspace
    def catalog(body):
        product = body['contents'][0]['channelProducts'][0]
        product.update(salePrice=42000, discountedPrice=38500)
    edit(path/'commerce-products-page1.json', catalog)
    edit(path/'commerce-detail-1001.json', lambda body: body['originProduct'].update(
        salePrice=42000, customerBenefit={'immediateDiscountPolicy': {'discountMethod': {
            'value': 3500, 'unitType': 'WON', 'startDate': '2026-10-01T00:00:00+09:00',
            'endDate': '2026-11-30T23:59:59+09:00'}}}))
    response = client.get('/products/1001/context')
    assert response.status_code == 200, response.text
    product = response.json()['product']
    assert product['price'] == '42000'
    assert product['price_snapshot']['discounted_price'] == '38500'
    assert product['price_snapshot']['discounted_price_present'] is True
    assert product['price_snapshot']['benefits_present'] is True
    assert product['price_snapshot']['channel_product_id'] == '2001'
    assert product['price_snapshot']['observed_at']
    assert product['price_snapshot']['benefits_observed_at']
    assert product['customer_benefits']['immediateDiscountPolicy']['discountMethod']['value'] == 3500


def test_missing_discount_is_unknown_and_not_an_undiscounted_price(workspace, client):
    product = client.get('/products/1001/context').json()['product']
    snapshot = product['price_snapshot']
    assert snapshot['discounted_price'] is None
    assert snapshot['discounted_price_present'] is False
    assert snapshot['benefits_present'] is False
