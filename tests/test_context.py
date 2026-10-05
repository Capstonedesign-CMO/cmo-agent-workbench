import json
from decimal import Decimal

from cmo_context.html_content import extract_content
from cmo_context.metrics import percent
from conftest import edit


def test_known_order_and_ad_results(client):
    response = client.get("/products/1001/context?include_series=true")
    assert response.status_code == 200
    body = response.json()
    q = body["analysis"]["orders"]["initial_quantity"]
    assert (q["previous"], q["recent"], q["difference"], q["change_percent"]) == ("56", "28", "-28", "-50.000000")
    remain = body["analysis"]["orders"]["remaining_quantity"]
    assert (remain["previous"], remain["recent"]) == ("55", "27")
    ads = body["analysis"]["advertising"]["metrics"]
    assert ads["cost"]["previous"] == "84000"
    assert ads["purchase_revenue"]["previous"] == "350000"
    assert ads["roas_percent"]["previous"] == "416.666667"
    assert ads["ctr_percent"]["previous"] == "3.000000"
    assert ads["cpc"]["previous"] == "100.000000"
    assert ads["roas_percent"]["reason"] is None
    assert body["source_mode"] == "mock"
    assert body["periods"]["previous"]["days"] == 28
    assert len(body["analysis"]["orders"]["daily"]) == 56


def test_html_removes_active_content_and_keeps_images(client):
    product = client.get("/products/1001/context").json()["product"]
    assert "doNotIncludeThis" not in product["detail_text"]
    assert "주문 후 제작" in product["detail_text"]
    assert product["detail_image_urls"] == ["https://example.com/cmo-demo/1001-detail.jpg"]
    text, images, status = extract_content('<style>hide</style><p>A &amp; B</p><script>bad</script><img src="javascript:bad"><!--x-->', 4)
    assert (text, images, status) == ("A & ", [], "truncated")


def test_html_limit_change_is_policy_only(workspace, client):
    data, policy, _ = workspace
    edit(data / "commerce-detail-1001.json", lambda x: x["originProduct"].update(detailContent="x" * 200))
    edit(policy, lambda x: x.update(max_detail_chars=100))
    product = client.get("/products/1001/context").json()["product"]
    assert len(product["detail_text"]) == 100
    assert product["detail_text_status"] == "truncated"


def test_unlinked_ad_not_zero(client):
    body = client.get("/products/1002/context").json()
    assert body["analysis"]["advertising"]["status"] == "unavailable"
    assert body["analysis"]["advertising"]["metrics"] == {}
    assert body["analysis"]["orders"]["initial_quantity"]["recent"] == "24"


def test_current_ad_link_does_not_prove_historical_product_stats(client):
    ads = client.get("/products/1003/context").json()["analysis"]["advertising"]
    assert ads["status"] == "unavailable"
    assert ads["items"][0]["verification"] == "current_only"


def test_missing_raw_field_not_zero(client):
    qty = client.get("/products/1005/context").json()["analysis"]["orders"]["initial_quantity"]
    assert qty["previous"] is None
    assert qty["recent"] == "28"
    assert qty["difference"] is None
    assert qty["status"] == "partial"


def test_missing_date_disables_period_comparison(workspace, client):
    data, _, _ = workspace
    def remove_coverage(x):
        next(e for e in x["files"] if e["kind"] == "commerce_orders")["complete_dates"].remove("2026-08-10")
    edit(data / "manifest.json", remove_coverage)
    body = client.get("/products/1001/context").json()
    assert body["analysis"]["orders"]["initial_quantity"]["previous"] is None
    assert "2026-08-10" in body["data_quality"]["orders_missing_dates"]


def test_missing_ad_date_not_zero(client):
    ads = client.get("/products/1005/context").json()["analysis"]["advertising"]
    assert ads["metrics"]["cost"]["recent"] is None
    assert ads["metrics"]["cost"]["previous"] == "42000"
    assert ads["status"] == "partial"


def test_zero_baseline_has_difference_without_percent(client):
    qty = client.get("/products/1004/context").json()["analysis"]["orders"]["initial_quantity"]
    assert (qty["previous"], qty["recent"], qty["difference"]) == ("0", "2", "2")
    assert qty["status"] == "complete" and qty["change_percent"] is None


def test_bulk_order_sensitivity(client):
    large = client.get("/products/1003/context").json()["analysis"]["orders"]["large_order"]
    assert large["previous_max_quantity"] == "50"
    adjusted = large["comparison_excluding_largest_each_period"]
    assert (adjusted["previous"], adjusted["recent"], adjusted["change_percent"]) == ("27", "27", "0.000000")


def test_unknown_fields_are_tolerated(workspace, client):
    data, _, _ = workspace
    edit(data / "commerce-detail-1001.json", lambda x: x["originProduct"].update(futureField={"hello": "world"}))
    assert client.get("/products/1001/context").status_code == 200


