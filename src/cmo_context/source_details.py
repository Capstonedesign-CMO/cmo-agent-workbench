"""Versioned source inventory and product-scoped diagnostic facts.

Keep structured codes, never claim free text or customer identifiers. Absence in
an old capture is missing data, not a zero count or proof of no claims/discount.
This module does not call NAVER or select a marketing action.
"""
from collections import Counter
from decimal import Decimal, InvalidOperation
import re


ORDER_DETAIL_KEYS = {
    'inflowPath', 'inflowPathAdd', 'claimType', 'claimStatus',
    'optionCode', 'optionManageCode', 'itemNo', 'optionPrice',
    'shippingDueDate', 'shippingStartDate', 'sendDate', 'deliveredDate', 'delayedDispatchReason',
    'deliveryAttributeType', 'giftReceivingStatus',
    'productImediateDiscountAmount', 'initialProductImmediateDiscountAmount',
    'remainProductImmediateDiscountAmount', 'productProductDiscountAmount',
    'initialProductProductDiscountAmount', 'remainProductProductDiscountAmount',
    'productMultiplePurchaseDiscountAmount', 'sellerBurdenDiscountAmount',
    'initialSellerBurdenDiscountAmount', 'remainSellerBurdenDiscountAmount',
    'initialSellerBurdenImmediateDiscountAmount', 'remainSellerBurdenImmediateDiscountAmount',
    'initialSellerBurdenProductDiscountAmount', 'remainSellerBurdenProductDiscountAmount',
    'initialSellerBurdenMultiplePurchaseDiscountAmount', 'remainSellerBurdenMultiplePurchaseDiscountAmount',
    'initialSellerBurdenStoreDiscountAmount', 'remainSellerBurdenStoreDiscountAmount',
}
ORDER_LEVEL_KEYS = {'orderDiscountAmount', 'isMembershipSubscribed', 'payLocationType'}
CLAIM_KEYS = {
    'cancel': {'cancelReason', 'cancelStatus', 'cancelApprovalDate', 'cancelCompletedDate'},
    'return': {'returnReason', 'returnStatus', 'returnRequestDate', 'returnCompletedDate'},
    'exchange': {'exchangeReason', 'exchangeStatus', 'exchangeRequestDate', 'exchangeCompletedDate'},
}
DELIVERY_KEYS = {'sendDate', 'deliveredDate', 'pickupDate', 'deliveryMethod'}
CAMPAIGN_KEYS = {'nccCampaignId', 'campaignTp', 'status', 'statusReason', 'userLock', 'dailyBudget', 'useDailyBudget'}
GROUP_KEYS = {'nccAdgroupId', 'nccCampaignId', 'adgroupType', 'status', 'userLock',
              'bidAmt', 'dailyBudget', 'useDailyBudget', 'pcChannelId', 'mobileChannelId',
              'useGroupBidAmt', 'targeting', 'targets', 'pcBidWeight', 'mobileBidWeight',
              'statusReason', 'useKeywordPlus', 'keywordPlusWeight'}
EXTENDED_STATS = ['avgRnk', 'ccnt', 'convAmt']
EXTRA_CAPTURE_KINDS = {
    'searchad_campaigns', 'searchad_adgroups', 'searchad_keywords',
    'searchad_search_terms', 'searchad_negative_keywords', 'searchad_keyword_tool',
    'searchad_bid_estimates', 'searchad_segment_stats', 'commerce_inquiries',
    'commerce_recommended_tags', 'commerce_restricted_tags', 'commerce_settlements',
    'searchad_report_jobs', 'searchad_targets',
}
CAPABILITIES = {
    'order_inflow': ('commerce_orders', 'preserved_when_returned'),
    'claim_reason_codes': ('commerce_orders', 'preserved_when_returned'),
    'order_discounts': ('commerce_orders', 'preserved_when_returned'),
    'ordered_options': ('commerce_orders', 'preserved_when_returned'),
    'shipping': ('commerce_orders', 'preserved_when_returned'),
    'gift_and_membership': ('commerce_orders', 'preserved_when_returned'),
    'product_benefits': ('commerce_detail', 'preserved_when_returned'),
    'ad_current_settings': ('searchad_campaigns/searchad_adgroups', 'collector_connected'),
    'ad_extended_metrics': ('searchad_stats', 'requested_with_fallback'),
    'keyword_performance': ('searchad_keywords', 'collector_connected'),
    'search_terms': ('searchad_search_terms', 'collector_connected_async'),
    'negative_keywords': ('searchad_negative_keywords', 'collector_connected'),
    'keyword_market_demand': ('searchad_keyword_tool', 'collector_connected'),
    'bid_estimates': ('searchad_bid_estimates', 'collector_connected'),
    'ad_segment_performance': ('searchad_segment_stats', 'collector_connected'),
    'customer_inquiries': ('commerce_inquiries', 'collector_connected'),
    'recommended_tags': ('commerce_recommended_tags', 'collector_connected'),
    'restricted_tags': ('commerce_restricted_tags', 'collector_connected'),
    'settlement_review_points': ('commerce_settlements', 'collector_connected'),
}


