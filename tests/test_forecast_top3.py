"""Checks for experimental forecast-based review ranking, not business outcomes."""
import importlib.util
from pathlib import Path

spec=importlib.util.spec_from_file_location('top3',Path(__file__).resolve().parents[1]/'scripts/compare_forecast_top3.py')
top3=importlib.util.module_from_spec(spec)
spec.loader.exec_module(top3)


def row(pid='a',gap=3,error=1,eligible=True,score=0):
    return {'product_id':pid,'shortfall_units':gap,'reference_error_units':error,
            'eligible_for_forecast_review':eligible,'before_score':score}


def test_high_deficit_cannot_override_original_eligibility():
    assert top3.order_candidates([row(gap=999,eligible=False)])==[]


def test_forecast_deficit_must_exceed_reference_error():
    assert not top3.qualify(row(gap=3,error=3))
    assert not top3.qualify(row(gap=-1,error=1))
    assert not top3.qualify(row(gap=.9,error=.1))
    assert top3.qualify(row(gap=3,error=2))


def test_does_not_pad_three_when_evidence_is_insufficient():
    rows=[row(str(i),gap=1,error=2) for i in range(52)]
    assert top3.order_candidates(rows)==[]
    rows.append(row('ok',gap=3,error=1))
    assert len(top3.order_candidates(rows))==1


def test_order_uses_deficit_then_original_score_then_id():
    values=[row('c',gap=2,score=0),row('b',gap=2,score=3),row('a',gap=4,score=0),row('d',gap=2,score=3)]
    assert [p['product_id'] for p in top3.order_candidates(values)]==['a','b','d']


def test_sensitive_threshold_can_reduce_candidate_count():
    assert top3.order_candidates([row(gap=3,error=2)],multiplier=2)==[]
