import base64
import hashlib
import hmac
import json
import shutil
from datetime import date
from pathlib import Path
from urllib.parse import parse_qs
import bcrypt
import httpx
import pytest
from fastapi.testclient import TestClient
from cmo_context.collector.settings import Settings
from cmo_context.collector.clients import NaverClients, CollectorError
from cmo_context.collector.capture import collect, safe_orders, cursor_rows
from cmo_context.collector.state import CollectorState
from cmo_context.collector.api import create_app
from cmo_context.collector.policy import PolicySource
from cmo_context.adapters import normalize
from cmo_context.provider import FileSnapshotProvider

ROOT = Path(__file__).resolve().parents[1]
SALT = '$2a$04$abcdefghijklmnopqrstuu'


def configured(tmp_path, **overrides):
    return Settings(api_token='a' * 48, commerce_client_id='test-client', commerce_client_secret=SALT,
                    searchad_license='test-license', searchad_secret='test-secret', searchad_customer_id='12345',
                    data_dir=tmp_path / 'data', policy_path=ROOT / 'config/domain.v1.json',
                    **overrides)


def transport(settings, handler):
    return NaverClients(settings, client=httpx.Client(transport=httpx.MockTransport(handler)),
                        clock=lambda: 1643956077.762, sleep=lambda _: None)


def test_commerce_signature_cached_and_refresh_only_authn(tmp_path):
    calls = []
    def handler(request):
        calls.append(request)
        if request.url.path.endswith('/token'):
            body = parse_qs(request.content.decode())
            assert 'client_secret' not in body
            expected = base64.b64encode(bcrypt.hashpw(b'test-client_1643956077762', SALT.encode())).decode()
            assert body['client_secret_sign'] == [expected]
            assert body['type'] == ['SELF']
            return httpx.Response(200, json={'access_token': 'token-' + str(len(calls)), 'expires_in': 10800})
        if len(calls) == 2:
            return httpx.Response(401, json={'code': 'GW.AUTHN'})
        return httpx.Response(200, json={'contents': []})
    clients = transport(configured(tmp_path), handler)
    clients.commerce('POST', '/v1/products/search', json={'page': 1, 'size': 1})
    clients.commerce('GET', '/v2/products/origin-products/1001')
    assert sum(r.url.path.endswith('/token') for r in calls) == 2
    assert len(calls) == 5


def test_searchad_signature_excludes_query(tmp_path):
    def handler(request):
        expected = base64.b64encode(hmac.new(b'test-secret', b'1643956077762.GET./stats', hashlib.sha256).digest()).decode()
        assert request.headers['X-Signature'] == expected
        assert request.headers['X-Customer'] == '12345'
        assert json.loads(request.url.params['timeRange'])['since'] == '2026-10-01'
        return httpx.Response(200, json={'data': []})
    transport(configured(tmp_path), handler).searchad('/stats', {'timeRange': json.dumps({'since': '2026-10-01', 'until': '2026-10-02'})})


@pytest.mark.parametrize('code,expected', [('GW.RATE_LIMIT', 3), ('GW.QUOTA_LIMIT', 1)])
def test_rate_retry_but_not_quota_retry(tmp_path, code, expected):
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(429, json={'code': code, 'message': 'secret-do-not-display'})
    with pytest.raises(CollectorError) as error:
        transport(configured(tmp_path), handler).searchad('/stats')
    assert len(calls) == expected
    assert 'secret' not in str(error.value)
    assert 'secret' not in json.dumps(error.value.public())


def test_read_only_allowlist_and_ipv4_guard(tmp_path):
    settings = configured(tmp_path, expected_ipv4='203.0.113.1')
    clients = transport(settings, lambda r: httpx.Response(200, json={'ip': '203.0.113.2'}))
    with pytest.raises(CollectorError, match='EGRESS_IP_MISMATCH'):
        clients.outbound_ipv4()
    for method, path in [('PUT', '/v2/products/origin-products/1001'), ('GET', 'https://example.org'), ('GET', '/v2/products/origin-products/../')]:
        with pytest.raises(CollectorError, match='READ_ONLY_ENDPOINT_REQUIRED'):
            clients.commerce(method, path)
    with pytest.raises(CollectorError):
        clients.searchad('https://example.org')


