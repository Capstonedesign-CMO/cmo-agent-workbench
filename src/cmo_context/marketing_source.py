"""Canonical calculation inputs. Internal customer/order identifiers are not exported."""
from datetime import timedelta
from .metrics import order_daily,ad_daily
from .marketing import source_from_context

def source_from_data(data,pid,as_of):
    start,end=as_of-timedelta(days=360),as_of-timedelta(days=1)
    orders=order_daily(data,pid,start,end);ads=ad_daily(data,pid,start,end)
    source=source_from_context({'analysis':{'orders':{'daily':[r.model_dump(mode='json') for r in orders]},'advertising':{'daily':[r.model_dump(mode='json') for r in ads]}},'periods':{'recent':{'end':str(end)}},'evidence':[{'evidence_id':'E_ORDERS_'+pid},{'evidence_id':'E_ADS_'+pid}]})
    groups={}
    for r in data.orders:
        if r.product_id==pid:groups.setdefault(str(r.payment_day),[]).append(r)
    known={'PAYED','DELIVERING','DELIVERED','PURCHASE_DECIDED','EXCHANGED','CANCELED','RETURNED'}
    for row in source['daily']:
        ds=groups.get(row['date'],[]);covered=next(r for r in orders if str(r.date)==row['date']).status=='complete'
        if covered:
            row['values']['distinct_orders']=len({r.payment_order_id for r in ds}) if all(r.payment_order_id for r in ds) else None
            statuses=all(r.status in known for r in ds)
            row['values']['canceled_product_orders']=sum(r.status=='CANCELED' for r in ds) if statuses else None
            row['values']['canceled_distinct_orders']=len({r.payment_order_id for r in ds if r.status=='CANCELED'}) if statuses and all(r.payment_order_id for r in ds) else None
        # Completion denominator is not recoverable merely from current status; returned
        # orders may previously have been completed. Require an explicit cohort aggregate.
    source['notes']=['주문'+'·취소는 결제일 코호트의 최신 상품주문 상태 기준. 취소 발생일별 실적과 다름.','반품·환불률은 동일 코호트의 완료·환불 집계가 제공된 경우만 계산.','원가·변동비는 판매된 상품에 해당하는 기간 합계를 사용. 마진 범위를 원가로 환산하지 않음.']
    return source
