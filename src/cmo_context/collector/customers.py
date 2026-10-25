"""Store-scoped customer linkage. Raw buyer numbers never leave the API boundary."""
import hashlib
import hmac
import json
import re

from .clients import CollectorError

VERSION = 'customer-purchases-1.0.0'
BATCH_SIZE = 250


def reference(key, store_id, purpose, value):
    payload = json.dumps([VERSION, store_id, purpose, str(value)], separators=(',', ':')).encode()
    return purpose + '_' + hmac.new(key.encode(), payload, hashlib.sha256).hexdigest()


def customer_link(order, key, store_id):
    if not key:
        return {'status': 'disabled', 'customer_ref': None}
    value = order.get('ordererNo')
    if value is None or value == '':
        return {'status': 'missing_number', 'customer_ref': None}
    if not isinstance(value, (str, int)) or isinstance(value, bool):
        return {'status': 'invalid_number', 'customer_ref': None}
    value = str(value).strip()
    if '*' in value:
        return {'status': 'masked_number', 'customer_ref': None}
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', value) or value.lower() in {'0', 'null', 'none', 'undefined'}:
        return {'status': 'invalid_number', 'customer_ref': None}
    # Never fall back to masked ID, name, phone or shipping address.
    return {'status': 'linked', 'customer_ref': reference(key, store_id, 'cust', value)}


def export_purchases(data, settings):
    key = settings.customer_hmac_key.get_secret_value()
    if not key:
        return None, []
    linkage = data.raw.manifest.get('customer_linkage')
    if linkage and linkage.get('key_version') != settings.customer_key_version:
        raise CollectorError('CUSTOMER_KEY_VERSION_MISMATCH', 'customers.export')
    links = {}
    for entry in data.raw.manifest['files']:
        if entry['kind'] not in {'commerce_orders', 'commerce_order_query'}:
            continue
        body = data.raw.payloads[entry['file']]
        contents = [r['content'] for r in body['data']['contents']] if entry['kind'] == 'commerce_orders' else body['data']
        for item in contents:
            pid = str(item['productOrder']['productOrderId'])
            observed = entry.get('collected_at', data.raw.manifest['collected_at'])
            link = item['order'].get('customerLink', {'status': 'not_collected', 'customer_ref': None})
            if pid not in links or observed > links[pid][0]:
                links[pid] = (observed, link)
            elif observed == links[pid][0] and link != links[pid][1]:
                raise CollectorError('CUSTOMER_LINK_CONFLICT', 'customers.export')
    start, end = (data.raw.manifest['requested_period'][k] for k in ('from', 'to'))
    rows = []
    for order in data.orders:
        if not start <= str(order.payment_day) <= end or order.payment_day not in data.order_coverage:
            continue
        link = links.get(order.order_id, ('', {'status': 'not_collected', 'customer_ref': None}))[1]
        customer_ref = link['customer_ref']
        if customer_ref is not None and not re.fullmatch(r'cust_[a-f0-9]{64}', customer_ref):
            raise CollectorError('CUSTOMER_LINK_INVALID', 'customers.export')
        order_ref = reference(key, settings.store_id, 'ord', order.payment_order_id) if order.payment_order_id else None
        rows.append({'line_ref': reference(key, settings.store_id, 'line', order.order_id),
                     'order_ref': order_ref, 'customer_ref': customer_ref,
                     'link_status': link['status'] if order_ref else 'missing_order_id',
                     'product_id': order.product_id, 'payment_date': str(order.payment_day),
                     **{k: None if v is None else str(v) for k, v in order.values.items()}})
        if not order_ref:
            rows[-1]['customer_ref'] = None
    # A checkout with contradictory customer references must not become two buyers.
    per_order = {}
    for row in rows:
        if row['order_ref'] and row['customer_ref']:
            per_order.setdefault(row['order_ref'], set()).add(row['customer_ref'])
    for row in rows:
        if len(per_order.get(row['order_ref'], set())) > 1:
            row.update(customer_ref=None, link_status='conflicting_order')
    rows.sort(key=lambda r: r['line_ref'])
    metadata = {'version': VERSION, 'key_version': settings.customer_key_version,
                'source_field': 'ordererNo', 'row_count': len(rows),
                'batch_count': (len(rows) + BATCH_SIZE - 1) // BATCH_SIZE,
                'coverage_days': sorted(str(d) for d in data.order_coverage if start <= str(d) <= end)}
    return metadata, [rows[i:i+BATCH_SIZE] for i in range(0, len(rows), BATCH_SIZE)]
