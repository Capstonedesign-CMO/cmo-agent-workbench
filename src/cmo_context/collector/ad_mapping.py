"""Join Shopping Ads by merchant product identity; URL-only matches remain candidates."""
import json
import re
from datetime import datetime, time, timedelta
from cmo_context.adapters import KST
from urllib.parse import urlsplit, urlunsplit

import httpx

from cmo_context.models import AdLink
from .clients import CollectorError


def shared_links(settings, client=None):
    local = json.loads(settings.links_path.read_text()) if settings.links_path else []
    if not settings.workbench_url:
        return [AdLink.model_validate(row).model_dump(mode='json') for row in local], None
    own = client is None
    client = client or httpx.Client(timeout=20, follow_redirects=False, trust_env=False)
    try:
        origin = settings.workbench_url
        r = client.post(origin + '/auth/login', headers={'Origin': origin},
                        json={'password': settings.workbench_password.get_secret_value()})
        r.raise_for_status()
        r = client.get(origin + '/store/mappings')
        r.raise_for_status()
        body = r.json()
        revision = body['revision']
        if type(revision) is not int or revision < 0 or not isinstance(body['ad_product_links'], list):
            raise ValueError('invalid mapping settings')
        links = body['ad_product_links'] if revision else local
        return [AdLink.model_validate(row).model_dump(mode='json') for row in links], revision
    except (httpx.HTTPError, KeyError, TypeError, ValueError):
        raise CollectorError('AD_MAPPING_SYNC_FAILED', 'mapping.sync') from None
    finally:
        if own:
            client.close()


def _object(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return {}
    return value if isinstance(value, dict) else {}


def _url(value):
    if not isinstance(value, str):
        return None, None
    try:
        u = urlsplit(value)
        if u.scheme not in ('http', 'https') or not u.hostname or u.username or u.password:
            return None, None
        safe = urlunsplit((u.scheme, u.netloc, u.path, '', ''))
        if len(safe) > 2000:
            return None, None
        match = re.fullmatch(r'/[^/]+/products/(\d+)/?', u.path)
        channel = match[1] if u.hostname in ('smartstore.naver.com', 'm.smartstore.naver.com') and match else None
        return safe, channel
    except ValueError:
        return None, None


def _first_complete_day(row):
    # Text ad destinations can change. Auto historical joins are limited to a
    # Shopping product identity, and never cover the day of its last ad edit.
    try:
        stamps = [datetime.fromisoformat(row[k].replace('Z', '+00:00')).astimezone(KST)
                  for k in ('regTm', 'editTm')]
        if any(not isinstance(row[k], str) or datetime.fromisoformat(row[k].replace('Z', '+00:00')).tzinfo is None
               for k in ('regTm', 'editTm')):
            return None
        last = max(stamps)
        return last.date() + (timedelta(days=1) if last.time().replace(tzinfo=None) != time.min else timedelta())
    except (KeyError, TypeError, ValueError, AttributeError):
        return None


def ad_inventory(ads, products, start=None, end=None):
    channels = {}
    for p in products:
        for c in p.get('channelProducts', []):
            if c.get('channelServiceType') == 'STOREFARM' and c.get('channelProductNo') is not None:
                channels.setdefault(str(c['channelProductNo']), set()).add(str(p['originProductNo']))
    result = []
    for row in ads:
        creative, reference = _object(row.get('ad')), _object(row.get('referenceData'))
        urls, candidates, target_ids = [], set(), set()
        raw_urls = [creative.get(d, {}).get('final') for d in ('pc', 'mobile') if isinstance(creative.get(d), dict)]
        reference_urls = [reference.get(k) for k in ('mallProductUrl', 'mallProdMblUrl', 'mblProdUrl')]
        for raw in raw_urls + reference_urls:
            safe, channel = _url(raw)
            if safe and safe not in urls and len(urls) < 2:
                urls.append(safe)
            if channel:
                target_ids.add(channel)
                candidates.update(channels.get(channel, set()))
        merchant = str(reference.get('mallProductId') or '')
        candidates.update(channels.get(merchant, set()))
        item = dict(ad_id=str(row['nccAdId']), adgroup_id=str(row.get('nccAdgroupId', ''))[:500],
                    type=str(row.get('type', ''))[:500], status=str(row.get('status', ''))[:500],
                    name=str(reference.get('productName') or reference.get('productTitle') or creative.get('productName') or creative.get('headline') or '')[:500],
                    landing_urls=urls, candidate_product_ids=sorted(candidates))
        # Require both the merchant ID and a NAVER product URL. A referenceKey is
        # a NAVER Shopping ID, not an originProductNo or channelProductNo.
        reference_id, reference_key = str(reference.get('id') or ''), str(row.get('referenceKey') or '')
        reference_channels = {_url(u)[1] for u in reference_urls if u}
        consistent = (merchant.isdigit() and len(channels.get(merchant, set())) == 1
                      and reference_channels == {merchant} and target_ids == {merchant}
                      and reference_id.isdigit() and reference_key == reference_id)
        if row.get('type') == 'SHOPPING_PRODUCT_AD' and consistent:
            pid = next(iter(channels[merchant]))
            until = end or datetime.now(KST).date()
            first = _first_complete_day(row)
            verified = start is not None and end is not None and first is not None and first <= until
            since = max(start, first) if verified else until
            evidence = ('쇼핑광고 referenceData.mallProductId와 상품 URL의 채널상품번호가 일치; '
                        f'channelProductNo={merchant} → originProductNo={pid}; referenceKey={reference_key}. ')
            evidence += ('등록·최종 수정 시각 다음 완전한 날짜부터 집계; 현재 소재의 상품 식별정보 기준.'
                         if verified else '현재 상품 연결만 확인; 등록·수정 시각 또는 과거 적용 기간 확인 필요.')
            item['product_link'] = dict(ad_id=item['ad_id'], product_id=pid,
                                        valid_from=since.isoformat(), valid_to=until.isoformat(),
                                        verification='verified' if verified else 'current_only', evidence=evidence)
        result.append(item)
    return result


def merge_links(manual, inventory):
    """Explicit team decisions override automatic joins for that ad, including holds."""
    manual_ads = {l['ad_id'] for l in manual}
    automatic = [a['product_link'] for a in inventory if a.get('product_link') and a['ad_id'] not in manual_ads]
    return manual + automatic
