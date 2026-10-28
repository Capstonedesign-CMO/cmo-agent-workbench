"""Local rolling-origin forecast comparison on a saved, real CMO snapshot.

No networking, LLM, NAVER calls, production DB access or application changes.
Run with .venv-forecast/bin/python; dependencies live outside production venv.
"""
import argparse
import base64
from collections import Counter
from datetime import date, datetime, timedelta
import hashlib
import html
import importlib.metadata
import io
import json
import logging
import math
import os
from pathlib import Path
import statistics
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
METHODS = ('mean28', 'weekday7', 'prophet')
LABELS = {'mean28': '최근 28일 평균', 'weekday7': '전주 같은 요일', 'prophet': 'Prophet'}
COLORS = {'mean28': '#59754c', 'weekday7': '#2679d9', 'prophet': '#a349bb'}
VALIDATION_CUTS = (90, 104, 118)
TEST_CUTS = (138, 152, 166)
HORIZONS = (7, 14)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_series(source):
    body = json.loads(source.read_text())
    assert body['source_mode'] in {'capture', 'mock'}, 'Explicit capture/mock provenance required'
    expected = [str(date.fromisoformat(body['collection_start']) + timedelta(days=n)) for n in range(180)]
    assert expected[-1] == body['sales_period_end']
    series, seen = [], set()
    for product in body['items']:
        pid = product['product_id']
        assert pid not in seen
        seen.add(pid)
        rows = product['weeks']  # Despite its historical name, current captureCatalog emits daily rows.
        assert [r['week'] for r in rows] == expected, 'Not 180 consecutive daily observations'
        values = [None if r['units'] is None else float(r['units']) for r in rows]
        assert all(v is None or math.isfinite(v) and v >= 0 and v.is_integer() for v in values)
        series.append({'product_id': pid, 'name': product['name'], 'dates': expected, 'values': values})
    assert series, 'At least one product is required'
    return body, series


def baseline(values, method, horizon):
    if method == 'mean28':
        window = values[-28:]
        if len(window) != 28 or any(v is None for v in window):
            raise ValueError('Mean baseline needs 28 fully observed days')
        return [sum(window) / 28] * horizon
    if method == 'weekday7':
        window = values[-7:]
        if len(window) != 7 or any(v is None for v in window):
            raise ValueError('Weekday baseline needs seven fully observed days')
        # Forecasts 8..14 repeat the last observed week; never consume future actuals.
        return [window[i % 7] for i in range(horizon)]
    raise ValueError(method)


def metrics(actual, predicted):
    assert len(actual) == len(predicted) > 0
    assert all(v is not None and math.isfinite(v) for v in actual + predicted)
    err = [p - y for y, p in zip(actual, predicted)]
    return {'daily_mae': statistics.mean(abs(e) for e in err),
            'daily_rmse': math.sqrt(statistics.mean(e * e for e in err)),
            'total_abs_error': abs(sum(err)), 'total_bias': sum(err),
            'actual_total': sum(actual), 'predicted_total': sum(predicted)}


def select_method(records, horizon):
    scores = {m: statistics.mean(r['metrics']['total_abs_error'] for r in records
                               if r['split'] == 'validation' and r['horizon'] == horizon and r['method'] == m)
              for m in METHODS}
    best = min(scores.values())
    # Fixed complexity preference for numerical ties; never inspect holdout errors.
    winner = next(m for m in METHODS if math.isclose(scores[m], best, abs_tol=1e-8, rel_tol=1e-8))
    return winner, scores


def summarize(records):
    return {m: {'period_mae': statistics.mean(r['metrics']['total_abs_error'] for r in records if r['method'] == m),
                'daily_mae': statistics.mean(r['metrics']['daily_mae'] for r in records if r['method'] == m),
                'mean_runtime_ms': statistics.mean(r['fit_predict_ms'] for r in records if r['method'] == m)}
            for m in METHODS}


