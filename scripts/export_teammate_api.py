#!/usr/bin/env python3
"""Read NAVER APIs into an isolated handoff, without normalization or publishing.

Run on the existing collector VM. Requires its installed Python package and .env.
Orders intentionally use the existing customer-data projection; they are NOT a
byte-for-byte/full-field archive of the upstream response. No auth responses,
request headers, or .env files are exported.
"""
import argparse
from contextlib import contextmanager
from datetime import date, datetime, time, timedelta
import fcntl
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import sys
import uuid
from zoneinfo import ZoneInfo

KST = ZoneInfo('Asia/Seoul')


def load_environment(path):
    # Match the existing VM runner without shell expansion of bcrypt secrets.
    for line in path.read_text().splitlines():
        match = re.match(r'^\s*(?:export\s+)?(CMO_[A-Za-z0-9_]+)\s*=\s*(.*)$', line)
        if not match:
            continue
        lexer = shlex.shlex(match[2], posix=True)
        lexer.whitespace_split, lexer.commenters = True, '#'
        values = list(lexer)
        if len(values) > 1:
            raise ValueError('Invalid environment format')
        os.environ[match[1]] = values[0] if values else ''


def validate_period(start, end, maximum):
    if start > end or end >= datetime.now(KST).date():
        raise ValueError('Use a closed date range ending yesterday or earlier')
    if (end - start).days + 1 > maximum:
        raise ValueError('Date range exceeds configured collection limit')


