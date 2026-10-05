"""Generate fictional raw payloads matching the documented NAVER envelopes.

No actual Imwood data/credentials are used. The metadata around responses is
CMO's capture contract, not additional NAVER response fields.
"""
import json
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "fixtures/demo"


def seed(destination: Path = DEST):
    destination.mkdir(parents=True, exist_ok=True)
    files = []
    stamp = "2026-10-03T09:00:00+09:00"
    start = date(2026, 8, 8)
    days = [start + timedelta(days=i) for i in range(56)]

    def write(name, body, kind, **metadata):
        (destination / name).write_text(json.dumps(body, ensure_ascii=False, indent=2) + "\n")
        files.append({"file": name, "kind": kind, **metadata})

    contents = []
    names = ["원목 십자가 · 목 상품", "원목 트레이 · 목 상품", "원목 책꽂이 · 목 상품", "원목 메모홀더 · 목 상품", "원목 수납함 · 목 상품"]
    for index, name in enumerate(names, 1):
        pid, cid = 1000 + index, 2000 + index
        price = index * 10000 + 25000
        channel = {"originProductNo": pid, "channelProductNo": cid,
                   "channelServiceType": "STOREFARM", "name": name, "statusType": "SALE",
                   "channelProductDisplayStatusType": "ON", "salePrice": price,
                   "stockQuantity": 0 if index == 1 else 10,
                   "representativeImage": {"url": f"https://example.com/cmo-demo/{pid}.jpg"}}
        contents.append({"originProductNo": pid, "channelProducts": [channel]})
        detail = {
            "originProduct": {
                "statusType": "SALE", "name": name, "salePrice": price,
                "stockQuantity": channel["stockQuantity"],
                "detailContent": (f"<div><h2>{name}</h2><p>소재: 원목</p>"
                                  "<p>주문 후 제작하는 상품입니다.</p>"
                                  "<script>doNotIncludeThis()</script>"
                                  f'<img src="https://example.com/cmo-demo/{pid}-detail.jpg"></div>'),
                "images": {"representativeImage": channel["representativeImage"], "optionalImages": []},
                "detailAttribute": {"seoInfo": {"pageTitle": name, "metaDescription": "원목 상품 소개"}},
            },
            "smartstoreChannelProduct": {"channelProductNo": cid, "channelProductDisplayStatusType": "ON"},
        }
        write(f"commerce-detail-{pid}.json", detail, "commerce_detail", origin_product_id=str(pid))
    write("commerce-products-page1.json", {"contents": contents, "page": 1, "size": 50,
          "totalElements": 5, "totalPages": 1, "first": True, "last": True}, "commerce_products")

    orders = []
    serial = 0
    for i, day in enumerate(days):
        for index in range(1, 6):
            if index == 2 and day.weekday() == 6:
                continue
            if index == 4 and i != 45:
                continue
            serial += 1
            quantity = 2 if index == 1 and i < 28 else 1
            if index == 3 and i == 10:
                quantity = 50
            if index == 4:
                quantity = 2
            price = index * 10000 + 25000
            remaining = quantity - 1 if index == 1 and i in {5, 40} else quantity
            po = {
                "productOrderId": f"mock-po-{serial:04d}", "productId": str(2000 + index),
                "originalProductId": str(1000 + index), "productName": names[index - 1],
                "productOrderStatus": "DELIVERED", "initialQuantity": quantity,
                "remainQuantity": remaining, "initialPaymentAmount": quantity * price,
                "remainPaymentAmount": remaining * price,
            }
            if index == 5 and i == 3:
                del po["initialQuantity"]  # One intentionally missing field, not a zero.
            orders.append({"order": {"orderId": f"mock-order-{serial:04d}",
                                      "paymentDate": day.isoformat() + "T12:00:00+09:00"}, "productOrder": po})
    write("commerce-orders-page1.json", {
        "timestamp": stamp, "traceId": "mock-trace-orders",
        "data": {"contents": [{"content": row} for row in orders],
                 "pagination": {"page": 1, "size": len(orders), "hasNext": False}},
    }, "commerce_orders", all_pages_collected=True,
        complete_dates=[d.isoformat() for d in days],
        query={"rangeType": "PAYED_DATETIME", "quantityClaimCompatibility": True,
               "from": start.isoformat() + "T00:00:00+09:00",
               "to": days[-1].isoformat() + "T23:59:59.999+09:00"})

    ads = [{"nccAdId": aid, "nccAdgroupId": "mock-adgroup-1", "customerId": 123456,
            "type": "SHOPPING_PRODUCT_AD", "status": "ELIGIBLE", "userLock": False,
            "ad": "{}"} for aid in ["mock-ad-1", "mock-ad-3", "mock-ad-5"]]
    write("searchad-ads.json", ads, "searchad_ads")
    for aid in ["mock-ad-1", "mock-ad-3", "mock-ad-5"]:
        rows = []
        for i, day in enumerate(days):
            if aid == "mock-ad-5" and i == 35:
                continue
            click = 30 if aid == "mock-ad-1" and i < 28 else 15
            conversions = 1 if i % 3 == 0 else 0
            rows.append({"dateStart": day.isoformat(), "dateEnd": day.isoformat(),
                         "impCnt": 1000, "clkCnt": click, "salesAmt": click * 100,
                         "purchaseCcnt": conversions, "purchaseConvAmt": conversions * 35000})
        write(f"searchad-stats-{aid}.json", {
            "summary": {"dateStart": start.isoformat(), "dateEnd": days[-1].isoformat()},
            "cycleBaseTm": "202610030900", "data": rows,
        }, "searchad_stats", ad_id=aid, time_increment="1", all_rows_collected=True,
            complete_dates=[r["dateStart"] for r in rows])

    manifest = {
        "capture_format_version": "1.0.0", "source_mode": "mock",
        "store_id": "demo-store", "collected_at": stamp, "as_of": "2026-10-03",
        "description": "합성 상품 5개. 아임우드 실제 자료가 아님.", "files": files,
        "ad_product_links": [
            {"ad_id": aid, "product_id": pid, "valid_from": start.isoformat(),
             "valid_to": days[-1].isoformat(), "verification": verification,
             "evidence": "합성 목데이터에서 직접 정의한 연결. NAVER 광고 응답의 필드가 아님."}
            for aid, pid, verification in [
                ("mock-ad-1", "1001", "verified"), ("mock-ad-3", "1003", "current_only"),
                ("mock-ad-5", "1005", "verified")]
        ],
        "past_cases": [],
    }
    (destination / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    return len(orders)


if __name__ == "__main__":
    print(f"Generated {seed()} fictional product-order records in {DEST}")
