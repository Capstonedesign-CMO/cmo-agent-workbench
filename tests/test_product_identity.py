from cmo_context.product_identity import identity_checks, product_identity, material_evidence, PRODUCT_IDENTITY_GUIDANCE
from cmo_context.decision_readiness import COPY_DRAFT_GUIDANCE

def context():
    return {'product': {'product_id': 'mirror', 'name': '차량용 룸미러 차걸이 나무십자가', 'detail_text': '차량용 룸미러 차걸이십자가. 리뷰 이벤트 키링 증정.'}, 'analysis': {}}

def check(text, field='replacement_text', document=None):
    issues = []
    result = {'proposals': [{'execution_plan': {'current_text_ref': '/product/seo/pageTitle', field: text}}]}
    identity_checks(result, document or context(), lambda *v: issues.append(v))
    return issues

def test_form_error_is_blocked_in_copy_and_instructions():
    assert check('차량용 룸미러 목각인형 십자가')
    assert check('목각인형 형태가 표시되는지 확인', 'completion_check')
    assert not check('차량용 룸미러 차걸이 나무십자가')

def test_gift_is_not_primary_identity_and_real_doll_is_allowed():
    assert check('차량용 키링 십자가')
    c = context()
    c['product']['name'] = c['product']['detail_text'] = '첫영성체 평화십자가 목각인형'
    assert not check('첫영성체 평화십자가 목각인형', document=c)

def test_selected_product_scope_and_no_product_specific_instruction():
    c = context()
    c['analysis']['other_product'] = {'name': '목각인형 독서대'}
    assert '목각인형' not in product_identity(c)['primary_forms']
    assert '목각인형' not in COPY_DRAFT_GUIDANCE + PRODUCT_IDENTITY_GUIDANCE
    assert check('독서대 십자가', document=c)

def test_material_statement_wins_over_conflicting_seo_and_brand_copy():
    c = {'product': {'name': '첫영성체 십자가 열쇠고리 키링', 'detail_text': '원목 공방의 작품\n소재: LDPE, 열쇠고리', 'seo': {'metaDescription': '원목십자가 차량용'}}}
    assert check('첫영성체 원목 십자가 키링', document=c)
    assert not check('첫영성체 LDPE 십자가 키링', document=c)
    assert material_evidence(c)['excerpts'] == ['소재: LDPE, 열쇠고리']

def test_detail_only_material_is_allowed_without_extending_to_unlisted_material():
    c = {'product': {'name': '수제 티테이블', 'detail_text': '재료\n느티나무, 월넛\n원목 100%\n월~금 배송'}}
    assert material_evidence(c)['excerpts'] == ['재료\n느티나무, 월넛\n원목 100%']
    assert not check('월넛 원목 티테이블', document=c)
    assert check('오크 원목 티테이블', document=c)
