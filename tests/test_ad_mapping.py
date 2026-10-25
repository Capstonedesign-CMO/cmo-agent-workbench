import json
from datetime import date
import httpx
import pytest
from cmo_context.collector.ad_mapping import ad_inventory, shared_links
from cmo_context.collector.settings import Settings
from cmo_context.collector.clients import CollectorError


def test_candidates_match_known_channel_id_and_never_infer_historical_links():
    products=[{'originProductNo': '10', 'channelProducts':[{'channelServiceType':'STOREFARM','channelProductNo':20}]}]
    ads=[{'nccAdId':'a1','ad':json.dumps({'pc':{'final':'https://smartstore.naver.com/shop/products/20?token=private#fragment'},'mobile':{'final':'https://smartstore.naver.com/other/products/999'},'headline':'상품'})}]
    result=ad_inventory(ads,products)
    assert result[0]['candidate_product_ids']==['10']
    assert result[0]['landing_urls'][0]=='https://smartstore.naver.com/shop/products/20'
    assert 'verification' not in result[0]
    ads[0]['ad']={'pc':{'final':'https://other.example/shop/products/20'}}
    assert ad_inventory(ads,products)[0]['candidate_product_ids']==[]


def test_malformed_creatives_and_private_urls_are_not_published():
    ads=[{'nccAdId':'a1','ad':'bad json'},{'nccAdId':'a2','ad':{'pc':{'final':'https://user:pass@example.com/a'}}}]
    assert all(r['landing_urls']==[] for r in ad_inventory(ads,[]))


def test_shared_mapping_read_is_authenticated_and_failure_does_not_silently_use_stale_links():
    settings=Settings(workbench_url='https://cmo-agent-workbench.jip-search.workers.dev',workbench_password='private')
    requests=[]
    def handler(request):
        requests.append(request.url.path)
        if request.url.path=='/auth/login':return httpx.Response(200,json={'ok':True},headers={'set-cookie':'session=test; Path=/'})
        assert request.headers['cookie']=='session=test'
        return httpx.Response(200,json={'revision':2,'ad_product_links':[{'ad_id':'a1','product_id':'1','valid_from':'2026-10-01','valid_to':'2026-10-06','verification':'current_only','evidence':'현재 연결만 확인'}]})
    links,rev=shared_links(settings,httpx.Client(transport=httpx.MockTransport(handler)))
    assert rev==2 and links[0]['verification']=='current_only'
    assert requests==['/auth/login','/store/mappings']
    with pytest.raises(CollectorError,match='AD_MAPPING_SYNC_FAILED'):
        shared_links(settings,httpx.Client(transport=httpx.MockTransport(lambda r:httpx.Response(503))))


def shopping_ad(**updates):
    return {'nccAdId':'a1','type':'SHOPPING_PRODUCT_AD','referenceKey':'900',
            'regTm':'2026-01-01T00:00:00Z','editTm':'2026-01-02T01:00:00Z','ad':{},
            'referenceData':{'id':'900','mallProductId':'20','productName':'실제 상품',
                             'mallProductUrl':'https://smartstore.naver.com/shop/products/20?tracking=private'},**updates}


PRODUCTS=[{'originProductNo':'10','channelProducts':[{'channelServiceType':'STOREFARM','channelProductNo':20}]}]


def test_shopping_reference_identity_links_known_product_with_bounded_dates():
    a=shopping_ad(referenceData=json.dumps(shopping_ad()['referenceData']))
    inventory=ad_inventory([a],PRODUCTS,date(2026,10,1),date(2026,10,6))
    assert inventory[0]['name']=='실제 상품'
    assert inventory[0]['landing_urls']==['https://smartstore.naver.com/shop/products/20']
    link=inventory[0]['product_link']
    assert link['product_id']=='10' and link['verification']=='verified'
    assert link['valid_from']=='2026-10-01' and link['valid_to']=='2026-10-06'
    assert 'private' not in json.dumps(inventory)


@pytest.mark.parametrize('ad',[
    shopping_ad(referenceKey='different'),
    shopping_ad(referenceData={**shopping_ad()['referenceData'],'mallProductId':'999'}),
    shopping_ad(referenceData={**shopping_ad()['referenceData'],'mallProductUrl':'https://other.example/shop/products/20'}),
    shopping_ad(referenceData={**shopping_ad()['referenceData'],'mallProdMblUrl':'https://smartstore.naver.com/shop/products/999'}),
    shopping_ad(referenceData={**shopping_ad()['referenceData'],'mallProductUrl':None}),
    shopping_ad(type='TEXT_45'),
])
def test_conflicting_or_unproven_shopping_identity_is_not_auto_linked(ad):
    assert 'product_link' not in ad_inventory([ad],PRODUCTS,date(2026,10,1),date(2026,10,6))[0]


def test_dates_do_not_backdate_before_last_edit_or_treat_missing_timezone_as_proof():
    link=ad_inventory([shopping_ad(editTm='2026-10-03T23:00:00Z')],PRODUCTS,date(2026,10,1),date(2026,10,6))[0]['product_link']
    assert link['valid_from']=='2026-10-05' # KST Oct 4 edit day is excluded.
    for stamp in ['bad','2026-01-01T00:00:00','2026-10-07T00:00:00Z']:
        link=ad_inventory([shopping_ad(editTm=stamp)],PRODUCTS,date(2026,10,1),date(2026,10,6))[0]['product_link']
        assert link['verification']=='current_only'


def test_ambiguous_commerce_channel_and_manual_holds_are_not_overridden():
    from cmo_context.collector.ad_mapping import merge_links
    assert 'product_link' not in ad_inventory([shopping_ad()],PRODUCTS+[{'originProductNo':'11','channelProducts':PRODUCTS[0]['channelProducts']}])[0]
    inventory=ad_inventory([shopping_ad()],PRODUCTS,date(2026,10,1),date(2026,10,6))
    manual={**inventory[0]['product_link'],'verification':'unverified','evidence':'팀 검토 대기'}
    assert merge_links([manual],inventory)==[manual]
    assert merge_links([],inventory)==[inventory[0]['product_link']]
