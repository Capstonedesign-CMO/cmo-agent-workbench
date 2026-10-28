import importlib.util
from pathlib import Path
import json
import sys

import pytest
from pydantic import ValidationError

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('draft_action',ROOT/'scripts/draft_action_schema.py')
draft=importlib.util.module_from_spec(spec)
sys.modules[spec.name]=draft
spec.loader.exec_module(draft)


def example():
    return json.loads((ROOT/'config/action-lab/action-intent.example.json').read_text())


def test_unknown_condition_allows_read_only_check_but_not_change():
    payload=example()
    assert draft.ActionIntent.model_validate(payload).decision=='check'
    payload['decision']='propose_change'
    payload['operations'][0]['operation']='INSERT_VERIFIED_FACT'
    payload['operations'][0]['required_condition_ids']=['c1']
    with pytest.raises(ValidationError):draft.ActionIntent.model_validate(payload)


def test_satisfied_condition_must_have_actual_assessment_and_reference():
    payload=example()
    payload['conditions'][0]['status']='satisfied'
    with pytest.raises(ValidationError):draft.ActionIntent.model_validate(payload)


def test_foreign_product_or_snapshot_reference_rejected():
    for field in ('product_id','snapshot_id'):
        payload=example();payload['evidence'][0][field]='different'
        with pytest.raises(ValidationError):draft.ActionIntent.model_validate(payload)


def test_keep_and_defer_cannot_hide_change_operations():
    for decision in ('keep','defer'):
        payload=example();payload['decision']=decision
        with pytest.raises(ValidationError):draft.ActionIntent.model_validate(payload)


def test_defer_needs_specific_missing_condition():
    payload=example();payload['decision']='defer';payload['operations']=[]
    assert draft.ActionIntent.model_validate(payload).decision=='defer'
    payload['conditions']=[]
    with pytest.raises(ValidationError):draft.ActionIntent.model_validate(payload)


def test_step_cannot_reference_a_later_or_nonexistent_predecessor():
    payload=example();payload['operations'][0]['depends_on']=['future-step']
    with pytest.raises(ValidationError):draft.ActionIntent.model_validate(payload)


def test_unknown_metric_is_not_presented_as_available_metric():
    payload=example();payload['follow_up']=[{'kind':'business_metric','availability':'unavailable',
                                         'context_ref':'/analysis/organic_search_rank','check':'미확보'}]
    with pytest.raises(ValidationError):draft.ActionIntent.model_validate(payload)


def test_generated_copy_and_execution_authority_are_not_part_of_intent():
    payload=example();payload['replacement_text']='원문에 없는 특성'
    with pytest.raises(ValidationError):draft.ActionIntent.model_validate(payload)
    payload=example();payload['delivery_mode']='execute'
    with pytest.raises(ValidationError):draft.ActionIntent.model_validate(payload)


def test_unrelated_unknown_condition_does_not_block_supported_change():
    payload=example();payload['decision']='propose_change'
    payload['conditions'][0].update(status='satisfied',evaluated_by='code')
    payload['conditions'].append({'condition_id':'size','description':'다른 규격 작업의 크기 확인',
                                  'status':'unknown','evaluated_by':'not_evaluated','evidence_refs':['e1']})
    payload['operations'][0].update(operation='INSERT_VERIFIED_FACT',required_condition_ids=['c1'])
    assert draft.ActionIntent.model_validate(payload).decision=='propose_change'
