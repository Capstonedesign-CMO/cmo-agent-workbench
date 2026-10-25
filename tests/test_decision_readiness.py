from cmo_context.decision_readiness import copy_opportunities, can_draft_copy, hold_checks
from cmo_context.quality_review import source_facts


def sample():
    return {'product': {'sale_status': 'SALE', 'name': '심상무 첫영성체 유아세례 평화십자가 목각인형',
                        'detail_text': '첫영성체와 유아세례 선물 목각인형',
                        'seo': {'pageTitle': '심상무 작가의 스토리가 있는 특별한 K 십자가 이야기'}},
            'seller_conditions': {'goal': None, 'available_actions': None}}


def test_unknown_goal_is_not_invented_or_a_reason_to_block_all_copy():
    c = sample()
    assert copy_opportunities(c)
    assert can_draft_copy(c)
    issues = []
    hold_checks({'type': 'hold', 'required_information': ['이번 상품 운영 목표']}, c, lambda *i: issues.append(i))
    assert issues and c['seller_conditions']['goal'] is None


def test_denied_edits_and_financial_actions_do_not_use_the_copy_exception():
    c = sample()
    c['seller_conditions']['available_actions'] = []
    assert not can_draft_copy(c)
    assert not can_draft_copy(sample(), {'action_code': 'ADJUST_PRICE'})


def test_seo_title_preserves_identity_instead_of_old_syntax():
    c = sample()
    plan = {'mode': 'change', 'current_text_ref': '/product/seo/pageTitle',
            'current_text': c['product']['seo']['pageTitle'], 'replacement_text': '심상무 유아세례 평화십자가 목각인형'}
    assert source_facts(plan, c) == [{'fact_id': 'f1', 'text': '심상무'}, {'fact_id': 'f2', 'text': '십자가'}]


def test_gemini_receives_metric_limit_without_expanding_all_nested_bounds():
    from cmo_context.gemini_contract import gemini_schema
    def find(node):
        if isinstance(node, dict):
            if 'follow_up_metric_refs' in node.get('properties', {}):
                return node['properties']['follow_up_metric_refs']
            for value in node.values():
                found = find(value)
                if found is not None:
                    return found
        elif isinstance(node, list):
            for value in node:
                found = find(value)
                if found is not None:
                    return found
    schema = gemini_schema()
    assert find(schema)['maxItems'] == 3
    proposal = schema['properties']['result']['anyOf'][0]['properties']['proposals']['items']
    # Other constraints remain explicit instructions plus strict harness checks:
    # adding every bound to this union made the real provider reject the schema.
    assert 'maxItems' not in proposal['properties']['steps']
    assert '최대 항목 수: 5' in proposal['properties']['steps']['description']