def project_fields(value, allowed):
    if not isinstance(value, dict):
        return {}
    return {k: v for k, v in value.items()
            if k in allowed and (v is None or isinstance(v, (str, int, float, bool, Decimal))
                                 or k in {'targets', 'targeting'} and isinstance(v, (dict, list)))}


def project_claims(content):
    result = {}
    # Current claim envelopes and legacy siblings are intentionally supported.
    for container in ('currentClaim', None):
        source = content.get(container, {}) if container else content
        if not isinstance(source, dict):
            continue
        safe = project_fields(source, {'claimType', 'claimStatus'})
        for kind, fields in CLAIM_KEYS.items():
            part = project_fields(source.get(kind), fields)
            if part:
                safe[kind] = part
        if safe:
            if container:
                result[container] = safe
            else:
                result.update(safe)
    delivery = project_fields(content.get('delivery'), DELIVERY_KEYS)
    if delivery:
        result['delivery'] = delivery
    return result


def _code(value):
    # Only predefined enum/code-like fields may be exposed as count dimensions.
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, (str, int)) and re.fullmatch(r'[\w .:/-]{1,100}', str(value)):
        return str(value)
    return None


def _summary(rows, fields, *, coverage_complete):
    present = [r for r in rows if any(k in r and r[k] is not None for k in fields)]
    counts = {}
    totals = {}
    for field in fields:
        vals = [r[field] for r in rows if field in r and r[field] is not None]
        if not vals:
            continue
        if 'Amount' in field or field in {'optionPrice', 'orderDiscountAmount'}:
            parsed = []
            for val in vals:
                try:
                    n = Decimal(str(val))
                    if not isinstance(val, bool) and n.is_finite() and n >= 0:
                        parsed.append(n)
                except (ValueError, InvalidOperation):
                    pass
            if parsed:
                totals[field] = {'observed_sum': str(sum(parsed)), 'reported_rows': len(parsed),
                                 'missing_or_invalid_rows': len(rows) - len(parsed)}
        elif field.endswith('Date'):
            counts[field] = {'reported_rows': len(vals)}
        else:
            codes = Counter(v for val in vals if (v := _code(val)) is not None)
            counts[field] = {'values': dict(sorted(codes.items())), 'reported_rows': len(vals),
                             'unclassified_rows': len(vals) - sum(codes.values())}
    return {'status': 'partial' if present else 'unavailable',
            'reason': 'structured_fields_observed_not_all_absences_are_zero' if present else 'fields_not_reported_or_not_preserved',
            'row_count': len(rows), 'rows_with_any_field': len(present),
            'cohort_coverage_complete': coverage_complete, 'counts': counts, 'amounts': totals}


