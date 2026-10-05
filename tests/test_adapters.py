import copy
import json

import pytest

from conftest import edit


def test_channel_origin_mismatch_is_source_error(workspace, client):
    data, _, _ = workspace
    edit(data / "commerce-orders-page1.json", lambda x: x["data"]["contents"][0]["content"]["productOrder"].update(originalProductId="1002"))
    response = client.get("/products/1001/context")
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_SOURCE_DATA"


def test_identical_order_duplicate_not_double_counted(workspace, client):
    data, _, _ = workspace
    edit(data / "commerce-orders-page1.json", lambda x: x["data"]["contents"].append(copy.deepcopy(x["data"]["contents"][0])))
    q = client.get("/products/1001/context").json()["analysis"]["orders"]["initial_quantity"]
    assert q["previous"] == "56"


def test_conflicting_duplicate_rejected(workspace, client):
    data, _, _ = workspace
    def mutate(x):
        duplicate = copy.deepcopy(x["data"]["contents"][0])
        duplicate["content"]["productOrder"]["remainQuantity"] = 0
        x["data"]["contents"].append(duplicate)
    edit(data / "commerce-orders-page1.json", mutate)
    assert client.get("/products/1001/context").status_code == 422


def test_order_query_envelope_updates_latest_remaining_quantity(workspace, client):
    data, _, _ = workspace
    raw = json.loads((data / "commerce-orders-page1.json").read_text())
    row = copy.deepcopy(raw["data"]["contents"][0]["content"])
    row["productOrder"]["remainQuantity"] = 0
    row["productOrder"]["remainPaymentAmount"] = 0
    (data / "order-query.json").write_text(json.dumps({"data": [row]}))
    def extend(x):
        x["collected_at"] = "2026-10-03T10:00:00+09:00"
        # Initial capture retains its own collection timestamp.
        for e in x["files"]:
            e["collected_at"] = "2026-10-03T09:00:00+09:00"
        x["files"].append({"file": "order-query.json", "kind": "commerce_order_query",
                           "collected_at": "2026-10-03T10:00:00+09:00"})
    edit(data / "manifest.json", extend)
    body = client.get("/products/1001/context").json()
    assert body["analysis"]["orders"]["initial_quantity"]["previous"] == "56"
    assert body["analysis"]["orders"]["remaining_quantity"]["previous"] == "53"


def test_payment_day_uses_kst(workspace, client):
    data, _, _ = workspace
    def mutate(x):
        row = x["data"]["contents"][0]["content"]
        row["order"]["paymentDate"] = "2026-08-08T18:00:00Z"  # 08-09 in KST.
    edit(data / "commerce-orders-page1.json", mutate)
    rows = client.get("/products/1001/context?include_series=true").json()["analysis"]["orders"]["daily"]
    assert rows[0]["initial_quantity"] == "0"
    assert rows[1]["initial_quantity"] == "4"


@pytest.mark.parametrize("field,value", [("initialQuantity", "NaN"), ("initialQuantity", -1), ("initialQuantity", True), ("remainQuantity", 999)])
def test_invalid_numbers_are_rejected(workspace, client, field, value):
    data, _, _ = workspace
    edit(data / "commerce-orders-page1.json", lambda x: x["data"]["contents"][0]["content"]["productOrder"].update({field: value}))
    assert client.get("/products/1001/context").status_code == 422


def test_incomplete_pages_cannot_establish_coverage(workspace, client):
    data, _, _ = workspace
    edit(data / "commerce-orders-page1.json", lambda x: x["data"]["pagination"].update(hasNext=True))
    assert client.get("/products/1001/context").status_code == 422


def test_filtered_orders_cannot_claim_full_coverage(workspace, client):
    data, _, _ = workspace
    def mutate(x):
        entry = next(e for e in x["files"] if e["kind"] == "commerce_orders")
        entry["query"]["productOrderStatuses"] = ["DELIVERED"]
    edit(data / "manifest.json", mutate)
    assert client.get("/products/1001/context").status_code == 422


def test_summary_ad_stats_not_accepted_as_daily(workspace, client):
    data, _, _ = workspace
    edit(data / "searchad-stats-mock-ad-1.json", lambda x: x["data"][0].update(dateEnd="2026-08-09"))
    assert client.get("/products/1001/context").status_code == 422


def test_unknown_response_shape_returns_source_error_not_404(workspace, client):
    data, _, _ = workspace
    (data / "commerce-orders-page1.json").write_text('{}')
    response = client.get("/products/1001/context")
    assert response.status_code == 422


def test_reviewed_past_cases_and_opt_out(workspace, client):
    data, _, _ = workspace
    case = {"case_id": "case-1", "product_id": "1001", "action": "규격 설명 보완",
            "executed_at": "2026-08-01T09:00:00+09:00", "observed_changes": {"orders": "5"},
            "concurrent_changes": ["같은 기간 할인 행사"], "outcome_type": "observational",
            "review_status": "reviewed", "observation_evidence": "mock-example-1"}
    edit(data / "manifest.json", lambda x: x.update(past_cases=[case, dict(case, case_id="unreviewed", review_status="unreviewed")]))
    assert [c["case_id"] for c in client.get("/products/1001/context").json()["past_cases"]] == ["case-1"]
    assert client.post("/products/1001/context", json={"include_past_cases": False}).json()["past_cases"] == []


def test_output_service_can_supply_past_cases(client):
    case = {"case_id": "output-case-1", "product_id": "1001", "action": "규격 설명 보완",
            "executed_at": "2026-08-01T09:00:00+09:00", "observed_changes": {"orders": "5"},
            "concurrent_changes": [], "outcome_type": "observational", "review_status": "reviewed",
            "observation_evidence": "observation-1", "execution_id": "execution-1",
            "situation": {"goal": "규격 안내"}}
    response = client.post("/products/1001/context", json={"past_cases": [case]})
    assert response.status_code == 200
    assert response.json()["past_cases"][0]["execution_id"] == "execution-1"


def test_decimal_ad_amount_not_rounded_by_json_float(workspace, client):
    data, _, _ = workspace
    path = data / "searchad-stats-mock-ad-1.json"
    path.write_text(path.read_text().replace('"purchaseConvAmt": 35000', '"purchaseConvAmt": 35000.123456789123456789', 1))
    revenue = client.get("/products/1001/context").json()["analysis"]["advertising"]["metrics"]["purchase_revenue"]
    assert revenue["previous"] == "350000.123456789123456789"


def test_supplementary_query_alone_does_not_establish_date_coverage(workspace, client):
    data, _, _ = workspace
    raw = json.loads((data / "commerce-orders-page1.json").read_text())
    rows = [r["content"] for r in raw["data"]["contents"]]
    (data / "orders-query.json").write_text(json.dumps({"data": rows}))
    def replace(x):
        x["files"] = [e for e in x["files"] if e["kind"] != "commerce_orders"]
        x["files"].append({"kind": "commerce_order_query", "file": "orders-query.json"})
    edit(data / "manifest.json", replace)
    response = client.get("/products/1001/context")
    assert response.status_code == 200
    assert response.json()["analysis"]["orders"]["initial_quantity"]["recent"] is None
