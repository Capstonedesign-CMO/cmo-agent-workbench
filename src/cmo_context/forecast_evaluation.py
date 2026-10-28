"""Dependency-free forecast metrics shared by offline model comparisons.

Observed truth is never smoothed or corrected to match a model prediction.
Model training libraries are optional; checking metrics needs only Python.
"""
from math import isfinite, sqrt
from statistics import mean

TEST_CUTS = (138, 152, 166)


def errors(rows):
    if not rows:
        return None
    residuals, totals, covered = [], {}, []
    for row in rows:
        actual, predicted = row['actual'], row['prediction']
        if (type(actual) not in (int, float) or type(predicted) not in (int, float)
                or not isfinite(actual) or not isfinite(predicted) or actual < 0):
            raise ValueError('INVALID_FORECAST_OBSERVATION')
        residuals.append(predicted - actual)
        bucket = totals.setdefault((row['product_id'], row['cut']), [0., 0.])
        bucket[0] += actual
        bucket[1] += predicted
        low, high = row.get('lower'), row.get('upper')
        if low is not None and high is not None:
            if not isfinite(low) or not isfinite(high) or low > high:
                raise ValueError('INVALID_FORECAST_INTERVAL')
            covered.append(low <= actual <= high)
    volume = sum(v[0] for v in totals.values())
    absolute = sum(abs(e) for e in residuals)
    return {'n_product_days': len(rows), 'mae': mean(abs(e) for e in residuals),
            'rmse': sqrt(mean(e * e for e in residuals)),
            'wape': absolute / volume if volume > 0 else None,
            'mean_bias': mean(residuals),
            'period_total_mae': mean(abs(p - a) for a, p in totals.values()),
            'actual_total': volume,
            'coverage_80': mean(covered) if covered else None}
