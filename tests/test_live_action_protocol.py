"""Offline reproducibility checks for the paid selector experiment."""
import json
from pathlib import Path
from experiments.decision_workflow.live_compare import datasets, make_request, prepare, O
from cmo_context.decision_pipeline import digest, eligibility


def test_protocol_roundtrip_and_request_hash_are_stable():
    _, schedule, p = prepare()
    assert digest(p) == digest(json.loads((O / 'protocol.json').read_text()))
    assert p['planned_model_calls'] == 174
    assert p['request_sha256'] == digest([s['body'] for s in schedule])


def test_labels_are_not_transmitted_and_models_receive_same_context():
    for c in datasets():
        for repeat in (1, 2):
            g = make_request(c, 'gpt_filtered_score', repeat)
            j = make_request(c, 'jev_filtered_score', repeat)
            assert g['mapping'] == j['mapping']
            if not g['body']:
                assert g['route'] == j['route']
                continue
            assert json.loads(g['body']['input'][1]['content']) == j['body']['state']
            for req in (g, j):
                assert all(k not in json.dumps(req['body']) for k in ('label_rationale', 'acceptable', 'forbidden_actions'))


def test_semantic_cases_have_both_accepted_and_weak_eligible_candidates():
    for c in datasets():
        if c['dataset'] != 'semantic':
            continue
        eligible = {x.action_id for x in c['candidates'] if not eligibility(x, c['context'])}
        assert c['acceptable'] < eligible
        assert len(eligible) == 3


def test_basic_ceiling_is_recorded_rather_than_hidden():
    cs, _, p = prepare()
    for c in cs:
        if c['dataset'] == 'basic':
            eligible = {x.action_id for x in c['candidates'] if not eligibility(x, c['context'])}
            assert eligible <= c['acceptable']
    assert 'ceiling' in p['interpretation']
