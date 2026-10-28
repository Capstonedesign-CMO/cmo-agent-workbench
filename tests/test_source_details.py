import copy
import json
from datetime import date
from decimal import Decimal

import pytest

from cmo_context.collector.capture import safe_orders, collect
from cmo_context.collector.extended import parse_report
from cmo_context.adapters import normalize
from cmo_context.provider import FileSnapshotProvider
from cmo_context.source_details import CAPABILITIES, build_source_details
from cmo_context.decision_input import aligned_forecast, DecisionInput
from conftest import edit
from test_collector import configured, FixtureClients
from test_collector import transport
from cmo_context.collector.clients import CollectorError
import httpx


def test_structured_fields_and_current_claim_preserved_without_private_text():
    raw = {'data': {'contents': [{'content': {
        'order': {'orderId': 'o1', 'paymentDate': '2026-10-01T12:00:00+09:00',
                  'ordererName': 'PRIVATE NAME', 'isMembershipSubscribed': False, 'orderDiscountAmount': 1000},
        'productOrder': {'productOrderId': 'p1', 'productId': '2001', 'initialQuantity': 1,
            'inflowPath': '네이버 쇼핑', 'itemNo': 'opt1', 'shippingDueDate': '2026-10-04T00:00:00+09:00',
            'initialProductImmediateDiscountAmount': 300, 'giftReceivingStatus': 'WAITING',
            'productOption': '월넛 PRIVATE NAME 010-1234-5678', 'shippingAddress': {'name': 'PRIVATE NAME'}},
        'currentClaim': {'claimType': 'CANCEL', 'cancel': {'cancelReason': 'DELAYED_DELIVERY',
            'cancelDetailedReason': 'PRIVATE CLAIM 010-1234-5678', 'claimId': 'private-claim-id'}},
        'delivery': {'sendDate': '2026-10-02T12:00:00+09:00', 'trackingNumber': 'PRIVATE TRACKING'}
    }}], 'pagination': {'page': 1, 'hasNext': False}}}
    result = safe_orders(raw)
    content = result['data']['contents'][0]['content']
    assert content['productOrder']['inflowPath'] == '네이버 쇼핑'
    assert content['order']['isMembershipSubscribed'] is False
    assert content['currentClaim']['cancel'] == {'cancelReason': 'DELAYED_DELIVERY'}
    assert 'PRIVATE' not in json.dumps(result) and '010-1234-5678' not in json.dumps(result)
    assert 'trackingNumber' not in content['delivery']


def test_benefits_and_diagnostics_reach_context_and_pre_jev(workspace, client):
    path, _, _ = workspace
    edit(path/'commerce-detail-1001.json', lambda x: x['originProduct'].update(
        customerBenefit={'reviewPointPolicy': {'textReviewPoint': 1000}},
        deliveryInfo={'deliveryType': 'DELIVERY'}))
    def mutate(x):
        row = x['data']['contents'][0]['content']
        row['productOrder'].update(inflowPath='네이버 쇼핑', initialProductImmediateDiscountAmount=300)
        row['currentClaim'] = {'cancel': {'cancelReason': 'COLOR_AND_SIZE', 'cancelDetailedReason': 'PRIVATE'}}
    edit(path/'commerce-orders-page1.json', mutate)
    response = client.get('/products/1001/decision-context')
    assert response.status_code == 200, response.text
    packet = DecisionInput.model_validate(response.json())
    assert packet.schema_version == 'cmo.decision-context.v2'
    assert set(packet.source_availability) == set(CAPABILITIES)
    c = packet.fact_pack
    d = c.analysis.source_details['diagnostics']
    assert c.product.customer_benefits['reviewPointPolicy']['textReviewPoint'] == 1000
    assert d['order_inflow']['counts']['inflowPath']['values']['네이버 쇼핑'] == 1
    assert d['claim_reason_codes']['counts']['cancelReason']['values']['COLOR_AND_SIZE'] == 1
    assert d['order_discounts']['amounts']['initialProductImmediateDiscountAmount']['observed_sum'] == '300'
    assert d['order_discounts']['order_level_discount']['value'] is None
    assert packet.forecast.status == 'unavailable'
    assert 'PRIVATE' not in response.text
    assert client.get('/input/decision-context-schema').json()['properties']['schema_version']['const'] == 'cmo.decision-context.v2'


def test_old_capture_missing_is_not_claim_or_discount_zero(client):
    body = client.get('/products/1001/context').json()
    d = body['analysis']['source_details']['diagnostics']
    for key in ['order_inflow', 'claim_reason_codes', 'order_discounts', 'shipping']:
        assert d[key]['status'] == 'unavailable'
    assert d['order_discounts']['amounts'] == {}
    assert d['keyword_performance']['reason'] == 'not_collected'


def add_capture(path, kind, body, **metadata):
    name = 'extended-' + kind + '-' + str(len(list(path.glob('extended-*')))) + '.json'
    (path/name).write_text(json.dumps(body))
    edit(path/'manifest.json', lambda x: x['files'].append({'kind': kind, 'file': name, **metadata}))