@contextmanager
def collector_lock(root):
    # Cooperates with the production CLI timer, without touching its job DB.
    with (root / 'deploy/collector/.run.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def fetch(settings, clients, start, end, directory):
    from cmo_context.collector.capture import safe_orders
    files = []
    reported = set()

    def save(kind, payload, **metadata):
        filename = f'{len(files):06d}-{kind}.json'
        path = directory / filename
        with path.open('x', encoding='utf-8') as stream:
            os.chmod(path, 0o600)
            json.dump(payload, stream, ensure_ascii=False, indent=2, default=str)
        files.append({'kind': kind, 'file': filename,
                      'collected_at': datetime.now(KST).isoformat(), **metadata})
        if kind not in reported:
            print(json.dumps({'stage': kind, 'status': 'receiving'}, ensure_ascii=False), flush=True)
            reported.add(kind)

    products, seen, product_details = [], set(), {}
    expected_pages = None
    for page in range(1, settings.max_pages + 1):
        body = clients.commerce('POST', '/v1/products/search', json={'page': page, 'size': 500})
        pages = body.get('totalPages')
        if (type(pages) is not int or pages < 0 or pages > settings.max_pages
                or body.get('page') != page or not isinstance(body.get('contents'), list)
                or expected_pages is not None and pages != expected_pages):
            raise ValueError('Invalid catalog pagination')
        expected_pages = pages
        save('commerce_products', body, page=page)
        for row in body['contents']:
            pid = str(row['originProductNo'])
            if not pid.isdigit() or pid in seen:
                raise ValueError('Invalid or duplicate product')
            seen.add(pid)
            products.append(row)
        if pages == 0 or page == pages:
            if body.get('last') is not True:
                raise ValueError('Incomplete catalog')
            break
    else:
        raise ValueError('Catalog page limit')

    for row in products:
        if any(c.get('channelServiceType') == 'STOREFARM' for c in row.get('channelProducts', [])):
            pid = str(row['originProductNo'])
            body = clients.commerce('GET', '/v2/products/origin-products/' + pid)
            if not isinstance(body.get('originProduct'), dict):
                raise ValueError('Invalid product detail')
            save('commerce_detail', body, origin_product_id=pid)
            product_details[pid] = body

    day = start
    while day <= end:
        query = {'from': datetime.combine(day, time.min, KST).isoformat(timespec='milliseconds'),
                 'to': datetime.combine(day, time(23, 59, 59, 999000), KST).isoformat(timespec='milliseconds'),
                 'rangeType': 'PAYED_DATETIME', 'pageSize': 300,
                 'quantityClaimCompatibility': 'true'}
        for page in range(1, settings.max_pages + 1):
            upstream = clients.commerce('GET', '/v1/pay-order/seller/product-orders',
                                        params={**query, 'page': page})
            body = safe_orders(upstream, settings.customer_hmac_key.get_secret_value(), settings.store_id)
            pagination = body['data']['pagination']
            if (pagination['page'] != page or type(pagination['page']) is not int
                    or type(pagination['hasNext']) is not bool):
                raise ValueError('Invalid order pagination')
            save('commerce_orders', body, date=day.isoformat(), page=page,
                 privacy_projection=True)
            if not pagination['hasNext']:
                break
        else:
            raise ValueError('Order page limit')
        day += timedelta(days=1)

    def listing(path, id_key, kind, params=None):
        rows, ids, cursor = [], set(), None
        for page in range(1, settings.max_pages + 1):
            query = {**(params or {}), 'recordSize': 1000, 'selector': 'NEXT'}
            if cursor is not None:
                query['baseSearchId'] = cursor
            body = clients.searchad(path, query)
            if not isinstance(body, list):
                raise ValueError('Invalid advertising list')
            for row in body:
                identifier = row.get(id_key) if isinstance(row, dict) else None
                if not isinstance(identifier, str) or not identifier or identifier in ids:
                    raise ValueError('Invalid advertising pagination')
                ids.add(identifier)
            save(kind, body, page=page, **(params or {}))
            rows.extend(body)
            if len(body) < 1000:
                return rows
            cursor = body[-1][id_key]
        raise ValueError('Advertising page limit')

    campaigns = listing('/ncc/campaigns', 'nccCampaignId', 'searchad_campaigns')
    ads = []
    ad_ids = set()
    for campaign in campaigns:
        groups = listing('/ncc/adgroups', 'nccAdgroupId', 'searchad_adgroups',
                         {'nccCampaignId': campaign['nccCampaignId']})
        for group in groups:
            # Match the existing collector's /ncc/ads request, which returns a list.
            rows = clients.searchad('/ncc/ads', {'nccAdgroupId': group['nccAdgroupId']})
            if not isinstance(rows, list):
                raise ValueError('Invalid creative response')
            save('searchad_ads', rows, adgroup_id=group['nccAdgroupId'])
            for row in rows:
                aid = row.get('nccAdId') if isinstance(row, dict) else None
                if not isinstance(aid, str) or not aid or aid in ad_ids:
                    raise ValueError('Invalid or duplicate creative')
                ad_ids.add(aid)
                ads.append(row)
                if len(ads) > settings.max_ads:
                    raise ValueError('Advertising limit exceeded')

    fields = ['impCnt', 'clkCnt', 'salesAmt', 'purchaseCcnt', 'purchaseConvAmt']
    enrichment_warnings = []
    if settings.extended_ad_stats:
        fields += ['avgRnk', 'ccnt', 'convAmt']
    for ad in ads:
        first = start
        while first <= end:
            last = min(end, first + timedelta(days=6))
            query = {'id': ad['nccAdId'], 'fields': json.dumps(fields),
                'timeRange': json.dumps({'since': first.isoformat(), 'until': last.isoformat()}),
                'timeIncrement': '1'}
            from cmo_context.collector.clients import CollectorError
            requested_fields = fields
            try:
                body = clients.searchad('/stats', query)
            except CollectorError as exc:
                if not settings.extended_ad_stats or exc.status != 400:
                    raise
                enrichment_warnings.append({'code': 'EXTENDED_STATS_UNSUPPORTED', 'stage': 'searchad.stats', 'ad_id': ad['nccAdId']})
                requested_fields = fields[:5]
                query['fields'] = json.dumps(requested_fields)
                body = clients.searchad('/stats', query)
            rows = body.get('dailyStatResponse', body)['data']
            if not isinstance(rows, list):
                raise ValueError('Invalid daily stats')
            for row in rows:
                if not first <= date.fromisoformat(row['dateStart']) <= last or row['dateEnd'] != row['dateStart']:
                    raise ValueError('Unexpected stats date')
            save('searchad_stats', body, ad_id=ad['nccAdId'],
                 start=first.isoformat(), end=last.isoformat(), requested_fields=requested_fields)
            first = last + timedelta(days=1)

    from cmo_context.collector.extended import collect_extended
    source_attempts = collect_extended(settings, clients, start, end, products, ads,
                                       product_details, save, enrichment_warnings)
    manifest = {'format': 'cmo-team-api-handoff-v2', 'store_id': settings.store_id,
                'start': start.isoformat(), 'end': end.isoformat(), 'timezone': 'Asia/Seoul',
                'completed_at': datetime.now(KST).isoformat(), 'files': files,
                'product_count': len(products), 'ad_count': len(ads),
                'order_projection': 'orderId/paymentDate/customerLink(optional HMAC); '
                    'productOrderId/productId/originalProductId/productOrderStatus/'
                    'initialQuantity/remainQuantity/initialPaymentAmount/remainPaymentAmount; '
                    'structured inflow/claim/discount/option/shipping/gift/member fields; '
                    'pagination page/hasNext. Customer names/contact/address/free claim text excluded.',
                'source_attempts': source_attempts, 'enrichment_warnings': enrichment_warnings,
                'limits': ['JSON parsed and serialized; not original HTTP bytes',
                           'Extended stats and enrichment follow collector settings; permissions/failures/pending jobs recorded',
                           'No review-text or organic-search-query endpoint is available in this collection path',
                           'Current product/creative metadata; historical daily performance',
                           'No normalization, product-ad mapping, active snapshot switch or publishing']}
    with (directory / 'manifest.json').open('x', encoding='utf-8') as stream:
        os.chmod(directory / 'manifest.json', 0o600)
        json.dump(manifest, stream, ensure_ascii=False, indent=2)
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, default=Path('/root/cmo-context-api'))
    parser.add_argument('--start', type=date.fromisoformat)
    parser.add_argument('--end', type=date.fromisoformat)
    parser.add_argument('--days', type=int, default=7)
    parser.add_argument('--output-root', type=Path, default=Path('/root/cmo-team-api/data'))
    args = parser.parse_args()
    os.umask(0o077)
    project = args.project.resolve()
    sys.path.insert(0, str(project / 'src'))
    from cmo_context.collector.clients import NaverClients
    from cmo_context.collector.settings import Settings
    load_environment(project / 'deploy/collector/.env')
    settings = Settings.from_env()
    if settings.missing('commerce') or settings.missing('searchad') or not settings.expected_ipv4:
        raise ValueError('Both API credentials and expected IPv4 must be configured on the VM')
    if args.days < 1:
        raise ValueError('days must be positive')
    end = args.end or (datetime.now(KST).date() - timedelta(days=1))
    start = args.start or (end - timedelta(days=args.days - 1))
    validate_period(start, end, settings.max_days)
    output_root = args.output_root.resolve()
    # Handoff exports must never be placed in the production data/project tree.
    production_data = settings.data_dir
    if not production_data.is_absolute():
        production_data = project / production_data
    for protected in (project, production_data.resolve()):
        if output_root == protected or protected in output_root.parents:
            raise ValueError('Choose a separate handoff output directory')
    output_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    directory = output_root / ('run-' + datetime.now(KST).strftime('%Y%m%d-%H%M%S-') + uuid.uuid4().hex[:8])
    clients = NaverClients(settings)
    try:
        with collector_lock(project):
            clients.outbound_ipv4()
            directory.mkdir(mode=0o700)
            try:
                manifest = fetch(settings, clients, start, end, directory)
                archive = Path(shutil.make_archive(str(directory), 'gztar', root_dir=directory.parent,
                                                   base_dir=directory.name))
                os.chmod(archive, 0o600)
            except BaseException:
                shutil.rmtree(directory, ignore_errors=True)
                directory.with_suffix('.tar.gz').unlink(missing_ok=True)
                raise
    finally:
        clients.close()
    print(json.dumps({'status': 'succeeded', 'start': start.isoformat(), 'end': end.isoformat(),
                      'file_count': len(manifest['files']), 'directory': str(directory),
                      'archive': str(archive)}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Never print upstream payloads, headers, environment or exception text.
        client_module = sys.modules.get('cmo_context.collector.clients')
        error_class = getattr(client_module, 'CollectorError', ())
        detail = exc.public() if isinstance(exc, error_class) else {'error_type': type(exc).__name__}
        if isinstance(exc, BlockingIOError):
            detail = {'code': 'COLLECTION_ALREADY_RUNNING', 'message': '기존 수집 완료 후 다시 실행해 주세요.'}
        print(json.dumps({'status': 'failed', **detail}, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(1)