def test_seller_auth_has_account_id(tmp_path):
    settings = configured(tmp_path, commerce_type='SELLER', commerce_account_id='seller-account')
    def handler(r):
        assert parse_qs(r.content.decode())['account_id'] == ['seller-account']
        return httpx.Response(200, json={'access_token': 'token', 'expires_in': 10800})
    assert transport(settings, handler).commerce_token() == 'token'


class FixtureClients:
    def __init__(self, broken_orders=False, broken_stats=False):
        self.broken_orders, self.broken_stats = broken_orders, broken_stats
        self.calls = []
    def close(self):
        pass
    def commerce(self, method, path, **kwargs):
        self.calls.append((method, path, kwargs))
        if path == '/v1/products/search':
            assert kwargs['json'] == {'page': 1, 'size': 500}
            result = json.loads((ROOT / 'fixtures/demo/commerce-products-page1.json').read_text())
            return {**result, 'page': 1, 'totalPages': 1, 'last': True}
        if path.startswith('/v2/products'):
            return json.loads((ROOT / f'fixtures/demo/commerce-detail-{path.split("/")[-1]}.json').read_text())
        query = kwargs['params']
        assert query['rangeType'] == 'PAYED_DATETIME' and query['quantityClaimCompatibility'] == 'true'
        assert 'productOrderStatuses' not in query
        if self.broken_orders:
            raise CollectorError('UPSTREAM_HTTP_ERROR', 'commerce.orders', 403)
        # Two pages, including customer fields that must not persist.
        row = {'content': {'order': {'orderId': 'order-1', 'paymentDate': '2026-10-01T12:00:00+09:00',
                                   'ordererName': 'PRIVATE NAME', 'ordererTel': 'PRIVATE PHONE'},
                          'productOrder': {'productOrderId': 'po-1', 'productId': '2001', 'originalProductId': '1001',
                              'initialQuantity': 2, 'remainQuantity': 1, 'initialPaymentAmount': 70000,
                              'remainPaymentAmount': 35000, 'shippingAddress': {'baseAddress': 'PRIVATE ADDRESS'}}}}
        return {'data': {'contents': [row] if query['page'] == 1 and query['from'].startswith('2026-10-01') else [],
                         'pagination': {'page': query['page'], 'hasNext': query['page'] == 1}}}
    def searchad(self, path, params=None):
        self.calls.append(('GET', path, params))
        if path == '/ncc/campaigns':
            return [{'nccCampaignId': 'campaign-1'}]
        if path == '/ncc/adgroups':
            return [{'nccAdgroupId': 'group-1'}]
        if path == '/ncc/ads':
            return [{'nccAdId': 'ad-1', 'nccAdgroupId': 'group-1'}]
        if self.broken_stats:
            raise CollectorError('UPSTREAM_HTTP_ERROR', 'searchad.stats', 503)
        return {'dailyStatResponse': {'data': [{'dateStart': '2026-10-01', 'dateEnd': '2026-10-01',
                     'impCnt': 100, 'clkCnt': 5, 'salesAmt': 1000, 'purchaseCcnt': 1, 'purchaseConvAmt': 35000}]}}


