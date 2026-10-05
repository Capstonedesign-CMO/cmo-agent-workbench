from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from typing import Callable

from .adapters import AD_FIELDS, ORDER_FIELDS, Normalized
from .domain import DomainPolicy
from .models import (AdvertisingAnalysis, Comparison, DailyAds, DailyOrders,
                     LargeOrder, OrdersAnalysis, Period, Periods, Signal, WeeklyOrders)

HUNDRED = Decimal(100)


def dates(start: date, end: date) -> list[date]:
    return [start + timedelta(days=i) for i in range((end - start).days + 1)]


def period(start: date, end: date) -> Period:
    return Period(start=start, end=end, days=(end - start).days + 1)


def periods_for(as_of: date, policy: DomainPolicy) -> Periods:
    end = as_of - timedelta(days=1)
    start = end - timedelta(days=policy.comparison_days - 1)
    prior_end = start - timedelta(days=1)
    short_start = end - timedelta(days=policy.short_days - 1)
    return Periods(
        recent=period(start, end), previous=period(prior_end - timedelta(days=policy.comparison_days - 1), prior_end),
        recent_short=period(short_start, end),
        previous_short=period(short_start - timedelta(days=policy.short_days), short_start - timedelta(days=1)),
    )


def percent(numerator: Decimal | None, denominator: Decimal | None) -> Decimal | None:
    if numerator is None or denominator is None or denominator == 0:
        return None
    return (numerator / denominator * HUNDRED).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)


def compare(label: str, unit: str, previous: Decimal | None, recent: Decimal | None,
            refs: list[str], reason: str | None = None) -> Comparison:
    diff = recent - previous if previous is not None and recent is not None else None
    status = "complete" if diff is not None else "unavailable" if previous is recent is None else "partial"
    if status != "complete":
        reason = reason or "조회 범위·자료 누락 또는 필요한 필드 미확보"
    elif previous == 0:
        reason = "이전 값이 0이므로 변화율을 계산하지 않음"
    else:
        reason = None
    return Comparison(label=label, unit=unit, previous=previous, recent=recent,
                      difference=diff, change_percent=percent(diff, previous),
                      status=status, reason=reason, evidence_refs=refs)


def order_daily(data: Normalized, pid: str, start: date, end: date) -> list[DailyOrders]:
    by_day = {}
    for row in data.orders:
        if row.product_id == pid:
            by_day.setdefault(row.payment_day, []).append(row)
    result = []
    for day in dates(start, end):
        records = by_day.get(day, [])
        covered = day in data.order_coverage
        values = {}
        for key in ORDER_FIELDS:
            values[key] = (sum((r.values[key] for r in records), Decimal(0))
                           if covered and all(r.values[key] is not None for r in records) else None)
        status = "unavailable" if not covered else "partial" if any(v is None for v in values.values()) else "complete"
        result.append(DailyOrders(date=day, status=status,
                                  product_order_count=len(records) if covered else None, **values))
    return result


def daily_sum(rows: list, start: date, end: date, key: str) -> Decimal | None:
    selected = [row for row in rows if start <= row.date <= end]
    if len(selected) != (end - start).days + 1:
        return None
    values = [row.metrics.get(key) if isinstance(row, DailyAds) else getattr(row, key) for row in selected]
    return sum((Decimal(v) for v in values), Decimal(0)) if all(v is not None for v in values) else None


