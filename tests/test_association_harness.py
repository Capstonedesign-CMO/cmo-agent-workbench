"""Regression checks for already-computed relationships and concrete introduction copy."""
import copy
import json

import pytest
from cmo_context.models import Context
from cmo_context.output_harness import check_output
from test_generations import setup_context, fixture_result, policy

REF = '/analysis/customer_purchase/associations/pairs/0'
SOURCE = '성지를 정성스럽게 보관합니다.'


def prepared(workspace):
    base = setup_context(workspace)
    cfg = policy()
    output = fixture_result(base, cfg)
    doc = base.model_dump(mode='json')
    doc['product']['detail_text'] = SOURCE
    doc['seller_conditions'].update(fulfillment_capacity='enough', available_actions=['detail'])
    doc['analysis']['customer_purchase'] = {'associations': {'pairs': [{
        'companion_product': {'name': '평화십자가'},
        'decision_support': {'workflow_version': 'association-intro-2', 'status': 'intro_pilot_ready'},
        'metrics': {k: {'status': 'complete', 'unit': '건', 'recent': '1'} for k in ['anchor_orders', 'pair_orders']},
    }]}}
    evidence = copy.deepcopy(doc['evidence'][0])
    evidence.update(evidence_id='E_PURCHASE_ASSOCIATIONS', fields=[REF])
    doc['evidence'].append(evidence)
    ctx = Context.model_validate(doc)
    p = output['result']['proposals'][0]
    p.update(action_code='UPDATE_PRODUCT_DESCRIPTION', context_refs=['/seller_conditions/goal', REF], evidence_refs=['E_PURCHASE_ASSOCIATIONS'], hypothesis_refs=[], steps=['소개 문구를 덧붙입니다.'])
    p['execution_plan'] = {
        'mode': 'change', 'target': "상세 설명 → '성지를 정성스럽게 보관합니다.' 문단 바로 아래",
        'context_refs': [REF, '/product/detail_text', '/seller_conditions/goal'],
        'current_text_ref': '/product/detail_text', 'current_text': SOURCE,
        'replacement_text': SOURCE + '\n\n[함께 살펴볼 상품]\n평화십자가도 함께 살펴보세요.',
        'checks_before_execution': ['기존 문단을 유지합니다.'],
        'completion_check': '해당 원문 문단 아래에 소개문이 표시되는지 확인합니다.',
        'record_fields': ['실행 날짜', '수정 위치', '소개한 상품'],
        'follow_up_metric_refs': [REF+'/metrics/anchor_orders', REF+'/metrics/pair_orders'],
    }
    output['result']['limitations'] = ['사례가 적은 소규모 소개 시험이며 효과는 확인되지 않았습니다.']
    return ctx, cfg, output


def test_grounded_small_sample_introduction_preserves_source(workspace):
    ctx, cfg, output = prepared(workspace)
    _, result = check_output(json.dumps(output, ensure_ascii=False), ctx, cfg)
    assert result.status == 'passed', result.issues


@pytest.mark.parametrize('failure,expected', [
    ('recount', 'WEAK_JUSTIFICATION'), ('vague', 'MISSING_CONDITION'),
    ('lost_source', 'FACT_LOSS'), ('missing_companion', 'MISSING_CONDITION'),
    ('popular', 'UNSUPPORTED_FACT'), ('missing_limit', 'MISSING_CONDITION'),
    ('check_only', 'WEAK_JUSTIFICATION'),
])
def test_introduction_rejects_redundant_or_incomplete_work(workspace, failure, expected):
    ctx, cfg, output = prepared(workspace)
    p = output['result']['proposals'][0]
    plan = p['execution_plan']
    if failure == 'recount': p['steps'] = ['현재 동시 구매 주문 건수를 확인합니다.']
    if failure == 'vague': plan['target'] = '상품 상세페이지'
    if failure == 'lost_source': plan['replacement_text'] = '평화십자가도 함께 살펴보세요.'
    if failure == 'missing_companion': plan['replacement_text'] = SOURCE+'\n다른 상품도 함께 살펴보세요.'
    if failure == 'popular': plan['replacement_text'] = SOURCE+'\n인기 조합 평화십자가도 함께 살펴보세요.'
    if failure == 'missing_limit': output['result']['limitations'] = []
    if failure == 'check_only':
        p['action_code'] = 'OBSERVE_ORDERS'
        plan.update(mode='check', current_text=None, current_text_ref=None, replacement_text=None)
    _, result = check_output(json.dumps(output, ensure_ascii=False), ctx, cfg)
    assert any(i.code == expected for i in result.issues), result.issues


def test_hold_requests_only_unknown_seller_facts(workspace):
    ctx, cfg, _ = prepared(workspace)
    hold = {'result': {'type': 'hold', 'reason_code': 'INSUFFICIENT_DATA', 'message': '확인이 필요합니다.', 'context_refs': [REF], 'required_information': ['동시 구매 주문 수를 알려주세요.']}}
    _, result = check_output(json.dumps(hold, ensure_ascii=False), ctx, cfg)
    assert any(i.code == 'WEAK_JUSTIFICATION' for i in result.issues)
    hold['result']['required_information'] = ['두 상품이 증정품이 아닌 독립 선택 구매였는지 알려주세요.']
    _, result = check_output(json.dumps(hold, ensure_ascii=False), ctx, cfg)
    assert result.status == 'passed', result.issues