def run(source, output, reference_path=None):
    import numpy as np
    import pandas as pd
    from prophet import Prophet

    logging.getLogger('cmdstanpy').setLevel(logging.WARNING)
    logging.getLogger('prophet').setLevel(logging.WARNING)
    body, series = load_series(source)
    output.mkdir(parents=True, exist_ok=True)
    audit = []
    if reference_path is not None:
        reference = json.loads(reference_path.read_text())
        matching = next(s for s in series if s['product_id'] == reference['product_id'])
        assert reference['snapshot_id'] == body['snapshot_id']
        ref_values = [None if r['initial_quantity'] is None else float(r['initial_quantity']) for r in reference['order_daily']]
        assert matching['values'] == ref_values
        audit.append('Independent same-snapshot daily observations match')
    else:
        audit.append('Independent observation export not supplied')
    assert max(c + 14 for c in VALIDATION_CUTS) <= min(TEST_CUTS)
    assert all(c + 14 <= len(series[0]['dates']) for c in VALIDATION_CUTS + TEST_CUTS)
    started = time.perf_counter()
    results, all_records, failures = [], [], []
    for index, product in enumerate(sorted(series, key=lambda p: p['product_id'])):
        pid, values, dates = product['product_id'], product['values'], product['dates']
        if any(y is None for y in values):
            failures.append({'product_id': pid, 'reason': 'incomplete daily coverage; not zero-filled'})
            continue
        records = []
        for split, cutoffs in (('validation', VALIDATION_CUTS), ('test', TEST_CUTS)):
            for cut in cutoffs:
                train, future = values[:cut], dates[cut:cut + 14]
                assert dates[cut - 1] < future[0]
                for method in METHODS:
                    before = time.perf_counter()
                    clipped = 0
                    if method == 'prophet':
                        model = Prophet(growth='linear', weekly_seasonality=3, yearly_seasonality=False,
                                        daily_seasonality=False, changepoint_prior_scale=0.05,
                                        seasonality_prior_scale=10.0, uncertainty_samples=0)
                        # Both dates and y supplied to fit stop strictly before this forecast origin.
                        model.fit(pd.DataFrame({'ds': dates[:cut], 'y': train}), seed=42)
                        original = model.predict(pd.DataFrame({'ds': future}))['yhat'].to_numpy()
                        assert np.isfinite(original).all()
                        clipped = int((original < 0).sum())
                        predicted = np.maximum(original, 0.0).tolist()
                    else:
                        predicted = baseline(train, method, 14)
                    elapsed_ms = (time.perf_counter() - before) * 1000
                    for horizon in HORIZONS:
                        actual = values[cut:cut + horizon]
                        record = {'product_id': pid, 'method': method, 'split': split,
                                  'horizon': horizon, 'training_days': cut,
                                  'train_end': dates[cut - 1], 'forecast_start': dates[cut],
                                  'forecast_end': dates[cut + horizon - 1],
                                  'dates': future[:horizon], 'actual': actual,
                                  'predicted': predicted[:horizon], 'fit_predict_ms': elapsed_ms,
                                  'negative_predictions_clipped_in_14d': clipped,
                                  'metrics': metrics(actual, predicted[:horizon])}
                        records.append(record)
        observation_days = sum(v > 0 for v in values)
        before_test = values[:min(TEST_CUTS)]
        prefix_positive = sum(v > 0 for v in before_test)
        group = 'no_sales_before_test' if prefix_positive == 0 else 'sparse' if prefix_positive < 14 else 'more_observed'
        choices = {}
        for horizon in HORIZONS:
            chosen, val_scores = select_method(records, horizon)
            tests = [r for r in records if r['split'] == 'test' and r['horizon'] == horizon]
            val = [r for r in records if r['split'] == 'validation' and r['horizon'] == horizon]
            test_scores = summarize(tests)
            actual_on_val = sum(r['metrics']['actual_total'] for r in val if r['method'] == 'mean28')
            chosen_test = test_scores[chosen]['period_mae']
            minimum_test = min(s['period_mae'] for s in test_scores.values())
            sorted_scores = sorted(val_scores.values())
            margin = sorted_scores[1] - sorted_scores[0]
            choices[str(horizon)] = {'selected_on_validation': chosen, 'validation_period_mae': val_scores,
                'validation_actual_units': actual_on_val, 'validation_margin_units': margin,
                'test': test_scores, 'selected_test_period_mae': chosen_test,
                'selected_is_test_best_or_tied': math.isclose(chosen_test, minimum_test, abs_tol=1e-8),
                'test_winners_retrospective_only': [m for m in METHODS if math.isclose(test_scores[m]['period_mae'], minimum_test, abs_tol=1e-8)],
                'needs_more_evidence': prefix_positive < 14 or actual_on_val == 0 or margin < 0.1,
                'holdout_period_count': len(TEST_CUTS)}
        result = {**product, 'units_180d': sum(values), 'positive_days_180d': observation_days,
                  'max_daily_quantity': max(values), 'zero_day_percent': 100 * (180 - observation_days) / 180,
                  'positive_days_before_test': prefix_positive, 'group_before_test': group,
                  'choices': choices}
        results.append(result)
        all_records.extend(records)
        print(json.dumps({'completed': index + 1, 'total': len(series), 'product_id': pid,
                          'chosen_14d': choices['14']['selected_on_validation']}, ensure_ascii=False), flush=True)

    aggregates = {}
    for horizon in HORIZONS:
        aggregates[str(horizon)] = {}
        for label, group in [('all_52', results), ('sales_observed_180d', [p for p in results if p['units_180d'] > 0]),
                             ('sales_observed_before_test', [p for p in results if p['positive_days_before_test'] > 0]),
                             ('more_observed', [p for p in results if p['group_before_test'] == 'more_observed']),
                             ('sparse', [p for p in results if p['group_before_test'] == 'sparse'])]:
            ids = {p['product_id'] for p in group}
            tests = [r for r in all_records if r['product_id'] in ids and r['split'] == 'test' and r['horizon'] == horizon]
            if not tests:
                continue
            chosen_records = [r for r in tests if r['method'] == next(p for p in group if p['product_id'] == r['product_id'])['choices'][str(horizon)]['selected_on_validation']]
            aggregates[str(horizon)][label] = {'products': len(group), 'forecast_windows': len(chosen_records),
                'methods': summarize(tests), 'selected_pipeline_period_mae': statistics.mean(r['metrics']['total_abs_error'] for r in chosen_records),
                'selected_pipeline_daily_mae': statistics.mean(r['metrics']['daily_mae'] for r in chosen_records),
                'selected_method_counts': dict(Counter(p['choices'][str(horizon)]['selected_on_validation'] for p in group)),
                'selection_reconfirmed_count': sum(p['choices'][str(horizon)]['selected_is_test_best_or_tied'] for p in group)}
    for r in all_records:
        assert r['train_end'] < r['forecast_start'] <= r['forecast_end']
        assert all(v >= 0 and math.isfinite(v) for v in r['predicted'])
    audit.extend(['모든 학습일이 예측 시작일보다 이전', '검증 기간과 최종 시험 기간 겹침 없음', '선택 함수는 validation 오차만 참조',
                  '14일 전주 방식은 마지막 관측 주간을 반복하며 미래 실적 미사용', '모든 예측은 유한·비음수, 결측을 0으로 대체하지 않음'])
    metadata = {'created_at': datetime.now().astimezone().isoformat(), 'source': str(source.relative_to(ROOT)),
                'source_sha256': sha(source), 'snapshot_id': body['snapshot_id'], 'store_id': body['store_id'],
                'execution_script_sha256': sha(Path(__file__)),
                'source_start': body['collection_start'], 'source_end': body['sales_period_end'],
                'source_mode': 'capture', 'target': 'initial_quantity / 최초 주문 수량; 관측 판매수량이며 잠재 수요 아님',
                'independent_check': {'source': str(independent.relative_to(ROOT)), 'sha256': sha(independent), 'product_id': matching['product_id'], 'days': 180},
                'packages': {m: importlib.metadata.version(m) for m in ('prophet', 'cmdstanpy', 'pandas', 'numpy')},
                'python': sys.version, 'seed': 42, 'validation_cut_indices': VALIDATION_CUTS,
                'test_cut_indices': TEST_CUTS, 'horizons': HORIZONS,
                'selection_metric': 'validation MAE of 7/14-day total ordered quantity; simpler method wins numerical ties',
                'test_period': [series[0]['dates'][min(TEST_CUTS)], series[0]['dates'][-1]],
                'prophet': {'growth': 'linear', 'weekly_fourier_order': 3, 'yearly_seasonality': False,
                            'daily_seasonality': False, 'holidays': None, 'external_regressors': None,
                            'changepoint_prior_scale': 0.05, 'seasonality_prior_scale': 10,
                            'uncertainty_samples': 0, 'negative_prediction': 'clip to zero; do not round'},
                'timing': 'per-cut fit+14-day prediction; shared 7/14 outputs reuse same fit, no cold import/data download included',
                'elapsed_seconds': time.perf_counter() - started,
                'prophet_fit_count': sum(1 for r in all_records if r['method'] == 'prophet' and r['horizon'] == 14),
                'prediction_windows': len(all_records), 'llm_calls': 0, 'naver_api_calls': 0,
                'all_zero_products': sum(p['units_180d'] == 0 for p in results),
                'negative_prediction_count_14d_all_fits': sum(r['negative_predictions_clipped_in_14d'] for r in all_records if r['method'] == 'prophet' and r['horizon'] == 14),
                'excluded': failures, 'audit_checks': audit}
    report = {'metadata': metadata, 'aggregates': aggregates, 'products': results, 'records': all_records}
    (output / 'results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps({'stage': 'complete', 'seconds': metadata['elapsed_seconds'],
                      'aggregate_14d': aggregates['14']['sales_observed_before_test']}, ensure_ascii=False), flush=True)
    return report