def order_analysis(data: Normalized, pid: str, windows: Periods) -> OrdersAnalysis:
    daily = order_daily(data, pid, windows.previous.start, windows.recent.end)
    ep = ["E_ORDERS_" + pid]
    labels = {
        "initial_quantity": ("최초 주문 수량", "개"),
        "remaining_quantity": ("현재 잔여 주문 수량", "개"),
        "initial_payment_amount": ("최초 상품주문 결제금액", "원"),
        "remaining_payment_amount": ("현재 잔여 상품주문 결제금액", "원"),
        "product_order_count": ("상품주문 기록 수", "건"),
    }
    comparisons = {}
    for key, (label, unit) in labels.items():
        comparisons[key] = compare(label, unit,
            daily_sum(daily, windows.previous.start, windows.previous.end, key),
            daily_sum(daily, windows.recent.start, windows.recent.end, key), ep)

    short = compare("최근 단기 최초 주문 수량", "개",
                    daily_sum(daily, windows.previous_short.start, windows.previous_short.end, "initial_quantity"),
                    daily_sum(daily, windows.recent_short.start, windows.recent_short.end, "initial_quantity"), ep)
    maxima = []
    for p, total in [(windows.previous, comparisons["initial_quantity"].previous),
                     (windows.recent, comparisons["initial_quantity"].recent)]:
        values = [r.values["initial_quantity"] for r in data.orders
                  if r.product_id == pid and p.start <= r.payment_day <= p.end]
        maxima.append(max(values, default=Decimal(0)) if total is not None else None)
    previous, recent = comparisons["initial_quantity"].previous, comparisons["initial_quantity"].recent
    large = LargeOrder(
        previous_max_quantity=maxima[0], recent_max_quantity=maxima[1],
        previous_max_share_percent=percent(maxima[0], previous),
        recent_max_share_percent=percent(maxima[1], recent),
        comparison_excluding_largest_each_period=compare(
            "각 기간 최대 주문 1건을 제외한 최초 수량", "개",
            previous - maxima[0] if previous is not None else None,
            recent - maxima[1] if recent is not None else None, ep),
    )
    weekly = []
    # Consecutive 7-day blocks anchored to the requested comparison start, not ISO weeks.
    for i in range(0, len(daily), 7):
        block = daily[i:i + 7]
        initial = daily_sum(block, block[0].date, block[-1].date, "initial_quantity")
        remain = daily_sum(block, block[0].date, block[-1].date, "remaining_quantity")
        status = "complete" if initial is not None and remain is not None else "partial" if initial is not None or remain is not None else "unavailable"
        weekly.append(WeeklyOrders(start=block[0].date, end=block[-1].date,
                                   initial_quantity=initial, remaining_quantity=remain, status=status))
    return OrdersAnalysis(**comparisons, recent_short_initial_quantity=short,
                          large_order=large, daily=daily, weekly=weekly)


# Extend this registry for another derived metric; ratios use period totals, not means of daily ratios.
AD_DERIVED: dict[str, tuple[str, str, Callable[[dict], Decimal | None]]] = {
    "ctr_percent": ("광고 클릭률", "%", lambda m: percent(m["clicks"], m["impressions"])),
    "cpc": ("광고 클릭당 비용", "원/클릭", lambda m: (
        (m["cost"] / m["clicks"]).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)
        if m["cost"] is not None and m["clicks"] not in (None, 0) else None)),
    "observed_purchase_cvr_percent": ("광고 관측 구매 전환율", "%", lambda m: percent(m["purchase_conversions"], m["clicks"])),
    "roas_percent": ("광고 비용 대비 광고로 집계된 매출액", "%", lambda m: percent(m["purchase_revenue"], m["cost"])),
}
AD_LABELS = {
    "impressions": ("광고 노출", "회"), "clicks": ("광고 클릭", "회"),
    "cost": ("광고비(VAT 포함)", "원"), "purchase_conversions": ("광고 구매 전환", "건"),
    "purchase_revenue": ("광고로 집계된 구매 전환금액", "원"),
}


def ad_daily(data: Normalized, pid: str, start: date, end: date) -> list[DailyAds]:
    linked = [r for r in data.links if r.product_id == pid and r.verification == "verified"]
    index = {(r.ad_id, r.day): r for r in data.ad_days}
    result = []
    for day in dates(start, end):
        ids = {link.ad_id for link in linked if link.valid_from <= day <= link.valid_to}
        values = {}
        for key in AD_FIELDS:
            found = [index.get((aid, day)) for aid in ids]
            covered = bool(ids) and all(day in data.ad_coverage.get(aid, set()) for aid in ids)
            values[key] = (sum((r.values[key] for r in found), Decimal(0))
                           if covered and all(r is not None and r.values[key] is not None for r in found) else None)
        populated = sum(v is not None for v in values.values())
        status = "complete" if populated == len(AD_FIELDS) else "partial" if populated else "unavailable"
        result.append(DailyAds(date=day, status=status, metrics=values))
    return result


