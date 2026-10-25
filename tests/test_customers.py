import json
from datetime import date
from decimal import Decimal
from types import SimpleNamespace
import pytest
from cmo_context.collector.capture import safe_orders
from cmo_context.collector.customers import customer_link, export_purchases
from cmo_context.collector.settings import Settings
from cmo_context.collector.clients import CollectorError

KEY='test-only-customer-secret-'+'a'*40


def test_customer_link_is_scoped_keyed_and_never_uses_masked_id():
    a=customer_link({'ordererNo':'1234567','ordererId':'same***'},KEY,'imwood')
    assert a['status']=='linked' and a['customer_ref'].startswith('cust_')
    assert a==customer_link({'ordererNo':'1234567'},KEY,'imwood')
    assert a!=customer_link({'ordererNo':'1234567'},KEY,'other-store')
    assert a!=customer_link({'ordererNo':'1234567'},KEY+'x','imwood')
    for value in ('same***', None, '', '0', {}, True):
        link=customer_link({'ordererNo':value,'ordererId':'same***','ordererName':'PRIVATE NAME'},KEY,'imwood')
        assert link['customer_ref'] is None
    assert customer_link({'ordererId':'same***'},KEY,'imwood')['status']=='missing_number'
    assert customer_link({'ordererNo':'1234567'},'','imwood')['status']=='disabled'


def test_capture_projects_customer_number_before_any_file_write():
    body={'data':{'contents':[{'content':{'order':{'orderId':'checkout1','paymentDate':'2026-10-01T12:00:00+09:00','ordererNo':'1234567','ordererName':'PRIVATE NAME','ordererTel':'PRIVATE PHONE','ordererId':'same***'},'productOrder':{'productOrderId':'line1','productId':'11','initialQuantity':1,'shippingAddress':{'baseAddress':'PRIVATE ADDRESS'}}}}], 'pagination':{'page':1,'hasNext':False}}}
    result=safe_orders(body,KEY,'imwood');serialized=json.dumps(result)
    for value in ('1234567','PRIVATE NAME','PRIVATE PHONE','PRIVATE ADDRESS','same***','ordererNo','ordererName','ordererTel','ordererId'):
        assert value not in serialized
    assert result['data']['contents'][0]['content']['order']['customerLink']['status']=='linked'
    assert 'customerLink' not in json.dumps(safe_orders(body))
    assert body['data']['contents'][0]['content']['order']['ordererNo']=='1234567'


def fake_data(customer_values=('100','100'),different_orders=False):
    contents=[];orders=[]
    for index,value in enumerate(customer_values):
        oid='line'+str(index);checkout='checkout'+str(index) if different_orders else 'checkout1'
        contents.append({'content':{'order':{'orderId':checkout,'customerLink':customer_link({'ordererNo':value},KEY,'imwood')},'productOrder':{'productOrderId':oid}}})
        orders.append(SimpleNamespace(order_id=oid,payment_order_id=checkout,product_id=str(index+1),payment_day=date(2026,10,1),values={'initial_quantity':Decimal('2'),'remaining_quantity':Decimal('1'),'initial_payment_amount':Decimal('50'),'remaining_payment_amount':Decimal('25')}))
    raw=SimpleNamespace(manifest={'files':[{'kind':'commerce_orders','file':'orders.json','collected_at':'2026-10-02T00:00:00Z'}],'collected_at':'2026-10-02T00:00:00Z','requested_period':{'from':'2026-10-01','to':'2026-10-01'},'customer_linkage':{'key_version':'v1'}},payloads={'orders.json':{'data':{'contents':contents}}})
    return SimpleNamespace(raw=raw,orders=orders,order_coverage={date(2026,10,1)})


def test_export_preserves_checkout_linkage_and_removes_source_identifiers():
    settings=Settings(customer_hmac_key=KEY)
    metadata,batches=export_purchases(fake_data(),settings)
    rows=batches[0]
    assert metadata['row_count']==2 and metadata['batch_count']==1
    assert rows[0]['order_ref']==rows[1]['order_ref']
    assert rows[0]['customer_ref']==rows[1]['customer_ref']
    assert rows[0]['line_ref']!=rows[1]['line_ref']
    assert rows[0]['remaining_quantity']=='1'
    assert 'checkout1' not in json.dumps(rows) and 'ordererNo' not in json.dumps(rows)
    metadata,batches=export_purchases(fake_data(('100','200')),settings)
    assert all(r['customer_ref'] is None and r['link_status']=='conflicting_order' for r in batches[0])
    assert export_purchases(fake_data(),Settings())==(None,[])
    with pytest.raises(CollectorError,match='VERSION_MISMATCH'):
        export_purchases(fake_data(),Settings(customer_hmac_key=KEY,customer_key_version='v2'))
