"""Forecast protocol checks; no Prophet install, network or real store data required."""
import copy
import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    'forecast_comparison', Path(__file__).resolve().parents[1] / 'scripts/run_forecast_comparison.py')
forecast = importlib.util.module_from_spec(spec)
spec.loader.exec_module(forecast)


def test_recent_average_uses_only_last_28_observed_days():
    assert forecast.baseline([1000] * 80 + [2] * 28, 'mean28', 14) == [2] * 14


def test_second_week_does_not_consume_unobserved_first_week_actuals():
    observed = [1000] * 50 + [1, 0, 2, 0, 3, 0, 4]
    assert forecast.baseline(observed, 'weekday7', 14) == observed[-7:] * 2


@pytest.mark.parametrize('method,values', [('mean28', [0] * 27 + [None]), ('weekday7', [0] * 6 + [None])])
def test_missing_is_not_treated_as_zero(method, values):
    with pytest.raises(ValueError):
        forecast.baseline(values, method, 7)


def test_daily_error_and_total_quantity_error_are_distinct():
    values = forecast.metrics([0, 2], [1, 1])
    assert values['daily_mae'] == 1
    assert values['total_abs_error'] == 0
    assert values['actual_total'] == values['predicted_total'] == 2


def test_selection_ignores_test_errors_even_if_they_favor_another_model():
    records = [{'split': split, 'method': method, 'horizon': 14,
                'metrics': {'total_abs_error': error}}
               for split, method, error in [('validation', 'mean28', 2),
                                            ('validation', 'weekday7', 3),
                                            ('validation', 'prophet', 1),
                                            ('test', 'mean28', 0),
                                            ('test', 'weekday7', 0),
                                            ('test', 'prophet', 99999)]]
    assert forecast.select_method(records, 14)[0] == 'prophet'
    altered = copy.deepcopy(records)
    for r in altered:
        if r['split'] == 'test':
            r['metrics']['total_abs_error'] *= -1000
    assert forecast.select_method(records, 14) == forecast.select_method(altered, 14)


def test_tie_prefers_the_fixed_simpler_baseline():
    records = [{'split': 'validation', 'method': method, 'horizon': 7,
                'metrics': {'total_abs_error': 0}} for method in forecast.METHODS]
    assert forecast.select_method(records, 7)[0] == 'mean28'


def test_all_validation_targets_precede_all_test_targets():
    assert max(c + max(forecast.HORIZONS) for c in forecast.VALIDATION_CUTS) <= min(forecast.TEST_CUTS)
    assert max(c + max(forecast.HORIZONS) for c in forecast.TEST_CUTS) == 180