def test_capture_uses_full_pages_privacy_and_no_missing_zero(tmp_path):
    settings = configured(tmp_path)
    result = collect(settings, FixtureClients(), date(2026, 10, 1), date(2026, 10, 2), tmp_path / 'capture')
    snapshot = FileSnapshotProvider(tmp_path / 'capture').load()
    data = normalize(snapshot, 10000)
    assert result['snapshot_id'] == snapshot.snapshot_id
    assert snapshot.manifest['source_mode'] == 'capture'
    assert data.order_coverage == {date(2026, 10, 1), date(2026, 10, 2)}
    assert data.ad_coverage['ad-1'] == {date(2026, 10, 1)}
    assert data.links == []
    assert len(data.orders) == 1
    assert 'PRIVATE' not in ''.join(p.read_text() for p in (tmp_path / 'capture').glob('*.json'))
    assert all(p.stat().st_mode & 0o777 == 0o600 for p in (tmp_path / 'capture').glob('*.json'))


def test_failed_refresh_keeps_previous_and_does_not_publish_partial(tmp_path):
    state = CollectorState(configured(tmp_path))
    good = state.start(date(2026, 10, 1), date(2026, 10, 2))
    assert state.run(good['job_id'], FixtureClients())['status'] == 'succeeded'
    old = state.load().snapshot_id
    bad = state.start(date(2026, 10, 1), date(2026, 10, 2))
    assert state.run(bad['job_id'], FixtureClients(broken_orders=True))['status'] == 'failed'
    assert state.load().snapshot_id == old
    assert not (state.settings.data_dir / 'captures' / bad['job_id']).exists()


def test_partial_ad_failure_is_reported(tmp_path):
    state = CollectorState(configured(tmp_path))
    job = state.start(date(2026, 10, 1), date(2026, 10, 2))
    result = state.run(job['job_id'], FixtureClients(broken_stats=True))
    assert result['status'] == 'succeeded' and result['warnings'][0]['http_status'] == 503
    assert normalize(state.load(), 10000).ad_days == []


def test_jobs_single_active_and_restart_recovery(tmp_path):
    state = CollectorState(configured(tmp_path))
    job = state.start(date(2026, 10, 1), date(2026, 10, 2))
    with pytest.raises(CollectorError, match='ALREADY_RUNNING'):
        state.start(date(2026, 10, 1), date(2026, 10, 2))
    state.recover()
    assert state.get(job['job_id'])['error']['code'] == 'SERVER_RESTARTED'
    assert state.start(date(2026, 10, 1), date(2026, 10, 2))['status'] == 'queued'


def test_api_auth_capture_context_and_archive_contract(tmp_path):
    app = create_app(configured(tmp_path), clients_factory=FixtureClients)
    with TestClient(app) as client:
        assert client.get('/health').json() == {'status': 'ok'}
        assert client.get('/status').status_code == 401
        client.headers['Authorization'] = 'Bearer ' + 'a' * 48
        status = client.get('/status').json()
        assert status['sources']['commerce']['configured'] is True
        assert 'test-secret' not in json.dumps(status)
        job = client.post('/collections', json={'start': '2026-10-01', 'end': '2026-10-02'})
        assert job.status_code == 202
        assert client.get('/collections/' + job.json()['job_id']).json()['status'] == 'succeeded'
        product = client.get('/products').json()['items'][0]
        response = client.post('/products/' + product['product_id'] + '/context', json={})
        assert response.status_code == 200, response.text
        body = response.json()
        assert body['source_mode'] == 'capture'
        assert body['analysis']['advertising']['status'] == 'unavailable'
        assert client.get('/contexts/' + body['context_id']).json() == body
        assert client.get('/products/' + product['product_id'] + '/observations', params={'from': '2026-10-01', 'to': '2026-10-02'}).status_code == 200
        assert client.post('/collections', json={'start': '2026-10-06', 'end': '2999-01-01'}).status_code == 422


def test_no_credentials_can_boot_and_reports_missing(tmp_path):
    settings = Settings(api_token='x' * 48, data_dir=tmp_path, policy_path=ROOT / 'config/domain.v1.json')
    with TestClient(create_app(settings)) as client:
        client.headers['Authorization'] = 'Bearer ' + 'x' * 48
        assert client.get('/status').json()['sources']['commerce']['configured'] is False
        assert client.post('/connections/check').json()['commerce']['status'] == 'not_configured'
        assert client.post('/collections', json={'start': '2026-10-01', 'end': '2026-10-02'}).status_code == 409
    with pytest.raises(RuntimeError, match='API_TOKEN'):
        create_app(Settings(data_dir=tmp_path))