def render(report, output):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    import numpy as np
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 10,
                         'axes.spines.top': False, 'axes.spines.right': False, 'axes.grid': True,
                         'grid.alpha': 0.15, 'savefig.facecolor': '#fafbf5', 'figure.facecolor': '#fafbf5',
                         'axes.facecolor': '#fafbf5', 'svg.fonttype': 'none'})
    charts = {}
    chart_dir = output / 'charts'
    chart_dir.mkdir(exist_ok=True)
    for product in report['products']:
        fig, axes = plt.subplots(2, 1, figsize=(10.5, 5.6), gridspec_kw={'height_ratios': [1, 1.1]}, layout='constrained')
        pid = product['product_id']
        x = np.arange(180)
        axes[0].plot(x, product['values'], c='#193127', linewidth=1, label='Observed ordered quantity')
        axes[0].axvspan(138, 179, alpha=.12, color='#94ce45', label='Held-out test period')
        axes[0].set(xlabel='Days since ' + product['dates'][0], ylabel='Units/day', title='Product ' + pid + ' | 180 observed days')
        axes[0].legend(frameon=False, fontsize=8, loc='upper right')
        axes[0].set_ylim(bottom=0)
        dates = product['dates'][138:]
        axes[1].plot(range(42), product['values'][138:], color='#193127', linewidth=1.8, marker='o', markersize=3, label='Actual')
        for method in METHODS:
            rows = sorted((r for r in report['records'] if r['product_id'] == pid and r['split'] == 'test' and r['horizon'] == 14 and r['method'] == method), key=lambda r: r['forecast_start'])
            pred = [v for r in rows for v in r['predicted']]
            axes[1].plot(range(42), pred, c=COLORS[method], linewidth=1.4, label={'mean28':'Recent 28d mean','weekday7':'Last observed week','prophet':'Prophet'}[method])
        for boundary in (14, 28):
            axes[1].axvline(boundary - .5, linestyle='--', color='#899588', linewidth=.7)
        axes[1].set_xticks([0, 7, 14, 21, 28, 35, 41], [dates[i][5:] for i in (0, 7, 14, 21, 28, 35, 41)])
        axes[1].set(xlabel='Test dates | dashed boundaries = model refit', ylabel='Units/day', title='Three unseen 14-day windows')
        axes[1].legend(frameon=False, fontsize=8, ncol=4, loc='upper right')
        axes[1].set_ylim(bottom=0)
        buf = io.BytesIO()
        fig.savefig(buf, format='png', dpi=120)
        (chart_dir / (pid + '.png')).write_bytes(buf.getvalue())
        charts[pid] = 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode()
        plt.close(fig)

    clean_products = [{k: v for k, v in p.items() if k not in ('values', 'dates')} for p in report['products']]
    interactive = {'metadata': report['metadata'], 'aggregates': report['aggregates'],
                   'products': clean_products, 'charts': charts, 'labels': LABELS}
    payload = json.dumps(interactive, ensure_ascii=False).replace('</', '<\\/')
    page = r'''<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>크모 · 상품 판매 예측 비교</title><style>
*{box-sizing:border-box}body{margin:0;background:#f7f8ef;color:#183026;font-family:Pretendard,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo",sans-serif;line-height:1.6}main{max-width:1220px;margin:auto;padding:40px 30px 80px}header{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #193127;padding-bottom:18px}.logo{font-size:32px;letter-spacing:-2px;color:#3478f6;font-weight:900}h1{font-size:clamp(32px,4.6vw,54px);letter-spacing:-2px;line-height:1.25;margin:40px 0 14px}h2{font-size:27px;letter-spacing:-1px;margin:38px 0 14px}p{margin:10px 0}small,.muted{color:#657466}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:18px;margin:25px 0 35px}.kpi{border-top:2px solid #899982;padding-top:12px}.kpi strong{font-size:29px;display:block}.highlight{background:#acF137;padding:2px 5px}.lead{font-size:19px;max-width:1000px}.note{background:#e9efdd;padding:18px 22px;border-radius:10px}select,input,button{font:inherit;padding:9px 12px;border:1px solid #bec8b6;border-radius:7px;background:white;color:inherit}select,input{max-width:100%}.controls{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin:16px 0}table{width:100%;border-collapse:collapse;background:#ffffff70}th,td{text-align:left;padding:12px;border-bottom:1px solid #d1d9c9;vertical-align:top}th{font-size:13px;color:#53644f}td.num{text-align:right;font-variant-numeric:tabular-nums}.scroll{overflow:auto}.tag{font-size:12px;background:#e7eddf;padding:3px 7px;border-radius:5px;white-space:nowrap}.good{background:#c6f78a}.warn{background:#f6e5c0}.bar{height:12px;background:#e1e6db;border-radius:3px;min-width:100px}.bar span{display:block;height:100%;background:#3478f6;border-radius:3px}.plot{width:100%;height:auto;border:1px solid #d1d9c9;margin-top:18px}details{border-bottom:1px solid #c8d3c0;padding:15px 0}summary{cursor:pointer;font-weight:700}code{font-size:12px;overflow-wrap:anywhere}a{color:#2679d9}.columns{display:grid;grid-template-columns:1fr 1fr;gap:25px}.table-row{cursor:pointer}.table-row:hover{background:#e8efdb}.small{font-size:13px}#detail{scroll-margin-top:15px}.foot{font-size:13px;color:#657466;margin-top:32px}ol{padding-left:22px}@media(max-width:740px){main{padding:22px 16px}.kpis{grid-template-columns:1fr 1fr}.columns{grid-template-columns:1fr}th,td{padding:9px}h2{font-size:23px}}@media print{main{padding:15px}.controls{display:none}h2{break-after:avoid}.scroll{overflow:visible}table{font-size:11px}details{display:block}.plot{break-inside:avoid}}
</style><main><header><b class="logo">CMO</b><span>실제 상품 · 과거 시점 예측 실험</span></header>
<h1>상품별 판매 예측 비교</h1><p class="lead" id="lead"></p><p class="muted" id="source"></p>
<div class="kpis" id="kpis"></div><h2>이번 실험의 판단</h2><div id="findings" class="note"></div>
<div class="note"><b>방법을 고른 자료와 성능을 확인한 자료를 나눴어요.</b><br>앞선 세 구간에서 방법을 선택하고, 마지막 42일의 세 구간에서 다시 확인했습니다. 마지막 구간의 정답을 보고 방법을 고르지 않았습니다. 상품명·소재·광고 효과를 해석하는 실험이 아니라, 기록된 주문 수량을 예측하는 실험입니다.</div>
<h2>방법별 예측 오차</h2><p>값이 작을수록 실제 주문 수량에 가깝습니다. <b>기간 합계 오차</b>는 “다음 7일·14일에 총 몇 개 주문될까”의 오차이고, <b>일별 오차</b>는 날짜별 차이의 평균입니다.</p>
<div class="controls"><label>예측 기간 <select id="horizon"><option value="14">다음 14일</option><option value="7">다음 7일</option></select></label><label>비교 대상 <select id="cohort"><option value="sales_observed_before_test">시험 전 주문이 관측된 상품</option><option value="all_52">전체 52개 상품</option><option value="more_observed">시험 전 주문 관측일 14일 이상</option><option value="sparse">시험 전 주문 관측일 1~13일</option></select></label></div>
<p id="cohortnote" class="muted"></p><div class="scroll"><table><thead><tr><th>방법</th><th>기간 합계 평균 오차 · 개</th><th>일별 평균 오차 · 개/일</th><th>학습+14일 예측 평균 · ms</th><th>기간 오차 비교</th></tr></thead><tbody id="summary"></tbody></table></div><p class="small muted" id="selectionnote"></p>
<h2>어떤 상품에 어떤 방법을 쓸까</h2><p>‘검증에서 선택’은 시험 전 선택입니다. ‘시험에서 최저’는 이후 실제 결과로 돌아본 값이며, 다음에도 같은 결과를 보장하지 않습니다. <b>주문이 드물거나 검증 오차 차이가 0.1개 미만이면 추가 확인으로 표시</b>했습니다. 이 구분 기준은 이번 실험용입니다.</p>
<div class="controls"><input id="search" type="search" placeholder="상품명 또는 상품 ID 검색" aria-label="상품 검색"><label><input id="activeonly" type="checkbox" checked> 주문 관측 상품만</label><label>정렬 <select id="sort"><option value="units">180일 주문 수량</option><option value="error">선택 방법 시험 오차</option><option value="method">선택 방법</option></select></label></div><div class="scroll"><table><thead><tr><th>상품</th><th>180일 수량 / 주문일</th><th>검증에서 선택</th><th>선택 방법 시험 오차 · 개</th><th>시험에서 최저</th><th>판단 상태</th></tr></thead><tbody id="products"></tbody></table></div><p class="small muted">행을 누르면 해당 상품의 실제 주문과 세 방법의 예측을 확인할 수 있습니다. 주문 0개는 이 자료에서 관측된 주문이 없다는 뜻이며, 상품 가치·장래 수요가 없다는 뜻이 아닙니다.</p>
<section id="detail"><h2 id="producttitle"></h2><p class="muted" id="productmeta"></p><p class="note" id="productinterpretation"></p><div class="scroll"><table><thead><tr><th>방법</th><th>앞선 검증 구간 합계 오차</th><th>마지막 시험 구간 합계 오차</th><th>시험 일별 오차</th></tr></thead><tbody id="detailtable"></tbody></table></div><img class="plot" id="plot" alt="선택한 상품의 실제 일별 주문과 세 방법의 예측 비교"></section>
<h2>실험 설계와 적용 범위</h2><div class="columns"><div><b>입력과 비교 방법</b><ol><li>같은 수집본의 상품별 180일 최초 주문 수량 사용. 결측을 0으로 채우지 않음.</li><li>최근 평균: 직전 28일 평균을 미래 날짜에 반복.</li><li>전주 같은 요일: 직전 7일을 반복. 2주차에도 예측 시점에 알고 있던 주간 값만 사용.</li><li>Prophet: 추세+주간 주기, 기본 정규화 설정. 연간·일중 주기·휴일·광고 등 외부 변수 제외.</li><li>음수 Prophet 예측은 0으로 제한. 수량은 기대값으로 소수 유지. 신뢰구간은 이번 비교에 포함하지 않음.</li></ol></div><div><b>검증과 한계</b><ol><li>90·104·118일 학습 후 다음 7·14일로 방법 선택. 동률이면 최근 평균 → 전주 → Prophet 순.</li><li>138·152·166일 학습 후 다음 7·14일로 선택 방법 확인. 이후 학습은 그때까지 관측된 실적만 추가.</li><li>목표 지표는 기간 합계 오차. 날짜별 오차에서는 순위가 달라질 수 있음.</li><li>단일 스토어·세 검증 구간·세 시험 구간. 통계적 우월성이나 매출 개선을 검증한 결과가 아님.</li><li>품절·판매 중지·등록 전 기간·가격·행사·한 번의 대량 주문을 분리하지 않음. 예측과 원인 판단은 별도.</li></ol></div></div>
<details><summary>재현 정보·정의 확인</summary><pre id="repro" style="white-space:pre-wrap;font-size:12px"></pre></details>
<details><summary>공식 문서</summary><p><a href="https://facebook.github.io/prophet/docs/diagnostics.html">Prophet · 과거 시점 교차 검증</a><br><a href="https://facebook.github.io/prophet/docs/seasonality%2C_holiday_effects%2C_and_regressors.html">Prophet · 주기·휴일·외부 변수</a></p></details>
<p class="foot">로컬 계산으로 수행 · LLM 호출 0회 · 네이버 API 새 호출 0회 · 실제 스토어 변경 없음. 계산 시간은 이 컴퓨터에서 측정한 값이며 사용자 화면 전체 대기 시간이 아닙니다.</p></main>
<script id="data" type="application/json">__PAYLOAD__</script><script>
const D=JSON.parse(document.getElementById('data').textContent),labels=D.labels,$=s=>document.getElementById(s),fmt=(n,d=3)=>Number(n).toLocaleString('ko-KR',{maximumFractionDigits:d,minimumFractionDigits:d}),esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));let selected=D.products.filter(p=>p.units_180d>0).sort((a,b)=>b.units_180d-a.units_180d)[0].product_id;
$('source').textContent=`수집본 ${D.metadata.source_start} ~ ${D.metadata.source_end} · ${D.metadata.snapshot_id} · 새로 수집한 자료가 아닌 저장된 실제 수집본`;
$('lead').textContent=`실제 상품 ${D.products.length}개를 최근 평균·전주 같은 요일·Prophet으로 예측했습니다. 주문이 없는 ${D.metadata.all_zero_products}개를 포함한 결과와 주문이 관측된 상품의 결과를 함께 확인할 수 있습니다.`;
$('kpis').innerHTML=[['비교 상품',D.products.length+'개'],['상품별 자료','180일'],['Prophet 학습',D.metadata.prophet_fit_count+'회'],['실험 계산',fmt(D.metadata.elapsed_seconds,1)+'초']].map(([a,b])=>`<div class="kpi">${a}<strong>${b}</strong></div>`).join('');
$('findings').innerHTML=(()=>{const g=D.aggregates['14'].sales_observed_before_test,a=g.methods.mean28.period_mae,p=g.methods.prophet.period_mae,mix=g.selected_pipeline_period_mae,improvement=100*(a-p)/a,delta=100*(mix-a)/a;return `<b>기본 방법은 최근 평균을 유지하고, Prophet은 상품·예측 기간별로 추가 검증하는 편이 적합합니다.</b><ul><li>시험 전 주문 관측 상품 ${g.products}개에서 14일 합계 오차는 최근 평균 ${fmt(a)}개, Prophet ${fmt(p)}개. 차이는 ${fmt(improvement,1)}%이며 통계적 우월성을 입증한 결과는 아닙니다.</li><li>같은 대상의 일별 오차는 최근 평균 ${fmt(g.methods.mean28.daily_mae)}개/일, Prophet ${fmt(g.methods.prophet.daily_mae)}개/일. 무엇을 평가하느냐에 따라 순위가 다릅니다.</li><li>상품별로 검증 최저 방법을 고른 방식은 ${fmt(mix)}개로, 평균 하나를 쓴 것보다 오차가 ${fmt(delta,1)}% 커졌습니다. 세 검증 구간만으로 선택한 방법이 유지되지 않는 상품이 많았습니다.</li><li>Prophet 전체 ${D.metadata.prophet_fit_count*14}개 예측 중 ${D.metadata.negative_prediction_count_14d_all_fits}개는 음수여서 0으로 제한했습니다. 주문이 드문 상품에 모델을 일괄 적용하기 어려운 지점입니다.</li></ul>`})();
function renderSummary(){const h=$('horizon').value,g=D.aggregates[h][$('cohort').value],mx=Math.max(...Object.values(g.methods).map(x=>x.period_mae),.001);$('cohortnote').textContent=`상품 ${g.products}개 × 시험 시점 3개 = ${g.forecast_windows}개 기간 예측. 방법 선택에는 앞선 검증 구간만 사용했습니다.`;$('summary').innerHTML=Object.entries(g.methods).map(([m,s])=>`<tr><td><b>${labels[m]}</b></td><td class="num">${fmt(s.period_mae)}</td><td class="num">${fmt(s.daily_mae)}</td><td class="num">${fmt(s.mean_runtime_ms,2)}</td><td><div class="bar"><span style="width:${100*s.period_mae/mx}%;background:${{'mean28':'#59754c','weekday7':'#2679d9','prophet':'#a349bb'}[m]}"></span></div></td></tr>`).join('');$('selectionnote').textContent=`상품별 검증 선택을 조합한 시험 합계 오차: ${fmt(g.selected_pipeline_period_mae)}개. 선택한 방법이 시험에서도 최저 또는 동률인 상품: ${g.selection_reconfirmed_count}/${g.products}개. 계산 시간은 같은 14일 예측을 7일 비교에도 재사용한 값이며 수입·설치·자료 읽기 시간 제외.`;}
function renderProducts(){const h=$('horizon').value,q=$('search').value.trim().toLowerCase();let ps=D.products.filter(p=>(!$('activeonly').checked||p.units_180d>0)&&(!q||(p.name+' '+p.product_id).toLowerCase().includes(q)));ps.sort((a,b)=>$('sort').value==='error'?b.choices[h].selected_test_period_mae-a.choices[h].selected_test_period_mae:$('sort').value==='method'?a.choices[h].selected_on_validation.localeCompare(b.choices[h].selected_on_validation):b.units_180d-a.units_180d);$('products').innerHTML=ps.map(p=>{const c=p.choices[h],empty=p.units_180d===0;return `<tr class="table-row" data-id="${p.product_id}"><td><b>${esc(p.name)}</b><br><small>${p.product_id}</small></td><td class="num">${fmt(p.units_180d,0)} / ${p.positive_days_180d}일</td><td>${empty?'패턴 판단 보류':labels[c.selected_on_validation]}</td><td class="num">${fmt(c.selected_test_period_mae)}</td><td>${c.test_winners_retrospective_only.map(m=>labels[m]).join(' · ')}</td><td><span class="tag ${empty||c.needs_more_evidence||!c.selected_is_test_best_or_tied?'warn':'good'}">${empty?'주문 관측 없음':c.needs_more_evidence?'추가 확인':c.selected_is_test_best_or_tied?'이번 시험 일치':'선택 재검토'}</span></td></tr>`}).join('');$('products').querySelectorAll('[data-id]').forEach(row=>row.onclick=()=>{selected=row.dataset.id;renderDetail();$('detail').scrollIntoView({behavior:'smooth'});});}
function renderDetail(){const p=D.products.find(p=>p.product_id===selected),h=$('horizon').value,c=p.choices[h];$('producttitle').textContent=p.name;$('productmeta').textContent=`상품 ${p.product_id} · 180일 주문 ${p.units_180d}개 · 주문 발생 ${p.positive_days_180d}일 · 0인 날짜 ${fmt(p.zero_day_percent,1)}% · 하루 최대 ${p.max_daily_quantity}개`;$('productinterpretation').textContent=p.units_180d===0?'이 수집본에는 주문 기록이 없습니다. 세 방법의 0 예측이 맞아도 상품 수요를 잘 이해했다고 볼 수 없어, 방법 추천은 보류합니다.':`앞선 세 검증 구간에서는 ${labels[c.selected_on_validation]}의 ${h}일 합계 오차가 가장 작았습니다. 마지막 시험 구간의 평균 합계 오차는 ${fmt(c.selected_test_period_mae)}개입니다. ${c.selected_is_test_best_or_tied?'같은 방법이 시험에서도 최저 또는 동률이었습니다.':'시험에서 최저인 방법은 달랐습니다. 바로 고정 채택하기보다 기간을 늘려 다시 확인할 상품입니다.'} ${c.needs_more_evidence?'주문 관측일·검증 표본·오차 차이가 작아 현재 선택의 근거가 약합니다.':''}`;$('detailtable').innerHTML=Object.keys(labels).map(m=>`<tr><td>${labels[m]} ${m===c.selected_on_validation?'<span class="tag good">검증 선택</span>':''}</td><td class="num">${fmt(c.validation_period_mae[m])}</td><td class="num">${fmt(c.test[m].period_mae)}</td><td class="num">${fmt(c.test[m].daily_mae)}</td></tr>`).join('');$('plot').src=D.charts[selected];}
for(const id of ['horizon','cohort'])$(id).onchange=()=>{renderSummary();renderProducts();renderDetail();};for(const id of ['search','activeonly','sort'])$(id).oninput=renderProducts;$('repro').textContent=JSON.stringify(D.metadata,null,2);renderSummary();renderProducts();renderDetail();
</script></html>'''
    (output / 'report.html').write_text(page.replace('__PAYLOAD__', payload))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path)
    parser.add_argument('--output', type=Path, default=ROOT / 'output/forecast/20261027')
    parser.add_argument('--render-only', action='store_true')
    parser.add_argument('--reference-observations', type=Path)
    args = parser.parse_args()
    if not args.render_only and args.source is None:
        parser.error('--source is required for a new comparison')
    os.environ.setdefault('MPLCONFIGDIR', str(ROOT / 'tmp/forecast-matplotlib'))
    os.environ.setdefault('TMPDIR', tempfile.gettempdir())
    report = json.loads((args.output / 'results.json').read_text()) if args.render_only else run(args.source, args.output, args.reference_observations)
    render(report, args.output)
    print('REPORT', args.output / 'report.html')
