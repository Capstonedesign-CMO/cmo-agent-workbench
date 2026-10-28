import json
import os
import shutil
from datetime import date, datetime, time, timedelta
from pathlib import Path
from cmo_context.adapters import KST, normalize
from cmo_context.provider import FileSnapshotProvider
from .clients import CollectorError
from .ad_mapping import shared_links, ad_inventory, merge_links
from .customers import customer_link
from cmo_context.source_details import (ORDER_DETAIL_KEYS, ORDER_LEVEL_KEYS, CAMPAIGN_KEYS,
                                       GROUP_KEYS, EXTENDED_STATS, project_fields, project_claims)


ORDER_KEYS = {'productOrderId', 'productId', 'originalProductId', 'productOrderStatus',
              'initialQuantity', 'remainQuantity', 'initialPaymentAmount', 'remainPaymentAmount'}


def safe_orders(body, customer_key='', store_id='imwood'):
    """Preserve structured diagnostic fields; exclude PII and free-text claim/customization."""
    rows = []
    try:
        for row in body['data']['contents']:
            content = row['content']
            order = content['order']
            po = content['productOrder']
            projected = {k: order[k] for k in ('orderId', 'paymentDate') if k in order}
            projected.update(project_fields(order, ORDER_LEVEL_KEYS))
            if customer_key:
                projected['customerLink'] = customer_link(order, customer_key, store_id)
            safe_content = {'order': projected,
                            'productOrder': {k: po[k] for k in ORDER_KEYS if k in po}}
            safe_content['productOrder'].update(project_fields(po, ORDER_DETAIL_KEYS))
            if isinstance(po.get('productOption'), str):
                from .extended import scrub
                private = [order.get('ordererName'), order.get('ordererTel'),
                           (po.get('shippingAddress') or {}).get('name'),
                           (po.get('shippingAddress') or {}).get('baseAddress')]
                safe_content['productOrder']['productOption'] = scrub(po['productOption'], private)
            safe_content.update(project_claims(content))
            rows.append({'content': safe_content})
        pagination = body['data']['pagination']
        return {'data': {'contents': rows, 'pagination': {k: pagination[k] for k in ('page', 'hasNext')}}}
    except (KeyError, TypeError):
        raise CollectorError('INVALID_ORDER_RESPONSE', 'commerce.orders') from None


def write_private(path: Path, body):
    with path.open('x', encoding='utf-8') as file:
        os.chmod(path, 0o600)
        json.dump(body, file, ensure_ascii=False, default=str)


def cursor_rows(clients, path, id_key, max_pages, params=None):
    result, seen, cursor = [], set(), None
    for _ in range(max_pages):
        query = {**(params or {}), 'recordSize': 1000, 'selector': 'NEXT'}
        if cursor is not None:
            query['baseSearchId'] = cursor
        rows = clients.searchad(path, query)
        if not isinstance(rows, list):
            raise CollectorError('INVALID_AD_LIST', path)
        for row in rows:
            key = row.get(id_key) if isinstance(row, dict) else None
            if not isinstance(key, str) or not key or key in seen:
                raise CollectorError('INVALID_AD_PAGINATION', path)
            seen.add(key)
        result.extend(rows)
        if len(rows) < 1000:
            return result
        cursor = rows[-1][id_key]
    raise CollectorError('PAGE_LIMIT_REACHED', path)