def build_source_details(data, pid, start, end):
    """Aggregate latest deduplicated rows; no line/customer identifiers in output."""
    selected = [r for r in data.orders if r.product_id == pid and start <= r.payment_day <= end]
    rows = [r.details for r in selected]
    expected = (end - start).days + 1
    covered = sum(start <= day <= end for day in data.order_coverage)
    groups = {
        'order_inflow': ['inflowPath', 'inflowPathAdd'],
        'claim_reason_codes': ['claimType', 'claimStatus', 'cancelReason', 'returnReason', 'exchangeReason'],
        'order_discounts': sorted(k for k in ORDER_DETAIL_KEYS | ORDER_LEVEL_KEYS if 'DiscountAmount' in k or 'Discount' in k and k.endswith('Amount')),
        'ordered_options': ['optionCode', 'optionManageCode', 'itemNo', 'optionPrice'],
        'shipping': ['shippingDueDate', 'shippingStartDate', 'sendDate', 'deliveredDate', 'delayedDispatchReason', 'deliveryAttributeType'],
        'gift_and_membership': ['giftReceivingStatus', 'isMembershipSubscribed', 'payLocationType'],
    }
    diagnostics = {key: _summary(rows, fields, coverage_complete=covered == expected)
                   for key, fields in groups.items()}
    if expected % 2 == 0:
        from datetime import timedelta
        boundary = start + timedelta(days=expected // 2)
        for key, fields in groups.items():
            periods = {}
            for name, first, last in [('previous', start, boundary-timedelta(days=1)), ('recent', boundary, end)]:
                records = [r.details for r in selected if first <= r.payment_day <= last]
                complete = sum(first <= d <= last for d in data.order_coverage) == (last-first).days+1
                summary = _summary(records, fields, coverage_complete=complete)
                summary.update(start=str(first), end=str(last), days=(last-first).days+1)
                # Never export duplicated order-level discount as product spend.
                summary['amounts'].pop('orderDiscountAmount', None)
                periods[name] = summary
            diagnostics[key]['by_period'] = periods
    # Order-level discount is repeated across lines. Deduplicate by original order,
    # and keep the amount unallocated: no cross-product attribution is invented.
    diagnostics['order_discounts']['amounts'].pop('orderDiscountAmount', None)
    diagnostics['order_discounts']['order_level_discount'] = {
        'status': 'unavailable', 'reason': 'requires_original_order_deduplication_and_product_allocation', 'value': None}
    diagnostics['ordered_options']['raw_free_text_included'] = False
    options = (data.products[pid].options or {}).get('optionCombinations', [])
    known_options = {str(row[key]) for row in options for key in ('optionName1', 'optionName2', 'optionName3')
                     if row.get(key)}
    matched = Counter(label for row in rows for label in known_options
                      if label in str(row.get('productOption', '')))
    diagnostics['ordered_options']['registered_option_mentions'] = dict(sorted(matched.items()))
    diagnostics['ordered_options']['interpretation'] = '원문 옵션은 로컬에 보존. 모델에는 현재 등록 옵션과 일치한 값만 집계. 옵션별 판매 수량 배분은 별도 확인.'
    option_totals, unmapped = {}, 0
    for order in selected:
        raw_option = str(order.details.get('productOption', ''))
        matches = [x for x in options if all(str(x[k]) in raw_option for k in ('optionName1', 'optionName2', 'optionName3')
                                           if x.get(k)) and any(x.get(k) for k in ('optionName1', 'optionName2', 'optionName3'))]
        if len(matches) != 1:
            unmapped += 1
            continue
        label = ' / '.join(str(matches[0][k]) for k in ('optionName1', 'optionName2', 'optionName3') if matches[0].get(k))
        aggregate = option_totals.setdefault(label, {'observed_order_lines': 0, 'initial_quantity': Decimal(0),
                                                    'remaining_quantity': Decimal(0), 'initial_payment_amount': Decimal(0),
                                                    'remaining_payment_amount': Decimal(0)})
        aggregate['observed_order_lines'] += 1
        for k in ('initial_quantity', 'remaining_quantity', 'initial_payment_amount', 'remaining_payment_amount'):
            aggregate[k] = None if aggregate[k] is None or order.values[k] is None else aggregate[k] + order.values[k]
    diagnostics['ordered_options']['matched_option_totals'] = {
        label: {k: str(v) if isinstance(v, Decimal) else v for k, v in values.items()}
        for label, values in option_totals.items()}
    diagnostics['ordered_options']['unmapped_order_lines'] = unmapped
    from .adapters import instant
    timings = []
    for row in rows:
        if row.get('shippingDueDate') and row.get('sendDate'):
            try:
                timings.append(Decimal(str((instant(row['sendDate']) - instant(row['shippingDueDate'])).total_seconds())) / Decimal(3600))
            except (ValueError, TypeError):
                pass
    diagnostics['shipping']['timing'] = {
        'due_and_send_observed_lines': len(timings),
        'observed_sent_after_due_lines': sum(x > 0 for x in timings) if timings else None,
        'maximum_late_hours': str(max(Decimal(0), max(timings))) if timings else None,
        'missing_or_invalid_timing_lines': len(rows) - len(timings),
        'scope': '실제 발송일과 예정일이 모두 확인된 행만 비교. 미발송·필드 미확인은 지연 0으로 바꾸지 않음.'}
    diagnostics['shipping']['interpretation'] = '개별 주문 일정의 관측. 일반 발송 보장이나 과거 품절 증거로 전환하지 않음.'
    diagnostics['claim_reason_codes']['interpretation'] = '결제일 코호트의 관측 사유 코드. 클레임 발생일 추이·반품률·원인 확정과 다름.'
    product = data.products[pid]
    benefits = product.customer_benefits
    diagnostics['product_benefits'] = {
        'status': 'available' if benefits is not None else 'unavailable',
        'value': benefits, 'reason': None if benefits is not None else 'not_reported_or_not_preserved',
        'observed_at': product.collected_at.isoformat(),
        'scope': '현재 등록 혜택 설정. 과거 주문 적용 할인·실제 리뷰 작성·포인트 지급 내역과 별개.'}
    verified = [x for x in data.links if x.product_id == pid and x.verification == 'verified']
    ad_ids = {x.ad_id for x in verified}
    group_ids = {data.ads[a].get('nccAdgroupId') for a in ad_ids if a in data.ads}
    groups_data, campaigns, optional = [], [], {}
    for entry in data.raw.manifest['files']:
        kind = entry['kind']
        body = data.raw.payloads[entry['file']]
        if kind == 'searchad_adgroups' and isinstance(body, list):
            groups_data.extend(project_fields(x, GROUP_KEYS) for x in body if x.get('nccAdgroupId') in group_ids)
        elif kind == 'searchad_campaigns' and isinstance(body, list):
            campaigns.extend(project_fields(x, CAMPAIGN_KEYS) for x in body)
        elif kind in EXTRA_CAPTURE_KINDS:
            optional.setdefault(kind, []).append(entry['file'])
    campaign_ids = {x.get('nccCampaignId') for x in groups_data}
    campaigns = [x for x in campaigns if x.get('nccCampaignId') in campaign_ids]
    diagnostics['ad_current_settings'] = {
        'status': 'available' if groups_data or campaigns else 'unavailable',
        'adgroups': groups_data, 'campaigns': campaigns,
        'reason': None if groups_data or campaigns else 'no_verified_product_mapping_or_settings_capture',
        'scope': '현재 설정 스냅샷. 과거 일예산·입찰·타기팅 변경 이력과 별개.'}
    for key, (kind, implementation) in CAPABILITIES.items():
        if key not in diagnostics:
            files = optional.get(kind, [])
            diagnostics[key] = {'status': 'unavailable', 'value': None,
                                'reason': 'product_attribution_and_definition_required' if files else 'not_collected',
                                'captured_file_count': len(files), 'implementation': implementation}
    diagnostics['ad_extended_metrics'] = {
        'status': 'unavailable', 'value': None,
        'reason': 'extra_stats_preserved_but_no_rank_average_or_conversion_definition_inferred',
        'reported_fields': sorted({key for day in data.ad_days if day.ad_id in ad_ids and start <= day.day <= end
                                   for key in day.extra_values if day.extra_values[key] is not None}),
        'scope': 'avgRnk는 자연 검색 순위가 아님. 단순 평균·일별 합산 금지. ccnt와 구매 전환을 혼용하지 않음.'}
    from .source_enrichment import attach_collected_enrichment
    attach_collected_enrichment(diagnostics, data, pid, start, end, ad_ids, group_ids)
    return {'schema_version': 'cmo.source-details.v1', 'product_id': pid,
            'snapshot_id': data.raw.snapshot_id,
            'period': {'start': str(start), 'end': str(end), 'days': expected},
            'diagnostics': diagnostics,
            'data_availability': {k: {'status': v['status'], 'reason': v.get('reason'),
                                     'source': CAPABILITIES[k][0], 'implementation': CAPABILITIES[k][1]}
                                  for k, v in diagnostics.items()},
            'evidence_refs': ['E_SOURCE_DETAILS_' + pid],
            'limitations': ['보존 필드가 없는 과거 파일을 0으로 복원하지 않음.',
                           '미수집·권한 실패·보고서 생성 중·분석 미완료는 각 상태로 구분하며 실행 변경의 근거로 사용 불가.',
                           '정산의 리뷰 포인트는 리뷰 수·고객 리뷰 원문으로 환산하지 않음.',
                           'source_details는 관측 자료이며 문제 분류·액션 선택·실행 승인이 아님.']}