def test_product_scoping_and_unverified_ad_exclusion(workspace, client):
    path, _, _ = workspace
    add_capture(path, 'commerce_inquiries', {'inquiry_type': 'product', 'rows': [
        {'productId': 2001, 'question': '설치 방법은?', 'questionId': 100},
        {'productId': 2002, 'question': 'OTHER PRODUCT', 'questionId': 200}]})
    add_capture(path, 'commerce_recommended_tags', {'rows': [{'text': '목공예'}]}, product_id='1001')
    add_capture(path, 'commerce_settlements', {'rows': [
        {'productId': '2001', 'productOrderType': 'PURCHASE_REVIEW', 'benefitSettleAmount': 1000,
         'productOrderId': 'private_internal_id'},
        {'productId': '2002', 'productOrderType': 'OTHER_PRODUCT'}]})
    p = client.get('/products/1001/decision-context').json()
    d = p['fact_pack']['analysis']['source_details']['diagnostics']
    assert d['customer_inquiries']['status'] == 'available'
    assert 'OTHER PRODUCT' not in json.dumps(d['customer_inquiries'])
    assert 'private_internal_id' not in json.dumps(d['settlement_review_points'])
    assert d['recommended_tags']['records'][0]['value']['rows'][0]['text'] == '목공예'
    other = client.get('/products/1002/context').json()['analysis']['source_details']['diagnostics']
    assert other['recommended_tags']['status'] == 'unavailable'


def test_forecast_uses_exact_window_and_rejects_foreign_snapshot(workspace, client):
    data = normalize(FileSnapshotProvider(workspace[0]).load(), 10000)
    record = {'product_id': '1001', 'snapshot_id': data.raw.snapshot_id, 'model_id': 'prophet',
              'metric': 'initial_quantity', 'unit': 'units', 'train_end': '2026-09-30',
              'forecast_start': '2026-10-01', 'forecast_end': '2026-10-02',
              'expected_units': '1.25', 'evidence_refs': ['saved-forecast-1']}
    x = aligned_forecast(data, '1001', date(2026, 10, 3), record)
    assert x.status == 'available'
    assert x.result['target_period']['days'] == 2
    assert Decimal(x.result['actual_minus_expected_units']) == Decimal(x.result['actual_same_period_units']) - Decimal('1.25')
    for mutation in [{'snapshot_id': 'foreign'}, {'product_id': '1002'}, {'train_end': '2026-10-01'},
                     {'forecast_end': '2026-10-03'}, {'metric': 'latent_demand'}, {'expected_units': 'NaN'}]:
        assert aligned_forecast(data, '1001', date(2026, 10, 3), {**record, **mutation}).status == 'unavailable'


def test_report_header_mapping_and_headerless_preservation():
    parsed = parse_report('nccAdId\tsearchKeyword\tclkCnt\nad-1\t차걸이\t3\n')
    assert parsed['rows'][0]['clkCnt'] == '3'
    raw = parse_report('20261001\t1234\t차걸이\t3\n')
    assert raw['parse_status'] == 'positional_schema_required'
    assert raw['rows'][0][-1] == '3'


class ExtendedClients(FixtureClients):
    def __init__(self):
        super().__init__()
        self.downloads = 0
    def sleep(self, seconds):
        pass
    def commerce(self, method, path, **kwargs):
        if path == '/v1/contents/qnas':
            self.calls.append((method,path,kwargs))
            return {'contents': [{'productId': 2001, 'question': '원목인가요?', 'maskedWriterId': 'PRIVATE'}], 'last': True}
        if path == '/v1/pay-user/inquiries':
            self.calls.append((method,path,kwargs))
            return {'content': [], 'last': True}
        if path == '/v1/pay-settle/settle/case':
            self.calls.append((method,path,kwargs))
            return {'elements': [], 'pagination': {'totalPages': 0}}
        if path.startswith('/v2/tags/'):
            self.calls.append((method,path,kwargs))
            return []
        return super().commerce(method, path, **kwargs)
    def searchad(self, path, params=None):
        if path == '/ncc/targets':
            self.calls.append(('GET',path,params))
            return []
        if path == '/ncc/keywords':
            self.calls.append(('GET',path,params))
            return [{'nccKeywordId': 'kw-1', 'nccAdgroupId': 'group-1', 'keyword': '원목', 'bidAmt': 100}]
        if path.endswith('/restricted-keywords'):
            self.calls.append(('GET',path,params))
            return []
        if path == '/keywordstool':
            self.calls.append(('GET',path,params))
            return {'keywordList': [{'relKeyword': '원목', 'monthlyPcQcCnt': '<10'}]}
        if path == '/stat-reports':
            self.calls.append(('GET',path,params))
            return []
        return super().searchad(path, params)
    def searchad_request(self, method, path, **kwargs):
        self.calls.append((method,path,kwargs))
        if path == '/stat-reports':
            return {'reportJobId': 1, 'status': 'BUILT', 'downloadUrl': 'https://api.searchad.naver.com/report-download?token=PRIVATE'}
        return {'estimate': []}
    def download_report(self, url):
        self.downloads += 1
        return 'nccAdId\tsearchKeyword\tclkCnt\nad-1\t원목\t2\n'


