"""Read-only enrichment, including asynchronous search-term report jobs.

Endpoint/parameter definitions: NAVER official Commerce 2.90.1 documentation
and SearchAd Swagger (ncc-heroes-ncc, ncc-report, keywordstool, estimate).
No ad/product mutation endpoints are used. Missing permissions remain explicit.
"""
import csv
from datetime import datetime, time, timedelta
from io import StringIO
import json
import re
import httpx

from cmo_context.adapters import KST
from .clients import CollectorError


def scrub(text, forbidden=()):
    if not isinstance(text, str):
        return text
    for word in forbidden:
        if word:
            text = text.replace(str(word), '[REDACTED]')
    text = re.sub(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}', '[EMAIL]', text)
    text = re.sub(r'(?<!\d)(?:\+82[- ]?)?0\d{1,2}[- .]?\d{3,4}[- .]?\d{4}(?!\d)', '[PHONE]', text)
    return text


def safe_inquiry(row, customer=False):
    if not isinstance(row, dict):
        raise CollectorError('INVALID_INQUIRY_ROW', 'commerce.inquiries')
    forbidden = [row.get(k) for k in ('customerName', 'customerId', 'orderId', 'maskedWriterId')]
    fields = ({'inquiryNo', 'productNo', 'productOrderIdList', 'category', 'title', 'inquiryContent',
               'inquiryRegistrationDateTime', 'answered'} if customer else
              {'questionId', 'productId', 'question', 'answer', 'createDate', 'answered'})
    return {k: scrub(v, forbidden) if isinstance(v, str) and k not in {'productOrderIdList'} else v
            for k, v in row.items() if k in fields and not isinstance(v, (dict, list))}


def parse_report(text):
    rows = list(csv.reader(StringIO(text), delimiter='\t'))
    if not rows:
        return {'rows': [], 'columns': [], 'parse_status': 'empty'}
    known = {'date', 'statDt', 'dateStart', 'nccAdId', 'adId', 'nccKeywordId',
             'nccAdgroupId', 'searchKeyword', 'keyword', 'impCnt', 'clkCnt', 'salesAmt'}
    # Headerless formats are retained exactly; never guess positional meanings.
    if len(set(rows[0]) & known) >= 2:
        header = rows[0]
        if len(set(header)) != len(header) or any(len(r) != len(header) for r in rows[1:]):
            raise CollectorError('REPORT_COLUMN_MISMATCH', 'searchad.report')
        return {'columns': header, 'rows': [dict(zip(header, map(scrub, r))) for r in rows[1:]],
                'parse_status': 'header_mapped'}
    return {'columns': None, 'rows': [[scrub(v) for v in r] for r in rows],
            'parse_status': 'positional_schema_required'}


