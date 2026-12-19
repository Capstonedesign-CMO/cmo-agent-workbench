from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from zoneinfo import ZoneInfo

from .html_content import extract_content
from .models import AdLink, Product
from .provider import DataError, RawSnapshot
from .source_details import EXTRA_CAPTURE_KINDS, ORDER_DETAIL_KEYS, ORDER_LEVEL_KEYS, CLAIM_KEYS, DELIVERY_KEYS, project_fields, project_claims

KST = ZoneInfo("Asia/Seoul")


def number(value: Any, field_name: str) -> Decimal | None:
    if value is None:
        return None
    if isinstance(value, bool):
        raise DataError(f"{field_name}: boolean is not a number")
    try:
        result = Decimal(str(value))
    except InvalidOperation as exc:
        raise DataError(f"{field_name}: invalid decimal") from exc
    if not result.is_finite() or result < 0:
        raise DataError(f"{field_name}: expected finite non-negative number")
    integer_fields = {"initialQuantity", "remainQuantity", "initialPaymentAmount", "remainPaymentAmount",
                      "impCnt", "clkCnt", "salesAmt", "purchaseCcnt", "salePrice", "stockQuantity"}
    if field_name in integer_fields and result != result.to_integral_value():
        raise DataError(f"{field_name}: expected an integer")
    return result


def instant(value: str) -> datetime:
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise DataError("timestamp must contain timezone")
    return result


def identifier(value: Any, label: str) -> str:
    if not isinstance(value, (str, int)) or isinstance(value, bool) or not str(value).strip():
        raise DataError(f"{label}: identifier missing")
    return str(value).strip()


@dataclass
class Order:
    order_id: str  # Internal de-duplication only; not sent to the LLM.
    product_id: str
    payment_day: date
    observed_at: datetime
    values: dict[str, Decimal | None]
    status: str | None
    payment_order_id: str | None = None
    details: dict[str, Any] = field(default_factory=dict)


@dataclass
class AdDay:
    ad_id: str
    day: date
    values: dict[str, Decimal | None]
    extra_values: dict[str, Decimal | None] = field(default_factory=dict)


@dataclass
class Normalized:
    raw: RawSnapshot
    products: dict[str, Product]
    orders: list[Order]
    ads: dict[str, dict]
    ad_days: list[AdDay]
    links: list[AdLink]
    order_coverage: set[date]
    ad_coverage: dict[str, set[date]]
    warnings_by_product: dict[str, list[str]] = field(default_factory=dict)
    ad_available_at: dict[str, datetime] = field(default_factory=dict)


ORDER_FIELDS = {
    "initial_quantity": "initialQuantity", "remaining_quantity": "remainQuantity",
    "initial_payment_amount": "initialPaymentAmount",
    "remaining_payment_amount": "remainPaymentAmount",
}
AD_FIELDS = {
    "impressions": "impCnt", "clicks": "clkCnt", "cost": "salesAmt",
    "purchase_conversions": "purchaseCcnt", "purchase_revenue": "purchaseConvAmt",
}


def verified_order_dates(snapshot: RawSnapshot) -> set[date]:
    """Coverage is a property of the full query/page group, never a property of a single order row."""
    groups = {}
    for entry in snapshot.manifest["files"]:
        if entry["kind"] != "commerce_orders":
            continue
        query = entry.get("query", {})
        grouping = (query.get("from"), query.get("to"),
                    entry.get("collected_at", snapshot.manifest["collected_at"]))
        groups.setdefault(grouping, []).append(entry)
    covered = set()
    for group in groups.values():
        if not any(entry.get("all_pages_collected") is True for entry in group):
            continue
        query = group[0].get("query", {})
        if query.get("rangeType", "PAYED_DATETIME") != "PAYED_DATETIME":
            raise DataError("complete order dates require payment-date query")
        if any(query.get(key) is not None for key in ["productOrderStatuses", "claimStatuses", "placeOrderStatusType", "fulfillment"]):
            raise DataError("filtered order query cannot establish full paid-order coverage")
        start, end = instant(query["from"]).astimezone(KST), instant(query["to"]).astimezone(KST)
        pages = [snapshot.payloads[entry["file"]]["data"]["pagination"] for entry in group]
        pages.sort(key=lambda p: p["page"])
        if [p["page"] for p in pages] != list(range(1, len(pages) + 1)) or pages[-1].get("hasNext") is not False:
            raise DataError("all_pages_collected conflicts with missing/final page")
        if any(p.get("hasNext") is not True for p in pages[:-1]):
            raise DataError("unexpected non-final pagination state")
        for entry in group:
            for value in entry.get("complete_dates", []):
                day = date.fromisoformat(value)
                beginning = datetime.combine(day, datetime.min.time(), tzinfo=KST)
                ending = datetime.combine(day, datetime.max.time(), tzinfo=KST)
                # Official datetime uses milliseconds; accept 23:59:59.999 as end-of-day.
                if start > beginning or end < ending.replace(microsecond=999000):
                    raise DataError("complete date outside full-day query bounds")
                covered.add(day)
    return covered


