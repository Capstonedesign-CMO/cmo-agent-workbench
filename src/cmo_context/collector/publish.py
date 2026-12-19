"""Publish validated per-product aggregates, never raw orders or NAVER credentials."""
import hashlib
import json
import os
from datetime import date
from pathlib import Path

import httpx

from cmo_context.adapters import normalize
from cmo_context.marketing_source import source_from_data
from cmo_context.service import ContextService
from cmo_context.storage import ContextArchive
from .clients import CollectorError
from .policy import PolicySource
from .state import CollectorState
from .customers import export_purchases


def prepare_export(settings):
    state = CollectorState(settings)
    raw = state.load()
    policy, digest = PolicySource(settings)()
    data = normalize(raw, policy.max_detail_chars)
    # Freeze one capture and one policy for the complete upload.
    service = ContextService(state, settings.policy_path, ContextArchive(settings.data_dir / 'contexts.sqlite3'))
    service.load = lambda: (data, policy, digest)
    manifest = raw.manifest
    start, end = (date.fromisoformat(manifest['requested_period'][k]) for k in ('from', 'to'))
    as_of = date.fromisoformat(manifest['as_of'])
    # Re-exporting the same raw snapshot with a new projection must not collide
    # with immutable exports produced before extended diagnostics were added.
    export_id = 'sync_' + hashlib.sha256((raw.snapshot_id + digest + ':source-details.v1:price-snapshot.v1').encode()).hexdigest()[:24]
    directory = settings.data_dir / 'exports' / export_id
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    metadata = dict(id=export_id, store_id=settings.store_id, snapshot_id=raw.snapshot_id,
                    collected_at=manifest['collected_at'], as_of=str(as_of), start=str(start), end=str(end),
                    product_ids=sorted(data.products))
    if 'ad_inventory' in manifest:
        metadata['ad_inventory'] = manifest['ad_inventory']
    if manifest.get('mapping_revision') is not None:
        metadata['mapping_revision'] = manifest['mapping_revision']
    customer_metadata, customer_batches = export_purchases(data, settings)
    if customer_metadata is not None:
        metadata['customer_linkage'] = customer_metadata
    def save(path, value):
        # No payload or validation exception is written to logs.
        serialized = json.dumps(value, ensure_ascii=False, separators=(',', ':'))
        if len(serialized.encode()) > 1_000_000:
            raise CollectorError('PRODUCT_EXPORT_TOO_LARGE', 'workbench.publish')
        if path.exists():
            if path.read_text() != serialized:
                raise CollectorError('EXPORT_CONTENT_CHANGED', 'workbench.publish')
        else:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'w') as output:
                output.write(serialized)
    for pid in metadata['product_ids']:
        source = source_from_data(data, pid, as_of)
        source['daily'] = [row for row in source['daily'] if str(start) <= row['date'] <= str(end)]
        source['product_detail_text'] = data.products[pid].detail_text
        record = dict(context=service.context(pid, include_series=True).model_dump(mode='json'),
                      marketing_source=source,
                      observations=service.observations(pid, start, end).model_dump(mode='json'))
        save(directory / (pid + '.json'), record)
    for index, rows in enumerate(customer_batches):
        save(directory / ('customers-' + str(index) + '.json'), {'rows': rows})
    save(directory / 'manifest.json', metadata)
    return directory, metadata


def publish(settings, client=None):
    if not settings.workbench_url or not settings.workbench_password.get_secret_value():
        raise CollectorError('WORKBENCH_CONNECTION_MISSING', 'workbench.publish')
    directory, metadata = prepare_export(settings)
    own = client is None
    client = client or httpx.Client(timeout=90, follow_redirects=False, trust_env=False)
    origin = settings.workbench_url
    def post(path, data):
        for attempt in range(3):
            try:
                response = client.post(origin + path, headers={'Origin': origin}, json=data)
            except httpx.TransportError:
                if attempt == 2:
                    raise CollectorError('PUBLISH_NETWORK_ERROR', 'workbench.publish') from None
                continue
            if response.status_code in (502, 503, 504) and attempt < 2:
                continue
            if not response.is_success:
                raise CollectorError('PUBLISH_HTTP_ERROR', 'workbench.publish' + path, response.status_code)
            try:
                return response.json()
            except ValueError:
                raise CollectorError('PUBLISH_RESPONSE_INVALID', 'workbench.publish') from None
    try:
        post('/auth/login', {'password': settings.workbench_password.get_secret_value()})
        post('/collector/snapshots', metadata)
        for index, pid in enumerate(metadata['product_ids'], 1):
            post('/collector/snapshots/' + metadata['id'] + '/products/' + pid,
                 json.loads((directory / (pid + '.json')).read_text()))
            print(json.dumps({'stage': 'publish', 'uploaded': index, 'total': len(metadata['product_ids'])}), flush=True)
        for index in range(metadata.get('customer_linkage', {}).get('batch_count', 0)):
            post('/collector/snapshots/' + metadata['id'] + '/customers/' + str(index),
                 json.loads((directory / ('customers-' + str(index) + '.json')).read_text()))
        return post('/collector/snapshots/' + metadata['id'] + '/commit', {})
    finally:
        if own:
            client.close()