def collect(settings, clients, start: date, end: date, directory: Path):
    today = datetime.now(KST).date()
    if end >= today or start > end or (end - start).days + 1 > settings.max_days:
        raise CollectorError('INVALID_CLOSED_DATE_RANGE', 'capture')
    if settings.expected_ipv4:
        clients.outbound_ipv4()  # Abort before NAVER calls if the actual source IP changed.
    directory.mkdir(parents=True, mode=0o700, exist_ok=False)
    os.chmod(directory, 0o700)
    entries, warnings, ads, product_details = [], [], [], {}
    def add(kind, body, **metadata):
        name = f'{len(entries):06d}-{kind}.json'
        write_private(directory / name, body)
        entries.append({'kind': kind, 'file': name, 'collected_at': datetime.now(KST).isoformat(), **metadata})
        return entries[-1]
    try:
        # A complete current catalog is required to connect paid-order channel IDs.
        products, seen, total_pages = [], set(), None
        for page in range(1, settings.max_pages + 1):
            body = clients.commerce('POST', '/v1/products/search', json={'page': page, 'size': 500})
            if not isinstance(body, dict) or not isinstance(body.get('contents'), list):
                raise CollectorError('INVALID_CATALOG', 'commerce.products')
            pages = body.get('totalPages')
            if type(pages) is not int or pages < 0 or pages > settings.max_pages or body.get('page') != page:
                raise CollectorError('INVALID_CATALOG_PAGINATION', 'commerce.products')
            if total_pages is not None and total_pages != pages:
                raise CollectorError('CATALOG_CHANGED_DURING_COLLECTION', 'commerce.products')
            total_pages = pages
            for row in body['contents']:
                pid = str(row['originProductNo'])
                if not pid.isdigit() or pid in seen:
                    raise CollectorError('INVALID_CATALOG_PRODUCT_ID', 'commerce.products')
                seen.add(pid)
                products.append(row)
            add('commerce_products', body)
            if pages == 0 or page == pages:
                if body.get('last') is not True:
                    raise CollectorError('INVALID_CATALOG_PAGINATION', 'commerce.products')
                break
        else:
            raise CollectorError('PAGE_LIMIT_REACHED', 'commerce.products')
        for product in products:
            if not any(p.get('channelServiceType') == 'STOREFARM' for p in product.get('channelProducts', [])):
                continue
            pid = str(product['originProductNo'])
            detail = clients.commerce('GET', '/v2/products/origin-products/' + pid)
            if not isinstance(detail, dict) or not isinstance(detail.get('originProduct'), dict):
                raise CollectorError('INVALID_PRODUCT_DETAIL', 'commerce.detail')
            add('commerce_detail', detail, origin_product_id=pid)
            product_details[pid] = detail
        day = start
        while day <= end:
            query = {'from': datetime.combine(day, time.min, KST).isoformat(timespec='milliseconds'),
                     'to': datetime.combine(day, time(23, 59, 59, 999000), KST).isoformat(timespec='milliseconds'),
                     'rangeType': 'PAYED_DATETIME', 'pageSize': 300, 'quantityClaimCompatibility': 'true'}
            group = []
            for page in range(1, settings.max_pages + 1):
                body = safe_orders(clients.commerce('GET', '/v1/pay-order/seller/product-orders',
                                                   params={**query, 'page': page}), settings.customer_hmac_key.get_secret_value(), settings.store_id)
                pagination = body['data']['pagination']
                if type(pagination['page']) is not int or pagination['page'] != page or type(pagination['hasNext']) is not bool:
                    raise CollectorError('INVALID_ORDER_PAGINATION', 'commerce.orders')
                group.append(add('commerce_orders', body, query=query, all_pages_collected=False, complete_dates=[]))
                if pagination['hasNext'] is False:
                    completed_at = datetime.now(KST).isoformat()
                    for entry in group:
                        entry.update(all_pages_collected=True, complete_dates=[day.isoformat()], collected_at=completed_at)
                    break
            else:
                raise CollectorError('PAGE_LIMIT_REACHED', 'commerce.orders')
            day += timedelta(days=1)
        if settings.missing('searchad'):
            warnings.append({'code': 'SEARCHAD_CREDENTIALS_MISSING', 'stage': 'searchad.auth'})
        else:
            try:
                ads = []
                campaigns = cursor_rows(clients, '/ncc/campaigns', 'nccCampaignId', settings.max_pages)
                add('searchad_campaigns', [project_fields(row, CAMPAIGN_KEYS) for row in campaigns])
                for campaign in campaigns:
                    groups = cursor_rows(clients, '/ncc/adgroups', 'nccAdgroupId', settings.max_pages,
                                         {'nccCampaignId': campaign['nccCampaignId']})
                    add('searchad_adgroups', [project_fields(row, GROUP_KEYS) for row in groups])
                    for group in groups:
                        rows = clients.searchad('/ncc/ads', {'nccAdgroupId': group['nccAdgroupId']})
                        if not isinstance(rows, list) or any(not isinstance(r, dict) or not r.get('nccAdId') for r in rows):
                            raise CollectorError('INVALID_AD_LIST', 'searchad.ads')
                        ads.extend(rows)
                        if len(ads) > settings.max_ads:
                            raise CollectorError('AD_LIMIT_REACHED', 'searchad.ads')
                inventory = ad_inventory(ads, products, start, end)
                # Preserve only mapping metadata, never keys or arbitrary creative payloads.
                add('searchad_ads', [{k: row[k] for k in ('nccAdId', 'nccAdgroupId', 'type', 'status') if k in row} | {'mapping_metadata': inventory[i]} for i, row in enumerate(ads)])
                for ad in ads:
                    first = start
                    while first <= end:
                        last = min(first + timedelta(days=6), end)
                        try:
                            fields = ['impCnt', 'clkCnt', 'salesAmt', 'purchaseCcnt', 'purchaseConvAmt']
                            requested = fields + EXTENDED_STATS if settings.extended_ad_stats else fields
                            query = {'id': ad['nccAdId'], 'fields': json.dumps(requested),
                                     'timeRange': json.dumps({'since': first.isoformat(), 'until': last.isoformat()}), 'timeIncrement': '1'}
                            try:
                                stats = clients.searchad('/stats', query)
                            except CollectorError as exc:
                                if not settings.extended_ad_stats or exc.status != 400:
                                    raise
                                warnings.append({'code': 'EXTENDED_STATS_UNSUPPORTED', 'stage': 'searchad.stats', 'ad_id': ad['nccAdId']})
                                query['fields'] = json.dumps(fields)
                                requested = fields
                                stats = clients.searchad('/stats', query)
                            payload = stats.get('dailyStatResponse', stats)
                            rows = payload['data']
                            if not isinstance(rows, list):
                                raise CollectorError('INVALID_STATS_RESPONSE', 'searchad.stats')
                            for row in rows:
                                observed = date.fromisoformat(row['dateStart'])
                                if observed < first or observed > last or row['dateEnd'] != row['dateStart']:
                                    raise CollectorError('INVALID_STATS_DATE', 'searchad.stats')
                            add('searchad_stats', stats, ad_id=ad['nccAdId'], time_increment='1', all_rows_collected=True,
                                requested_fields=requested, complete_dates=sorted({row['dateStart'] for row in rows}))
                        except CollectorError as exc:
                            warnings.append({**exc.public(), 'ad_id': ad['nccAdId'], 'from': first.isoformat(), 'to': last.isoformat()})
                        first = last + timedelta(days=1)
            except CollectorError as exc:
                warnings.append(exc.public())
        from .extended import collect_extended
        source_attempts = collect_extended(settings, clients, start, end, products, ads,
                                           product_details, add, warnings)
        links, mapping_revision = shared_links(settings)
        known_ads = {row['nccAdId'] for row in ads}
        valid_links = [l for l in links if l['ad_id'] in known_ads and l['product_id'] in seen]
        if len(valid_links) != len(links):
            warnings.append({'code': 'MAPPING_TARGET_NOT_IN_CAPTURE', 'stage': 'mapping.sync', 'count': len(links) - len(valid_links)})
        inventory = ad_inventory(ads, products, start, end)
        links = merge_links(valid_links, inventory)
        manifest = {'capture_format_version': '1.0.0', 'source_mode': 'capture', 'store_id': settings.store_id,
                    'collected_at': datetime.now(KST).isoformat(), 'as_of': (end + timedelta(days=1)).isoformat(),
                    'files': entries, 'ad_product_links': links, 'ad_inventory': inventory, 'mapping_revision': mapping_revision, 'collection_warnings': warnings,
                    'requested_period': {'from': start.isoformat(), 'to': end.isoformat()},
                    'privacy_projection': 'structured order diagnostics, quantities/amounts, claim reason codes and shipment dates; optional store-scoped HMAC customer link; no customer names, raw customer numbers, contact/address, free-text claims or custom options',
                    'source_details_version': 'cmo.source-details.v1'}
        manifest['source_attempts'] = source_attempts
        if settings.customer_hmac_key.get_secret_value():
            manifest['customer_linkage'] = {'source_field': 'ordererNo', 'key_version': settings.customer_key_version}
        write_private(directory / 'manifest.json', manifest)
        snapshot = FileSnapshotProvider(directory).load()
        normalize(snapshot, 50000)  # Validate all relationships/coverage before promoting the capture.
        return {'snapshot_id': snapshot.snapshot_id, 'warnings': warnings, 'file_count': len(entries)}
    except BaseException:
        # A failed refresh never publishes a partially validated capture.
        shutil.rmtree(directory)
        raise