def test_customer_pii_not_in_context(workspace, client):
    data, _, _ = workspace
    def add_pii(x):
        c = x["data"]["contents"][0]["content"]
        c["order"].update(ordererName="PII_PRIVATE_NAME", ordererTel="010-SECRET")
        c["productOrder"]["shippingAddress"] = {"baseAddress": "PII_PRIVATE_ADDRESS"}
    edit(data / "commerce-orders-page1.json", add_pii)
    result = client.get("/products/1001/context").text
    assert "PII_PRIVATE" not in result and "010-SECRET" not in result
    assert "mock-po-" not in result and "mock-order-" not in result


def test_context_identifies_missing_conditions_without_generating_questions(client):
    body = client.get("/products/1001/context").json()
    assert body["missing_information"]
    assert "required_questions" not in body
    assert "questions" not in body
    assert all("question" not in item for item in body["missing_information"])
    assert body["input_harness"]["status"] == "ready_with_limitations"


def test_zero_conditions_are_known_and_change_context(client):
    before = client.get("/products/1001/context").json()
    request = {"seller_conditions": {"goal": "납기 유지", "advertising_budget_won": "0",
                                   "additional_weekly_capacity": 0, "promotion_active": False}}
    after = client.post("/products/1001/context", json=request).json()
    assert before["context_id"] != after["context_id"]
    assert not after["missing_information"]
    assert "추가 예산을 사용하는 광고 확대 제안" in after["input_harness"]["unavailable_actions"]
    assert any("공급 확대" in a for a in after["input_harness"]["unavailable_actions"])


def test_idempotent_context_and_archive(workspace, client):
    first = client.get("/products/1001/context").json()
    second = client.get("/products/1001/context").json()
    assert first == second
    data, _, _ = workspace
    edit(data / "commerce-detail-1001.json", lambda x: x["originProduct"].update(salePrice=99999))
    changed = client.get("/products/1001/context").json()
    assert changed["context_id"] != first["context_id"]
    assert client.get("/contexts/" + first["context_id"]).json() == first


def test_policy_change_updates_signals_and_id(workspace, client):
    before = client.get("/products/1001/context").json()
    _, policy, _ = workspace
    edit(policy, lambda x: x.update(quantity_decline_percent=-60, version="draft-0.2.0"))
    after = client.get("/products/1001/context").json()
    assert "ORDER_QUANTITY_DOWN" in [s["code"] for s in before["analysis"]["signals"]]
    assert "ORDER_QUANTITY_DOWN" not in [s["code"] for s in after["analysis"]["signals"]]
    assert after["context_id"] != before["context_id"]


def test_issues_only_rank_available_signals(client):
    body = client.get("/issues").json()
    assert len(body["items"]) <= 3
    assert body["items"][0]["product_id"] == "1001"
    assert all(Decimal(i["score"]) > 0 for i in body["items"])


def test_unknown_products_invalid_parameters(client):
    assert client.get("/products/does-not-exist/context").status_code == 404
    assert client.get("/issues?limit=0").status_code == 422
    assert client.get("/products/1001/context?as_of=2026-10-04").status_code == 422
    assert client.post("/products/1001/context", json={"seller_conditions": {"advertising_budget_won": -1}}).status_code == 422


def test_observations_for_execution_window(client):
    response = client.get("/products/1001/observations?from=2026-09-20&to=2026-10-02")
    assert response.status_code == 200
    assert len(response.json()["order_daily"]) == 13
    assert client.get("/products/1001/observations?from=2026-10-02&to=2026-09-20").status_code == 422


def test_ratio_zero_denominator():
    assert percent(Decimal("10"), Decimal("0")) is None
    assert percent(None, Decimal("1")) is None


def test_openapi_matches_contract(client):
    body = client.get("/openapi.json").json()
    assert "/products/{product_id}/context" in body["paths"]
    assert {"get", "post"}.issubset(body["paths"]["/products/{product_id}/context"])
    assert "MissingInformation" in body["components"]["schemas"]


def test_openapi_decimal_examples_are_readable(client):
    schema = client.get("/openapi.json").json()["components"]["schemas"]
    # Context is now accepted as a request too; FastAPI can split input/output schemas.
    product = schema.get("Product-Output", schema.get("Product"))["properties"]
    assert product["price"]["examples"] == ["35000"]
    assert product["stock_quantity"]["examples"] == ["0"]
    assert product["representative_image_url"]["examples"] == ["https://example.com/cmo-demo/1001.jpg"]
    comparison = schema.get("Comparison-Output", schema.get("Comparison"))["properties"]
    assert comparison["previous"]["examples"] == ["56"]
    assert comparison["difference"]["examples"] == ["-28"]
    # Documentation metadata must not change the actual Decimal response contract.
    actual = client.get("/products/1001/context").json()["product"]
    assert actual["price"] == "35000" and actual["stock_quantity"] == "0"