def test_all_enrichment_endpoints_are_requested_and_captured(tmp_path):
    cfg = configured(tmp_path)
    clients = ExtendedClients()
    collect(cfg, clients, date(2026,10,1), date(2026,10,1), tmp_path/'capture')
    raw = FileSnapshotProvider(tmp_path/'capture').load()
    kinds = {x['kind'] for x in raw.manifest['files']}
    assert {'searchad_keywords','searchad_search_terms','searchad_negative_keywords','searchad_keyword_tool',
            'searchad_bid_estimates','searchad_segment_stats','commerce_inquiries','commerce_recommended_tags',
            'commerce_restricted_tags','commerce_settlements','searchad_campaigns','searchad_adgroups'} <= kinds
    assert clients.downloads == 3
    assert not [x for x in raw.manifest['source_attempts'] if x['status'] == 'failed']
    assert 'PRIVATE' not in ''.join(json.dumps(v) for v in raw.payloads.values())
    normalize(raw,10000)


def test_readonly_estimates_sign_post_and_never_allow_ad_mutation(tmp_path):
    calls = []
    def handler(r):
        calls.append(r)
        assert r.method == 'POST'
        assert r.url.path == '/estimate/average-position-bid/keyword'
        return httpx.Response(200, json={'estimate': []})
    client = transport(configured(tmp_path), handler)
    client.searchad_request('POST', '/estimate/average-position-bid/keyword',
                            json={'device':'PC','items':[{'key':'원목','position':1}]})
    assert len(calls) == 1
    for method,path in [('POST','/ncc/keywords'),('PUT','/ncc/adgroups/group-1'),
                        ('POST','/v1/products/1001'),('DELETE','/stat-reports/1')]:
        with pytest.raises(CollectorError):
            client.searchad_request(method,path)


def test_report_download_has_no_credentials_and_rejects_foreign_hosts(tmp_path):
    def handler(r):
        assert 'X-API-KEY' not in r.headers and 'Authorization' not in r.headers
        return httpx.Response(200, content=b'date\tnccAdId\n20261001\tad-1\n')
    client = transport(configured(tmp_path), handler)
    assert 'ad-1' in client.download_report('https://api.searchad.naver.com/report-download?token=private')
    for url in ['http://api.searchad.naver.com/a','https://naver.com.attacker.test/a',
                'https://127.0.0.1/a','https://user:pass@api.searchad.naver.com/a']:
        with pytest.raises(CollectorError):
            client.download_report(url)


def test_unsupported_extra_fields_fall_back_to_base_stats(tmp_path):
    class RejectExtra(ExtendedClients):
        def searchad(self,path,params=None):
            if path == '/stats' and params and 'avgRnk' in params.get('fields',''):
                raise CollectorError('UPSTREAM_HTTP_ERROR','searchad.stats',400)
            return super().searchad(path,params)
    cfg = configured(tmp_path)
    result = collect(cfg, RejectExtra(), date(2026,10,1),date(2026,10,1),tmp_path/'capture')
    assert any(x['code']=='EXTENDED_STATS_UNSUPPORTED' for x in result['warnings'])
    assert normalize(FileSnapshotProvider(tmp_path/'capture').load(),10000).ad_days


def test_each_report_type_attempted_even_when_one_is_forbidden(tmp_path):
    class RejectPowerlink(ExtendedClients):
        def searchad_request(self,method,path,**kwargs):
            if path == '/stat-reports' and kwargs['json']['reportTp']=='EXPKEYWORD':
                self.calls.append((method,path,kwargs))
                raise CollectorError('UPSTREAM_HTTP_ERROR','searchad.report',403)
            return super().searchad_request(method,path,**kwargs)
    clients = RejectPowerlink()
    collect(configured(tmp_path),clients,date(2026,10,1),date(2026,10,1),tmp_path/'capture')
    assert clients.downloads == 2
    raw=FileSnapshotProvider(tmp_path/'capture').load()
    assert any(x.get('http_status')==403 for x in raw.manifest['source_attempts'])


def test_pending_report_is_recorded_without_fabricating_search_terms(tmp_path):
    class Pending(ExtendedClients):
        def searchad_request(self,method,path,**kwargs):
            if path == '/stat-reports':
                return {'reportJobId':1,'status':'RUNNING'}
            return super().searchad_request(method,path,**kwargs)
        def searchad(self,path,params=None):
            if path == '/stat-reports/1':
                return {'reportJobId':1,'status':'RUNNING'}
            return super().searchad(path,params)
    clients=Pending()
    collect(configured(tmp_path),clients,date(2026,10,1),date(2026,10,1),tmp_path/'capture')
    raw=FileSnapshotProvider(tmp_path/'capture').load()
    assert any(x['status']=='pending' for x in raw.manifest['source_attempts'])
    assert not any(x['kind']=='searchad_search_terms' for x in raw.manifest['files'])
    data=normalize(raw,10000)
    diag=build_source_details(data,'1001',date(2026,10,1),date(2026,10,1))
    assert diag['diagnostics']['search_terms']['reason']=='report_pending'