def ad_analysis(data: Normalized, pid: str, windows: Periods) -> AdvertisingAnalysis:
    daily = ad_daily(data, pid, windows.previous.start, windows.recent.end)
    links = [link for link in data.links if link.product_id == pid]
    availability = [data.ad_available_at[link.ad_id] for link in links if link.ad_id in data.ad_available_at]
    available_at = min(availability) if availability else None
    if not any(link.verification == "verified" for link in links):
        return AdvertisingAnalysis(status="unavailable", items=links, metrics={}, daily=daily, available_at=available_at,
                                   reason="상품과 광고의 기간별 연결을 확인하지 못함")
    totals = []
    for p in [windows.previous, windows.recent]:
        values = {key: daily_sum(daily, p.start, p.end, key) for key in AD_FIELDS}
        values.update({key: fn(values) for key, (_, _, fn) in AD_DERIVED.items()})
        totals.append(values)
    labels = AD_LABELS | {key: (label, unit) for key, (label, unit, _) in AD_DERIVED.items()}
    metrics = {key: compare(label, unit, totals[0][key], totals[1][key], ["E_ADS_" + pid],
                           "광고 연결·자료·필드가 부족하거나 지표의 분모가 0")
               for key, (label, unit) in labels.items()}
    statuses = [m.status for m in metrics.values()]
    status = "complete" if all(s == "complete" for s in statuses) else "unavailable" if all(s == "unavailable" for s in statuses) else "partial"
    return AdvertisingAnalysis(status=status, items=links, metrics=metrics, daily=daily, available_at=available_at,
                               reason=None if status == "complete" else "일부 비교·지표를 계산할 수 없음")


def detect_signals(data: Normalized, pid: str, orders: OrdersAnalysis,
                   ads: AdvertisingAnalysis, policy: DomainPolicy) -> list[Signal]:
    result = []
    order_ref = ["E_ORDERS_" + pid]
    metric = orders.initial_quantity
    if metric.change_percent is not None and metric.previous >= policy.minimum_previous_quantity:
        if metric.change_percent <= policy.quantity_decline_percent:
            result.append(Signal(code="ORDER_QUANTITY_DOWN", kind="observed_change",
                                 metric_ref="/analysis/orders/initial_quantity", evidence_refs=order_ref))
    elif metric.previous is not None and metric.previous < policy.minimum_previous_quantity:
        result.append(Signal(code="LOW_BASELINE_QUANTITY", kind="data_limitation", evidence_refs=order_ref))
    if metric.status != "complete":
        result.append(Signal(code="ORDER_DATA_INCOMPLETE", kind="data_limitation", evidence_refs=order_ref))
    shares = [orders.large_order.previous_max_share_percent, orders.large_order.recent_max_share_percent]
    if any(v is not None and v >= policy.large_order_share_percent for v in shares):
        result.append(Signal(code="LARGE_ORDER_INFLUENCE", kind="observed_change",
                             metric_ref="/analysis/orders/large_order", evidence_refs=order_ref))
    clicks = ads.metrics.get("clicks")
    if clicks and clicks.change_percent is not None and clicks.change_percent <= policy.quantity_decline_percent:
        result.append(Signal(code="AD_CLICKS_DOWN", kind="observed_change",
                             metric_ref="/analysis/advertising/metrics/clicks", evidence_refs=["E_ADS_" + pid]))
    state = data.products[pid].sale_status
    if state is not None and state != "SALE":
        result.append(Signal(code="NOT_ON_SALE", kind="current_state", evidence_refs=["E_PRODUCT_" + pid]))
    if ads.status != "complete":
        result.append(Signal(code="AD_DATA_LIMITED", kind="data_limitation", evidence_refs=["E_ADS_" + pid]))
    return result
