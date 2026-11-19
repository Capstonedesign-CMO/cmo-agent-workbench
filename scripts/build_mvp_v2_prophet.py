"""Fit the measured weekly-simple setting on the exact published snapshot.

No credentials, external model calls or store writes. Both windows use only
their preceding history. Missing dates stay missing, and observed spikes stay.
"""
import argparse
import hashlib
import json
import logging
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

METHOD = 'prophet_weekly_simple'
SCHEMA = 'cmo.prophet-weekly-simple.v1'
SETTINGS = dict(weekly_seasonality=1, yearly_seasonality=False,
                daily_seasonality=False, seasonality_prior_scale=1,
                interval_width=.8, uncertainty_samples=200)


def checked_series(rows):
    import math
    result = []
    for row in rows:
        value = row.get('initial_quantity')
        if row.get('status') != 'complete' or value is None or value == '':
            raise ValueError('incomplete_history')
        value = float(value)
        if not math.isfinite(value) or value < 0:
            raise ValueError('invalid_quantity')
        day = date.fromisoformat(row['date'])
        result.append([day.isoformat(), value])
    result.sort()
    if any(date.fromisoformat(b[0])-date.fromisoformat(a[0]) != timedelta(days=1)
           for a, b in zip(result, result[1:])):
        raise ValueError('missing_or_duplicate_dates')
    return result


def fit_window(series, start, actuals=None):
    import numpy as np
    import pandas as pd
    from prophet import Prophet
    training = [r for r in series if r[0] < start]
    if len(training) < 42 or not any(r[1] > 0 for r in training):
        raise ValueError('insufficient_training_orders')
    days = [(date.fromisoformat(start)+timedelta(days=i)).isoformat() for i in range(14)]
    model = Prophet(**SETTINGS)
    np.random.seed(42)
    with tempfile.TemporaryDirectory(prefix='cmo-mvp-prophet-') as tmp:
        model.fit(pd.DataFrame(training, columns=['ds', 'y']), seed=42, output_dir=tmp)
        values = model.predict(pd.DataFrame({'ds': pd.to_datetime(days)}))
    points = []
    for day, (_, row) in zip(days, values.iterrows()):
        point = dict(date=day, prediction=max(0., float(row.yhat)),
                     lower=max(0., float(row.yhat_lower)), upper=max(0., float(row.yhat_upper)))
        if actuals is not None:
            point['actual'] = actuals[day]
        points.append(point)
    result = dict(training_start=training[0][0], training_end=training[-1][0],
                  start=days[0], end=days[-1], points=points,
                  expected_total=sum(p['prediction'] for p in points))
    if actuals is not None:
        result['actual_total'] = sum(p['actual'] for p in points)
    return result


def build(source):
    logging.getLogger('cmdstanpy').setLevel(logging.ERROR)
    logging.getLogger('prophet').setLevel(logging.ERROR)
    generated = datetime.now(timezone.utc).isoformat()
    end = date.fromisoformat(source['source_end'])
    records = []
    for row in source['records']:
        result = dict(schema=SCHEMA, method=METHOD, snapshot_id=source['snapshot_id'],
                      product_id=str(row['product_id']), source_end=end.isoformat(),
                      generated_at=generated, settings=SETTINGS, status='unavailable')
        try:
            series = checked_series(row['daily'])
            result['source_series'] = series
            if len(series) < 56 or series[-1][0] != end.isoformat():
                raise ValueError('incomplete_history')
            result['retrospective'] = fit_window(series, (end-timedelta(days=13)).isoformat(), dict(series))
            result['future'] = fit_window(series, (end+timedelta(days=1)).isoformat())
            result['status'] = 'ready'
        except ValueError as exc:
            result['reason'] = str(exc)
        records.append(result)
        print(json.dumps({'progress': len(records), 'products': len(source['records']), 'status': result['status']}), flush=True)
    return dict(schema=SCHEMA, method=METHOD, snapshot_id=source['snapshot_id'],
                source_end=source['source_end'], generated_at=generated, records=records,
                input_sha256=hashlib.sha256(json.dumps(source, sort_keys=True).encode()).hexdigest(),
                package_version=__import__('importlib.metadata', fromlist=['version']).version('prophet'))


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--input', type=Path, required=True)
    cli.add_argument('--output', type=Path, required=True)
    args = cli.parse_args()
    bundle = build(json.loads(args.input.read_text()))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(bundle, ensure_ascii=False, separators=(',', ':'), allow_nan=False))
    print(json.dumps({'ready': sum(r['status']=='ready' for r in bundle['records']), 'products': len(bundle['records'])}))