def test_remote_policy_auth_cache_and_fail_closed(tmp_path):
    policy = json.loads((ROOT / 'config/domain.v1.json').read_text())
    calls = []
    def handler(r):
        calls.append(r)
        if r.url.path == '/auth/login':
            assert r.headers['Origin'] == 'https://cmo-agent-workbench.jip-search.workers.dev'
            assert json.loads(r.content)['password'] == 'secret-workbench'
            return httpx.Response(200, json={}, headers={'Set-Cookie': 'cmo=test; Path=/'})
        assert 'cmo=test' in r.headers['Cookie']
        return httpx.Response(200, json={'policy': policy})
    settings = configured(tmp_path, workbench_url='https://cmo-agent-workbench.jip-search.workers.dev', workbench_password='secret-workbench')
    source = PolicySource(settings, client=httpx.Client(transport=httpx.MockTransport(handler)))
    assert source()[0].version == policy['version']
    assert source()[1] == source()[1] and len(calls) == 2
    failing = PolicySource(settings, client=httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(401, json={}))))
    with pytest.raises(CollectorError, match='DOMAIN_POLICY_SYNC_FAILED'):
        failing()


def test_cursor_repeat_rejected(tmp_path):
    class Client:
        def searchad(self, path, params):
            return [{'id': str(i)} for i in range(1000)]
    with pytest.raises(CollectorError, match='INVALID_AD_PAGINATION'):
        cursor_rows(Client(), '/ncc/campaigns', 'id', 3)


def test_publisher_exports_only_aggregates_and_reuses_identical_contexts(tmp_path):
    from cmo_context.collector.publish import prepare_export
    settings = configured(tmp_path)
    state = CollectorState(settings)
    job = state.start(date(2026, 10, 1), date(2026, 10, 2))
    assert state.run(job['job_id'], FixtureClients())['status'] == 'succeeded'
    directory, meta = prepare_export(settings)
    before = {p.name: p.read_bytes() for p in directory.glob('*.json')}
    directory2, meta2 = prepare_export(settings)
    assert directory2 == directory and meta == meta2
    assert before == {p.name: p.read_bytes() for p in directory2.glob('*.json')}
    record = json.loads((directory / '1001.json').read_text())
    assert record['context']['source_mode'] == 'capture'
    assert len(record['observations']['order_daily']) == 2
    assert len(record['marketing_source']['daily']) == 2
    assert record['context']['analysis']['advertising']['status'] == 'unavailable'
    text = json.dumps(record)
    for value in ['PRIVATE NAME', 'PRIVATE PHONE', 'PRIVATE ADDRESS', 'test-secret', 'order-1', 'po-1']:
        assert value not in text


def test_publish_never_commits_after_a_product_upload_failure(tmp_path, monkeypatch):
    import cmo_context.collector.publish as module
    settings = configured(tmp_path, workbench_url='https://cmo-agent-workbench.jip-search.workers.dev', workbench_password='secret-workbench-password')
    folder = tmp_path / 'export'; folder.mkdir()
    (folder / '1001.json').write_text('{"aggregate":1}')
    meta = {'id':'sync_'+'a'*24,'product_ids':['1001']}
    monkeypatch.setattr(module, 'prepare_export', lambda _: (folder, meta))
    paths = []
    def handler(request):
        paths.append(request.url.path)
        if '/products/' in request.url.path:
            return httpx.Response(422, json={'detail':'private body must not leak'})
        return httpx.Response(200, json={})
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(CollectorError) as error:
            module.publish(settings,client)
    assert not any(p.endswith('/commit') for p in paths)
    assert 'private body' not in str(error.value)
    assert 'secret-workbench-password' not in str(error.value)