def normalize(snapshot: RawSnapshot, max_detail_chars: int) -> Normalized:
    manifest = snapshot.manifest
    collected_at = instant(manifest["collected_at"])
    products: dict[str, Product] = {}
    channels: dict[str, str] = {}
    details = {}
    detail_collected_at = {}
    warnings = {}
    available_at = {}
    order_records: dict[str, Order] = {}
    ads = {}
    ad_days: dict[tuple[str, date], AdDay] = {}
    order_coverage = verified_order_dates(snapshot)
    ad_coverage: dict[str, set[date]] = {}
    files = manifest["files"]

    for entry in files:
        if entry["kind"] not in {"commerce_detail", "commerce_products", "commerce_orders", "commerce_order_query", "searchad_ads", "searchad_stats"} | EXTRA_CAPTURE_KINDS:
            raise DataError("unknown capture kind: " + entry["kind"])
        if entry["kind"] == "commerce_detail":
            pid = identifier(entry["origin_product_id"], "origin_product_id")
            if pid in details:
                raise DataError("duplicate detail capture: " + pid)
            details[pid] = snapshot.payloads[entry["file"]]
            detail_collected_at[pid] = instant(entry.get("collected_at", manifest["collected_at"]))

    for entry in files:
        if entry["kind"] != "commerce_products":
            continue
        body = snapshot.payloads[entry["file"]]
        for row in body["contents"]:
            pid = identifier(row["originProductNo"], "originProductNo")
            available = [p for p in row.get("channelProducts", [])
                         if p.get("channelServiceType") == "STOREFARM"]
            if not available:
                continue
            if pid in products:
                raise DataError("duplicate originProductNo in list: " + pid)
            channel_ids = [identifier(p["channelProductNo"], "channelProductNo") for p in available]
            for cid in channel_ids:
                if cid in channels and channels[cid] != pid:
                    raise DataError("channel product linked to two origins: " + cid)
                channels[cid] = pid
            channel = available[0]
            origin = details.get(pid, {}).get("originProduct", {})
            text, html_images, text_status = extract_content(origin.get("detailContent"), max_detail_chars)
            image_block = origin.get("images") or {}
            image = (image_block.get("representativeImage") or channel.get("representativeImage") or {}).get("url")
            optional = [p.get("url") for p in image_block.get("optionalImages", []) if p.get("url")]
            attributes = origin.get("detailAttribute") or {}
            products[pid] = Product(
                product_id=pid, channel_product_ids=channel_ids,
                name=origin.get("name", channel["name"]),
                sale_status=origin.get("statusType", channel.get("statusType")),
                price=number(origin.get("salePrice", channel.get("salePrice")), "salePrice"),
                stock_quantity=number(origin.get("stockQuantity", channel.get("stockQuantity")), "stockQuantity"),
                representative_image_url=image, detail_text=text,
                detail_image_urls=list(dict.fromkeys(optional + html_images)),
                detail_text_status=text_status, options=attributes.get("optionInfo"),
                seo=attributes.get("seoInfo"),
                customer_benefits=origin.get("customerBenefit"),
                delivery_info=origin.get("deliveryInfo"),
                price_snapshot={
                    "base_price": str(number(channel.get("salePrice", origin.get("salePrice")), "salePrice")) if channel.get("salePrice", origin.get("salePrice")) is not None else None,
                    "discounted_price": str(number(channel["discountedPrice"], "salePrice")) if channel.get("discountedPrice") is not None else None,
                    "discounted_price_present": channel.get("discountedPrice") is not None,
                    "benefits_present": isinstance(origin.get("customerBenefit"), dict),
                    "observed_at": instant(entry.get("collected_at", manifest["collected_at"])).isoformat(),
                    "benefits_observed_at": detail_collected_at.get(pid, instant(entry.get("collected_at", manifest["collected_at"]))).isoformat(),
                    "channel_product_id": channel_ids[0],
                    "source": "commerce.products.channelProducts.salePrice/discountedPrice + commerce.detail.customerBenefit",
                },
                collected_at=detail_collected_at.get(pid, instant(entry.get("collected_at", manifest["collected_at"]))),
                evidence_refs=["E_PRODUCT_" + pid],
            )

    for entry in files:
        kind = entry["kind"]
        body = snapshot.payloads[entry["file"]]
        if kind in {"commerce_orders", "commerce_order_query"}:
            observed = instant(entry.get("collected_at", manifest["collected_at"]))
            if observed > collected_at:
                raise DataError("entry collection time exceeds manifest collection time")
            if kind == "commerce_orders":
                records = [row["content"] for row in body["data"]["contents"]]
            else:
                records = body["data"]
            for record in records:
                po = record["productOrder"]
                oid = identifier(po.get("productOrderId"), "productOrderId")
                channel_id = identifier(po.get("productId"), "productId")
                pid = channels.get(channel_id)
                original = po.get("originalProductId")
                if pid is None:
                    # Do not guess a product match from the name.
                    raise DataError("order channel product not found in catalog: " + channel_id)
                if original is not None and str(original) != pid:
                    raise DataError("order origin/channel product mismatch: " + oid)
                paid = record["order"].get("paymentDate")
                if paid is None:
                    raise DataError("paymentDate missing for paid-order capture: " + oid)
                values = {k: number(po.get(v), v) for k, v in ORDER_FIELDS.items()}
                for initial, remaining in [("initial_quantity", "remaining_quantity"), ("initial_payment_amount", "remaining_payment_amount")]:
                    if values[initial] is not None and values[remaining] is not None and values[remaining] > values[initial]:
                        raise DataError("remaining value exceeds initial value: " + oid)
                if any(v is None for v in values.values()):
                    warnings.setdefault(pid, []).append("주문 최초·잔여 필드 미확보")
                order = Order(oid, pid, instant(paid).astimezone(KST).date(), observed,
                              values, po.get("productOrderStatus"), str(record["order"]["orderId"]) if record["order"].get("orderId") is not None else None)
                order.details.update(project_fields(po, ORDER_DETAIL_KEYS))
                if isinstance(po.get('productOption'), str):
                    order.details['productOption'] = po['productOption']
                order.details.update(project_fields(record['order'], ORDER_LEVEL_KEYS))
                claims = project_claims(record)
                order.details.update(project_fields(claims, {'claimType', 'claimStatus'}))
                for container in (claims, claims.get('currentClaim', {})):
                    order.details.update(project_fields(container, {'claimType', 'claimStatus'}))
                    for kind, fields in CLAIM_KEYS.items():
                        order.details.update(project_fields(container.get(kind), fields))
                order.details.update(project_fields(claims.get('delivery'), DELIVERY_KEYS))
                old = order_records.get(oid)
                if old and old.observed_at == observed and old != order:
                    raise DataError("conflicting duplicate productOrderId: " + oid)
                if old is None or observed > old.observed_at:
                    order_records[oid] = order
        elif kind == "searchad_ads":
            for ad in body:
                aid = identifier(ad.get("nccAdId"), "nccAdId")
                if aid in ads and ads[aid] != ad:
                    raise DataError("conflicting nccAdId: " + aid)
                ads[aid] = ad
        elif kind == "searchad_stats":
            if str(entry.get("time_increment")) != "1" or not entry.get("ad_id"):
                raise DataError("daily stats require a single ad_id and time_increment=1")
            aid = identifier(entry["ad_id"], "ad_id")
            body = body.get("dailyStatResponse", body)
            if body.get("cycleBaseTm"):
                available_at[aid] = datetime.strptime(body["cycleBaseTm"], "%Y%m%d%H%M").replace(tzinfo=KST)
            for row in body["data"]:
                day = date.fromisoformat(row["dateStart"])
                if row["dateStart"] != row["dateEnd"]:
                    raise DataError("multi-day stats row cannot be treated as a daily row")
                if row.get("id") is not None and str(row["id"]) != aid:
                    raise DataError("stats response entity differs from request ad_id")
                record = AdDay(aid, day, {k: number(row.get(v), v) for k, v in AD_FIELDS.items()},
                               {k: number(row.get(k), k) for k in ('avgRnk', 'ccnt', 'convAmt') if k in row})
                if (aid, day) in ad_days and ad_days[aid, day] != record:
                    raise DataError("conflicting duplicate ad/date stats")
                ad_days[aid, day] = record
            if entry.get("all_rows_collected") is True:
                ad_coverage.setdefault(aid, set()).update(
                    date.fromisoformat(d) for d in entry.get("complete_dates", []))

    links = [AdLink.model_validate(p) for p in manifest.get("ad_product_links", [])]
    for link in links:
        if link.product_id not in products or link.ad_id not in ads:
            raise DataError("ad mapping references an unknown product/ad")
        if link.valid_from > link.valid_to:
            raise DataError("ad mapping date interval is reversed")
    for index, link in enumerate(links):
        for other in links[index + 1:]:
            if link.ad_id == other.ad_id and link.verification == other.verification == "verified":
                if max(link.valid_from, other.valid_from) <= min(link.valid_to, other.valid_to):
                    raise DataError("overlapping verified ad/product link intervals")
    return Normalized(snapshot, products, list(order_records.values()), ads,
                      list(ad_days.values()), links, order_coverage, ad_coverage,
                      {pid: sorted(set(items)) for pid, items in warnings.items()}, available_at)