def test_saved_confirmation_is_not_requested_again(workspace):
    ctx, cfg, _ = prepared(workspace)
    doc = ctx.model_dump(mode='json')
    pair = doc['analysis']['customer_purchase']['associations']['pairs'][0]
    pair['seller_confirmation'] = {'independent_purchase': 'yes', 'can_introduce': 'unknown'}
    pair['decision_support']['status'] = 'confirm_first'
    ctx = Context.model_validate(doc)
    hold = {'result': {'type': 'hold', 'reason_code': 'INSUFFICIENT_DATA', 'message': '확인이 필요합니다.', 'context_refs': [REF], 'required_information': ['두 상품은 증정품이 아닌 독립 구매인가요?']}}
    _, result = check_output(json.dumps(hold, ensure_ascii=False), ctx, cfg)
    assert any(i.code == 'WEAK_JUSTIFICATION' for i in result.issues)
    hold['result']['required_information'] = ['두 상품의 판매 가능 여부를 알려주세요.']
    _, result = check_output(json.dumps(hold, ensure_ascii=False), ctx, cfg)
    assert result.status == 'passed', result.issues


def test_numbered_original_is_valid_location_evidence_with_confirmed_conditions(workspace):
    ctx, cfg, output = prepared(workspace)
    source = '4. 리뷰작성시(한달 사용 후기 포함) 포인트 1,000원 드립니다.\n5. 베스트 리뷰 이벤트에도 참여 가능합니다.'
    doc = ctx.model_dump(mode='json')
    doc['product']['detail_text'] = source
    ctx = Context.model_validate(doc)
    p = output['result']['proposals'][0]
    target = "상세 설명 → '4. 리뷰작성시(한달 사용 후기 포함) 포인트 1,000원 드립니다.' 문단 바로 아래"
    p['execution_plan'].update(target=target, current_text=source, replacement_text=source+'\n\n평화십자가도 함께 살펴보세요.')

    def checked():
        return check_output(json.dumps(output, ensure_ascii=False), ctx, cfg)[1]

    assert checked().status == 'passed', checked().issues
    p['execution_plan']['target'] = target.replace('1,000', '2,000')
    assert any(i.code == 'UNBOUND_NUMBER' for i in checked().issues)
    p['execution_plan']['target'] = target + ' 전환 2배'
    assert any(i.code == 'UNBOUND_NUMBER' for i in checked().issues)
    p['execution_plan']['target'] = target
    p['execution_plan']['current_text'] = source.replace('1,000', '2,000')
    assert any(i.code == 'VALUE_MISMATCH' for i in checked().issues)
    assert any(i.code == 'UNBOUND_NUMBER' for i in checked().issues)
    p['execution_plan']['current_text'] = source
    p['reason'] = "'1,000원 드립니다.' 안내를 추가합니다."
    assert any(i.code == 'UNBOUND_NUMBER' for i in checked().issues)
    p['reason'] = '현재 원문과 조건을 보존합니다.'
    doc['analysis']['customer_purchase']['associations']['pairs'][0]['decision_support']['status'] = 'explore_only'
    ctx = Context.model_validate(doc)
    assert any(i.code == 'CONDITION_CONFLICT' for i in checked().issues)


def test_omitting_pair_references_does_not_bypass_unconfirmed_introduction(workspace):
    ctx, cfg, output = prepared(workspace)
    doc = ctx.model_dump(mode='json')
    doc['analysis']['customer_purchase']['associations']['pairs'][0]['decision_support']['status'] = 'confirm_first'
    ctx = Context.model_validate(doc)
    p = output['result']['proposals'][0]
    p['context_refs'] = ['/seller_conditions/goal', '/product/detail_text']
    p['execution_plan']['context_refs'] = p['context_refs'][:]
    p['evidence_refs'] = []
    _, result = check_output(json.dumps(output, ensure_ascii=False), ctx, cfg)
    assert any(i.code == 'CONDITION_CONFLICT' for i in result.issues), result.issues
    assert any('조합 경로가 누락' in i.message for i in result.issues)


def test_literal_companion_name_numbers_are_allowed_but_new_benefits_are_not(workspace):
    ctx, cfg, output = prepared(workspace)
    doc = ctx.model_dump(mode='json')
    name = '입체십자가 5종'
    doc['analysis']['customer_purchase']['associations']['pairs'][0]['companion_product']['name'] = name
    ctx = Context.model_validate(doc)
    plan = output['result']['proposals'][0]['execution_plan']
    plan['replacement_text'] = SOURCE + '\n\n[함께 살펴볼 상품]\n' + name + '도 함께 살펴보세요.'
    _, result = check_output(json.dumps(output, ensure_ascii=False), ctx, cfg)
    assert result.status == 'passed', result.issues
    plan['replacement_text'] += '\n5개를 무료로 드립니다.'
    _, result = check_output(json.dumps(output, ensure_ascii=False), ctx, cfg)
    assert any(i.code == 'UNSUPPORTED_FACT' for i in result.issues), result.issues


def test_hold_does_not_reask_known_capacity_but_can_request_missing_quantity(workspace):
    ctx, cfg, _ = prepared(workspace)
    hold = {'result': {'type': 'hold', 'reason_code': 'INSUFFICIENT_DATA', 'message': '정확한 조건이 필요합니다.', 'context_refs': ['/seller_conditions/fulfillment_capacity'], 'required_information': ['추가 단체 주문 생산 및 공급 여력']}}
    _, result = check_output(json.dumps(hold, ensure_ascii=False), ctx, cfg)
    assert any(i.code == 'WEAK_JUSTIFICATION' for i in result.issues)
    hold['result']['required_information'] = ['주당 추가 생산 가능한 수량을 알려주세요.']
    _, result = check_output(json.dumps(hold, ensure_ascii=False), ctx, cfg)
    assert result.status == 'passed', result.issues