@pytest.mark.parametrize('history_days,expected_days', [(56,70),(180,180)])
def test_daily_refresh_recovers_interrupted_job_and_publishes_only_success(tmp_path, monkeypatch,history_days,expected_days):
    from types import SimpleNamespace
    from datetime import datetime, timedelta
    from cmo_context.adapters import KST
    from cmo_context.collector import cli
    import cmo_context.collector.publish as publishing
    settings = configured(tmp_path).model_copy(update={'history_days':history_days})
    monkeypatch.setattr(cli.Settings, 'from_env', lambda: settings)
    monkeypatch.setattr(cli, 'PolicySource', lambda _: lambda: (SimpleNamespace(comparison_days=35, short_days=7), 'digest'))
    calls = []
    class State:
        def recover(self): calls.append('recover')
        def start(self, start, end):
            assert end == datetime.now(KST).date() - timedelta(days=1)
            assert (end-start).days == expected_days-1
            calls.append('start')
            return {'job_id':'job_test'}
        def run(self, job):
            calls.append('run')
            return {'status':'succeeded'}
    monkeypatch.setattr(cli, 'CollectorState', lambda _: State())
    monkeypatch.setattr(publishing, 'publish', lambda _: calls.append('publish') or {'status':'published'})
    monkeypatch.setattr('sys.argv', ['collector', 'refresh', '--recover-interrupted'])
    cli.main()
    assert calls == ['recover', 'start', 'run', 'publish']
    monkeypatch.setattr(State, 'run', lambda self, job: {'status':'failed'})
    calls.clear()
    with pytest.raises(SystemExit): cli.main()
    assert 'publish' not in calls


def test_capture_auto_shopping_mapping_reaches_product_analysis(tmp_path):
    from cmo_context.metrics import ad_analysis, periods_for
    from cmo_context.domain import load_policy
    class ShoppingClients(FixtureClients):
        def searchad(self,path,params=None):
            if path=='/ncc/ads':
                return [{'nccAdId':'ad-1','nccAdgroupId':'group-1','type':'SHOPPING_PRODUCT_AD',
                         'referenceKey':'900','regTm':'2026-01-01T00:00:00Z','editTm':'2026-01-02T00:00:00Z',
                         'referenceData':{'id':'900','mallProductId':'2001','productName':'상품',
                                          'mallProductUrl':'https://smartstore.naver.com/test/products/2001'}}]
            if path=='/stats':
                from cmo_context.metrics import dates
                span=json.loads(params['timeRange'])
                return {'data':[{'id':'ad-1','dateStart':d.isoformat(),'dateEnd':d.isoformat(),
                                'impCnt':100,'clkCnt':5,'salesAmt':1000,'purchaseCcnt':1,'purchaseConvAmt':35000}
                               for d in dates(date.fromisoformat(span['since']),date.fromisoformat(span['until']))]}
            return super().searchad(path,params)
    collect(configured(tmp_path),ShoppingClients(),date(2026,9,1),date(2026,10,6),tmp_path/'capture')
    raw=FileSnapshotProvider(tmp_path/'capture').load();data=normalize(raw,10000)
    assert len(data.links)==1 and data.links[0].product_id=='1001'
    assert raw.manifest['ad_inventory'][0]['product_link']['verification']=='verified'
    policy,_=load_policy(ROOT/'config/domain.v1.json');windows=periods_for(date(2026,10,7),policy)
    ads=ad_analysis(data,'1001',windows)
    assert ads.metrics['clicks'].recent==140
    assert ads.metrics['cost'].recent==28000
    assert ads.status in ('complete','partial')


def test_history_window_is_separate_from_comparison_and_bounded():
    from pydantic import ValidationError
    assert Settings().history_days == 56
    assert Settings(history_days=180).history_days == 180
    with pytest.raises(ValidationError): Settings(history_days=181, max_days=180)