def collect_extended(settings, clients, start, end, products, ads, details, add, warnings):
    """Return an auditable attempt record for every requested capability."""
    attempts = []
    if not settings.collect_extended_sources:
        return [{'capability': 'all_extended_sources', 'status': 'disabled', 'reason': 'configuration'}]

    def attempt(capability, fn):
        try:
            result = fn()
            attempts.append({'capability': capability, 'status': 'collected', **(result or {})})
        except CollectorError as exc:
            attempts.append({'capability': capability, 'status': 'failed', **exc.public()})
            warnings.append({**exc.public(), 'capability': capability})
        except (ValueError, KeyError, TypeError, AttributeError, httpx.HTTPError):
            # Never log raw inquiry/customer text or arbitrary response bodies.
            attempts.append({'capability': capability, 'status': 'failed', 'code': 'INVALID_ENRICHMENT_RESPONSE'})
            warnings.append({'code': 'INVALID_ENRICHMENT_RESPONSE', 'stage': capability})

    def paged_commerce(path, params, *, customer=False, settlement=False):
        accumulated = []
        for page in range(1, settings.max_pages + 1):
            paging = {'pageNumber': page, 'pageSize': 1000} if settlement else {'page': page, 'size': 100}
            body = clients.commerce('GET', path, params={**params, **paging})
            key = 'elements' if settlement else 'content' if customer else 'contents'
            rows = body[key]
            if not isinstance(rows, list):
                raise CollectorError('INVALID_ENRICHMENT_PAGE', path)
            accumulated.extend(rows)
            if len(accumulated) > settings.max_extended_rows:
                raise CollectorError('EXTENDED_ROW_LIMIT', path)
            pagination = body.get('pagination') or {}
            last = body.get('last')
            total_pages = body.get('totalPages', pagination.get('totalPages'))
            if (last is True or total_pages is not None and page >= total_pages
                    or settlement and pagination.get('hasNext') is False
                    or total_pages is None and last is not False and
                       len(rows) < paging.get('pageSize', paging.get('size'))):
                return accumulated
        raise CollectorError('PAGE_LIMIT_REACHED', path)

    # Inquiries have distinct endpoint contracts and product ID namespaces.
    def inquiries(customer):
        path = '/v1/pay-user/inquiries' if customer else '/v1/contents/qnas'
        all_rows = []
        # One-day windows avoid silently exceeding inquiry retention/window limits.
        for i in range((end-start).days+1):
            day = start + timedelta(days=i)
            params = ({'startSearchDate': str(day), 'endSearchDate': str(day)} if customer else
                      {'fromDate': datetime.combine(day, time.min, KST).isoformat(),
                       'toDate': datetime.combine(day, time.max, KST).isoformat(timespec='milliseconds')})
            all_rows.extend(safe_inquiry(r, customer) for r in paged_commerce(path, params, customer=customer))
        add('commerce_inquiries', {'rows': all_rows, 'inquiry_type': 'customer' if customer else 'product'},
            source_capability='customer_inquiries', period_start=str(start), period_end=str(end),
            product_id_namespace='origin_or_order_link' if customer else 'channel', all_pages_collected=True)
    attempt('product_inquiries', lambda: inquiries(False))
    attempt('customer_inquiries', lambda: inquiries(True))

    def settlements():
        keys = {'productId', 'productOrderId', 'productOrderType', 'settleType', 'payDate',
                'settleBasisDate', 'settleExpectDate', 'settleCompleteDate', 'paySettleAmount',
                'totalPayCommissionAmount', 'benefitSettleAmount', 'settleExpectAmount'}
        for i in range((end-start).days+1):
            day = start+timedelta(days=i)
            rows = paged_commerce('/v1/pay-settle/settle/case',
                                  {'searchDate': str(day), 'periodType': 'SETTLE_CASEBYCASE_SETTLE_COMPLETE_DATE'},
                                  settlement=True)
            add('commerce_settlements', {'rows': [{k: v for k, v in row.items() if k in keys} for row in rows]},
                source_capability='settlement_review_points', date=str(day), all_pages_collected=True,
                period_start=str(day), period_end=str(day))
    attempt('settlement_review_points', settlements)

    for product in products:
        pid = str(product['originProductNo'])
        origin = details.get(pid, {}).get('originProduct', {})
        tags = (origin.get('detailAttribute') or {}).get('seoInfo', {}).get('sellerTags', [])
        seeds = list(dict.fromkeys(t['text'] for t in tags if isinstance(t, dict) and t.get('text')))
        if not seeds and origin.get('name'):
            seeds = [origin['name']]
        for seed in seeds:
            attempt('recommended_tags', lambda seed=seed, pid=pid: add(
                'commerce_recommended_tags', {'rows': clients.commerce('GET', '/v2/tags/recommend-tags', params={'keyword': seed}), 'keyword': seed},
                product_id=pid, source_capability='recommended_tags'))
        if seeds:
            attempt('restricted_tags', lambda: add('commerce_restricted_tags',
                {'rows': clients.commerce('GET', '/v2/tags/restricted-tags', params={'tags': seeds})},
                product_id=pid, source_capability='restricted_tags'))
        if settings.missing('searchad'):
            continue
        for offset in range(0, len(seeds), 5):
            batch = seeds[offset:offset+5]
            attempt('keyword_market_demand', lambda batch=batch, pid=pid: add('searchad_keyword_tool',
                clients.searchad('/keywordstool', {'hintKeywords': ','.join(batch), 'showDetail': '1'}),
                product_id=pid, hint_keywords=batch, source_capability='keyword_market_demand'))
            for device in ('PC', 'MOBILE'):
                attempt('bid_estimates', lambda batch=batch, device=device, pid=pid: add('searchad_bid_estimates',
                    clients.searchad_request('POST', '/estimate/average-position-bid/keyword', json={
                        'device': device, 'items': [{'key': k, 'position': pos} for k in batch for pos in range(1, 6)]}),
                    product_id=pid, device=device, positions=[1, 2, 3, 4, 5], source_capability='bid_estimates'))

    if settings.missing('searchad'):
        return attempts
    group_ids = sorted({a['nccAdgroupId'] for a in ads if a.get('nccAdgroupId')})
    for gid in group_ids:
        def keywords(gid=gid):
            rows, cursor = [], None
            for _ in range(settings.max_pages):
                params = {'nccAdgroupId': gid, 'recordSize': 1000, 'selector': 'NEXT'}
                if cursor:
                    params['baseSearchId'] = cursor
                page = clients.searchad('/ncc/keywords', params)
                if not isinstance(page, list):
                    raise CollectorError('INVALID_KEYWORD_LIST', 'searchad.keywords')
                rows.extend(page)
                if len(rows) > settings.max_extended_rows:
                    raise CollectorError('EXTENDED_ROW_LIMIT', 'searchad.keywords')
                if len(page) < 1000:
                    break
                next_cursor = page[-1]['nccKeywordId']
                if next_cursor == cursor:
                    raise CollectorError('INVALID_KEYWORD_CURSOR', 'searchad.keywords')
                cursor = next_cursor
            else:
                raise CollectorError('PAGE_LIMIT_REACHED', 'searchad.keywords')
            add('searchad_keywords', {'rows': rows}, adgroup_id=gid, source_capability='keyword_performance')
            for row in rows:
                kid = row['nccKeywordId']
                first = start
                while first <= end:
                    last = min(first+timedelta(days=6), end)
                    value = clients.searchad('/stats', {'id': kid, 'fields': json.dumps(
                        ['impCnt', 'clkCnt', 'salesAmt', 'purchaseCcnt', 'purchaseConvAmt', 'avgRnk', 'ccnt', 'convAmt']),
                        'timeRange': json.dumps({'since': str(first), 'until': str(last)}), 'timeIncrement': '1'})
                    add('searchad_keywords', {'keyword_id': kid, 'stats': value}, adgroup_id=gid,
                        source_capability='keyword_performance', period_start=str(first), period_end=str(last))
                    first = last+timedelta(days=1)
        attempt('keyword_performance', keywords)
        attempt('negative_keywords', lambda gid=gid: add('searchad_negative_keywords',
            {'rows': clients.searchad('/ncc/adgroups/' + gid + '/restricted-keywords', {'type': 'KEYWORD_PLUS_RESTRICT'})},
            adgroup_id=gid, source_capability='negative_keywords'))
        attempt('ad_current_settings', lambda gid=gid: add('searchad_targets',
            {'rows': clients.searchad('/ncc/targets', {'ownerId': gid})},
            owner_id=gid, source_capability='ad_current_settings'))

    # Device/day/hour/region reports are independent partitions, never summed together.
    since = max(start, end-timedelta(days=6))
    for ad in ads:
        attempt('ad_current_settings', lambda ad=ad: add('searchad_targets',
            {'rows': clients.searchad('/ncc/targets', {'ownerId': ad['nccAdId']})},
            owner_id=ad['nccAdId'], source_capability='ad_current_settings'))
        for dimension in ('pcMblTp', 'dayw', 'hh24', 'regnNo'):
            attempt('ad_segment_performance', lambda ad=ad, dimension=dimension: add('searchad_segment_stats',
                {'stats': clients.searchad('/stats', {'id': ad['nccAdId'], 'fields': json.dumps(
                    ['impCnt', 'clkCnt', 'salesAmt', 'purchaseCcnt', 'purchaseConvAmt']),
                    'timeRange': json.dumps({'since': str(since), 'until': str(end)}),
                    'timeIncrement': 'allDays', 'breakdown': dimension}), 'dimension': dimension},
                ad_id=ad['nccAdId'], source_capability='ad_segment_performance',
                period_start=str(since), period_end=str(end), requested_period_start=str(start)))

    def report_list():
        existing = clients.searchad('/stat-reports')
        if not isinstance(existing, list):
            raise CollectorError('INVALID_REPORT_JOB_LIST', 'searchad.reports')
        return existing
    known_jobs = []
    attempt('search_terms', lambda: known_jobs.extend(report_list()))
    def report_day(job):
        stamp = str(job.get('statDt', ''))
        if re.fullmatch(r'\d{8}', stamp):
            return stamp
        try:
            return datetime.fromisoformat(stamp.replace('Z', '+00:00')).astimezone(KST).strftime('%Y%m%d')
        except ValueError:
            return None
    def one_report(day, report_type):
        matching = [j for j in known_jobs if j.get('reportTp') == report_type and
                    j.get('status') not in {'ERROR', 'NONE'} and report_day(j) == day.strftime('%Y%m%d')]
        job = matching[-1] if matching else clients.searchad_request('POST', '/stat-reports',
            json={'reportTp': report_type, 'statDt': day.strftime('%Y%m%d')})
        for _ in range(settings.report_poll_attempts):
            if job.get('status') in {'BUILT', 'ERROR', 'NONE'}:
                break
            clients.sleep(settings.report_poll_interval)
            job = clients.searchad('/stat-reports/' + str(job['reportJobId']))
        # Do not persist signed URLs/tokens in captures or logs.
        add('searchad_report_jobs', {k: v for k, v in job.items() if k != 'downloadUrl'},
            source_capability='search_terms', report_type=report_type, date=str(day))
        if job.get('status') == 'BUILT' and job.get('downloadUrl'):
            parsed = parse_report(clients.download_report(job['downloadUrl']))
            add('searchad_search_terms', parsed, source_capability='search_terms',
                report_type=report_type, period_start=str(day), period_end=str(day))
        else:
            attempts.append({'capability': 'search_terms', 'status': 'pending' if job.get('status') not in {'ERROR', 'NONE'} else 'failed',
                             'report_job_id': job.get('reportJobId'), 'report_type': report_type, 'date': str(day)})
    for i in range((end-start).days+1):
        day = start+timedelta(days=i)
        for report_type in ('EXPKEYWORD', 'SHOPPINGKEYWORD_DETAIL', 'SHOPPINGKEYWORD_CONVERSION_DETAIL'):
            attempt('search_terms', lambda day=day, report_type=report_type: one_report(day, report_type))
    return attempts
