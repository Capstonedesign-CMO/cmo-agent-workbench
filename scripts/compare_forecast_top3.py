"""Replay saved product Top3 and compare an explicit forecast-based review policy.

Read-only, local experiment. No production ranking, task, API or DB mutations.
Run node scripts/replay_product_top3.mjs first to verify the unmodified JS baseline.
"""
from datetime import date, datetime, timedelta
import base64
import hashlib
import html
import json
import math
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
LABELS = {'mean28': '최근 28일 평균', 'weekday7': '전주 같은 요일', 'prophet': 'Prophet'}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def qualify(row, multiplier=1):
    # Empirical average forecast error is a heuristic reference, NOT a confidence limit.
    return row['eligible_for_forecast_review'] and row['shortfall_units'] >= 1 and row['shortfall_units'] > multiplier * row['reference_error_units']


def order_candidates(rows, multiplier=1, error_guard=True):
    selected = [p for p in rows if (qualify(p, multiplier) if error_guard else p['eligible_for_forecast_review'] and p['shortfall_units'] >= 1)]
    return sorted(selected, key=lambda p: (-round(p['shortfall_units'], 9), -p['before_score'], p['product_id']))[:3]


def make_row(product, profile, records, start, end, method):
    pid = product['product_id']
    q = product['metrics']['paid_quantity']
    observations = [r for r in product['weeks'] if start <= r['week'] <= end]
    assert len(observations) == 28 and all(r['units'] is not None for r in observations)
    actual = sum(float(r['units']) for r in observations)
    assert math.isclose(actual, float(q['recent']))
    rows = sorted([r for r in records if r['product_id'] == pid and r['method'] == method
                   and r['split'] == 'test' and r['horizon'] == 14
                   and start <= r['forecast_start'] and r['forecast_end'] <= end],
                  key=lambda r: r['forecast_start'])
    assert len(rows) == 2
    expected_dates = [(date.fromisoformat(start) + timedelta(days=i)).isoformat() for i in range(28)]
    assert [day for r in rows for day in r['dates']] == expected_dates
    assert [float(r['units']) for r in observations] == [y for r in rows for y in r['actual']]
    assert all(r['train_end'] < r['forecast_start'] for r in rows)
    expected = sum(sum(r['predicted']) for r in rows)
    val = profile['choices']['14']['validation_period_mae'][method]
    reference = max(1.0, 2 * val)
    selection = product['selection']
    previous = float(q['previous']) if q['previous'] is not None else None
    eligible = (selection['eligible'] and product['sale_status'] == 'SALE'
                and q['status'] == 'complete' and previous is not None and previous >= 5
                and not selection['low_baseline'] and not selection['large_order'])
    before_start = [r['units'] for r in product['weeks'] if r['week'] < start]
    return {'product_id': pid, 'name': product['name'], 'before_score': product['score'],
            'previous_units': previous, 'actual_units': actual,
            'observed_change_percent': float(q['change_percent']) if q['change_percent'] is not None else None,
            'method': method, 'expected_units': expected,
            'shortfall_units': expected - actual, 'reference_error_units': reference,
            'validation_14d_period_mae': val,
            'shortfall_over_error_reference': (expected - actual) / reference,
            'eligible_for_forecast_review': eligible,
            'source_selection': selection, 'sale_status': product['sale_status'],
            'order_days_before_recent_period': sum(float(v) > 0 for v in before_start if v is not None),
            'order_days_180d': profile['positive_days_180d'], 'units_180d': profile['units_180d'],
            'payment_amount': product['metrics']['payment_amount'],
            'advertising_status': product['advertising_status'],
            'prediction_evidence': [{'train_end': r['train_end'], 'start': r['forecast_start'],
                                     'end': r['forecast_end'], 'expected': sum(r['predicted']),
                                     'actual': sum(r['actual'])} for r in rows]}


def run():
    source = ROOT / 'var/deploy/product-identity-multi-20261012/catalog.json'
    forecasts = ROOT / 'output/forecast/20261027/results.json'
    baseline_path = ROOT / 'tmp/forecast-top3/baseline.json'
    catalog, predictions, baseline = [json.loads(p.read_text()) for p in (source, forecasts, baseline_path)]
    assert digest(source) == baseline['source_sha256'] == predictions['metadata']['source_sha256']
    assert catalog['snapshot_id'] == predictions['metadata']['snapshot_id']
    assert not catalog['planning']['settings']['profile']['focus_product_ids'], 'Focused products need a separate precedence rule'
    assert catalog['planning']['settings']['selection']['minimum_previous_quantity'] == 5
    assert catalog['planning']['settings']['selection']['suppress_large_order_decline']
    start, end = catalog['recent']['start'], catalog['recent']['end']
    profiles = {p['product_id']: p for p in predictions['products']}
    rows, prophet_rows = [], []
    for product in catalog['items']:
        profile = profiles[product['product_id']]
        # Choice was locked using earlier validation data, not by hindsight on this period.
        selected = profile['choices']['14']['selected_on_validation']
        row = make_row(product, profile, predictions['records'], start, end, selected)
        rows.append(row)
        prophet_rows.append(make_row(product, profile, predictions['records'], start, end, 'prophet'))
    before_ids = [p['product_id'] for p in baseline['before']]
    assert before_ids == [p['product_id'] for p in catalog['items'] if p['selection']['eligible'] and p['score'] > 0][:3]
    after = order_candidates(rows)
    for r in rows:
        r['before_top3_rank'] = before_ids.index(r['product_id']) + 1 if r['product_id'] in before_ids else None
        r['after_top3_rank'] = next((i+1 for i,p in enumerate(after) if p['product_id'] == r['product_id']), None)
        r['passes_experimental_guard'] = qualify(r)
    reasons = {
      '6748019693': {
        'why': '이전 28일 9개에서 최근 7개로 줄었고, 사전에 반복한 전주 패턴의 예상은 14개였습니다. 예상과 실제의 차이 7개가 오차 참고값 1.33개보다 큽니다.',
        'first_check': '해당 28일의 판매 중지·품절·가격·행사 변경 날짜를 먼저 대조합니다. 자료가 없으면 확인 항목으로 남깁니다.',
        'next_metric': '이후 14일 최초 주문 수량과 새 예측의 차이, 판매 가능 상태',
        'limit': '전주 방식이 과거 주문 급증을 반복했을 가능성이 있습니다. 예측 차이만으로 상세페이지를 수정하지 않습니다.'},
      '7630535174': {
        'why': '기존 점수는 Top3 상품과 같은 3점이지만 상품 ID 순서로 4번째였습니다. 최근 평균 기반 예상 12.5개에 실제는 10개이고, 결제금액도 595,000원에서 416,500원으로 줄었습니다.',
        'first_check': '판매 수량과 결제금액이 함께 줄어든 날짜를 확인하고, 할인·옵션·행사 또는 판매 상태 변경 기록과 대조합니다.',
        'next_metric': '이후 14일 최초 주문 수량·결제금액과 가격·옵션 변경 기록',
        'limit': '예측 부족량 2.5개는 소규모입니다. 원인은 확인되지 않았고, 수정 효과나 손실 금액을 뜻하지 않습니다.'},
      '9985006188': {
        'why': '이전과 최근 모두 6개여서 감소 신호가 없었습니다. 최근 평균 기반 예상 8.5개보다 실제가 2.5개 적어 새 관찰 후보가 됩니다.',
        'first_check': '전체 28일 합계에 가려진 주차별 주문 분포와 확보된 광고 클릭 추이를 함께 확인합니다. 광고 비용·전환이 없으면 추가로 단정하지 않습니다.',
        'next_metric': '다음 14일 주문 수량과 예측 차이, 확보 가능한 광고 클릭·구매 전환',
        'limit': '최초 결제금액은 187,000원에서 194,000원으로 늘었습니다. 즉시 수정할 상품이 아니라 작은 표본의 관찰 후보입니다.'},
      '4800079989': {
        'why': '기존 1위는 20개에서 14개로 감소했습니다. 선택된 전주 방식의 예상은 16개로 실제보다 2개 많지만 오차 참고값은 5.33개입니다.',
        'first_check': '기존의 주문·광고 감소 근거는 계속 확인하되, 예측만으로 우선순위를 확정하지 않습니다.',
        'next_metric': '최초 주문·결제금액과 확보된 광고 지표',
        'limit': '예측으로 구분하기 어렵다는 뜻입니다. 문제가 없거나 기존 점검이 불필요하다는 뜻이 아닙니다.'},
      '5683076446': {
        'why': '기존 2위는 10개에서 8개로 감소했습니다. 예상 11개와 실제 8개의 차이 3개보다 오차 참고값 12.33개가 큽니다.',
        'first_check': '예측 재현력이 낮아 기존 감소 근거와 운영 변경 기록을 중심으로 검토합니다.',
        'next_metric': '최초 주문·결제금액과 더 긴 기간의 예측 오차',
        'limit': '오차가 큰 모델 때문에 실제 문제를 놓칠 수 있습니다. 자동 하향 또는 점검 취소 근거로 사용하지 않습니다.'}}
    for r in rows:
        r['explanation'] = reasons.get(r['product_id'])
    selected_models = {r['method'] for r in rows if r['eligible_for_forecast_review']}
    result = {'metadata': {'created_at': datetime.now().astimezone().isoformat(),
        'as_of': (date.fromisoformat(end)+timedelta(days=1)).isoformat(),
        'recent_start': start, 'recent_end': end, 'previous': catalog['previous'],
        'source': str(source.relative_to(ROOT)), 'source_sha256': digest(source),
        'forecast_results': str(forecasts.relative_to(ROOT)), 'forecast_results_sha256': digest(forecasts),
        'snapshot_id': catalog['snapshot_id'], 'planning_revision': catalog['planning']['revision'],
        'policy_version': catalog['policy_version'], 'policy_digest': catalog['policy_digest'],
        'scope': 'Saved product priority candidates, not weekly task execution or a live MVP rollout',
        'baseline_verification': baseline,
        'experimental_rule': {'eligibility': 'SALE + original eligibility + complete period + previous >=5 + no sparse-baseline/large-order flag',
            'model': 'choose 14d model only using earlier three validation periods, never test winners',
            'target': 'recent 28d; concatenate two genuine rolling-origin 14d forecasts, not one fixed 28d forecast',
            'error_reference': 'max(1 unit, 2 × earlier 14d validation MAE); heuristic, not a 28d confidence bound or significance test',
            'qualifying': 'shortfall >=1 unit AND shortfall > error reference',
            'ordering': 'absolute shortfall descending, original score descending, product ID ascending',
            'model_selection_limitation': 'Prior experiment: selected-model pipeline worsened 14d held-out total MAE by 9.86% vs mean baseline. This routing remains experimental.'},
        'products': len(rows), 'eligible_forecast_review': sum(r['eligible_for_forecast_review'] for r in rows),
        'new_prophet_fit_calls': 0, 'llm_calls': 0, 'naver_api_calls': 0,
        'production_changes': False, 'selected_models_among_eligible': sorted(selected_models),
        'evaluation': 'Membership and arithmetic replay only. No seller/expert review, urgency ground truth or causal impact evaluation.'},
        'before': baseline['before'], 'after': after, 'all_products': rows,
        'unguarded_shortfall_top3': order_candidates(rows, error_guard=False),
        'prophet_only_after': order_candidates(prophet_rows),
        'prophet_only_eligible_rows': [r for r in prophet_rows if r['eligible_for_forecast_review']],
        'threshold_sensitivity': [{'multiplier': m, 'qualified_count': sum(qualify(r,m) for r in rows),
                                  'top3': [r['product_id'] for r in order_candidates(rows,m)]} for m in (.5,1,1.5,2)]}
    output = ROOT / 'output/forecast-top3/20261027'
    output.mkdir(parents=True,exist_ok=True)
    (output/'results.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
    render(result,output)
    print(json.dumps({'before':before_ids,'after':[p['product_id'] for p in after],
                      'prophet_only_after':[p['product_id'] for p in result['prophet_only_after']],
                      'eligible':result['metadata']['eligible_forecast_review'],
                      'report':str(output/'report.html')},ensure_ascii=False))
    return result


def render(result,output):
    esc=lambda x:html.escape(str(x))
    number=lambda n:f'{n:,.2f}'.rstrip('0').rstrip('.')
    rows={r['product_id']:r for r in result['all_products']}
    def name(r):return f"<b>{esc(r['name'])}</b><br><small>{r['product_id']}</small>"
    def comparison_row(r,rank,after=False):
        r=rows[r['product_id']]
        if after:
            movement='기존 '+str(r['before_top3_rank'])+'위' if r['before_top3_rank'] else '새 후보'
            return f"<tr><td><strong>{rank}</strong></td><td>{name(r)}</td><td>{LABELS[r['method']]}<br>예상 {number(r['expected_units'])} → 실제 {number(r['actual_units'])}개</td><td>{number(r['shortfall_units'])}개<br><small>오차 참고 {number(r['reference_error_units'])}개</small></td><td>{movement}</td></tr>"
        return f"<tr><td><strong>{rank}</strong></td><td>{name(r)}</td><td>{number(r['previous_units'])} → {number(r['actual_units'])}개<br><small>{number(r['observed_change_percent'])}%</small></td><td>{r['before_score']}점</td></tr>"
    before=''.join(comparison_row(r,i+1) for i,r in enumerate(result['before']))
    after=''.join(comparison_row(r,i+1,True) for i,r in enumerate(result['after']))
    details=[]
    for r in result['after']:
        e=r['explanation']
        detail=f"<section><p class='eyebrow'>실험 {r['after_top3_rank']}위 · 상품 {r['product_id']}</p><h3>{esc(r['name'])}</h3><p>{esc(e['why'])}</p><dl><dt>먼저 확인할 작업</dt><dd>{esc(e['first_check'])}</dd><dt>다음 확인 지표</dt><dd>{esc(e['next_metric'])}</dd><dt>판단의 한계</dt><dd>{esc(e['limit'])}</dd></dl></section>"
        details.append(detail)
    moved=[]
    for b in result['before']:
        r=rows[b['product_id']]
        if not r['after_top3_rank']:
            moved.append(f"<p><b>{esc(r['name'])}</b><br>{esc(r['explanation']['why'])}<br><span class='muted'>{esc(r['explanation']['limit'])}</span></p>")
    candidates=sorted((r for r in rows.values() if r['eligible_for_forecast_review']),key=lambda r:-r['shortfall_units'])
    allrows=''.join(f"<tr><td>{name(r)}</td><td>{r['before_score']}</td><td>{number(r['previous_units'])} → {number(r['actual_units'])}</td><td>{LABELS[r['method']]}</td><td>{number(r['expected_units'])}</td><td>{number(r['shortfall_units'])}</td><td>{number(r['reference_error_units'])}</td><td>{'실험 후보' if r['passes_experimental_guard'] else '예측 단독 판단 보류'}</td></tr>" for r in candidates)
    prophetrows=''.join(f"<tr><td>{name(r)}</td><td>{number(r['expected_units'])}</td><td>{number(r['actual_units'])}</td><td>{number(r['shortfall_units'])}</td><td>{number(r['reference_error_units'])}</td></tr>" for r in result['prophet_only_eligible_rows'])
    sens=''.join(f"<tr><td>{number(r['multiplier'])}배</td><td>{r['qualified_count']}개</td><td>{', '.join(r['top3']) or '없음'}</td></tr>" for r in result['threshold_sensitivity'])
    css=re.search(r'<style>(.*?)</style>',(ROOT/'output/forecast/20261027/report.html').read_text(),re.S)[1]
    css+='section{margin:24px 0;padding:22px;background:#ffffff80;border:1px solid #ccd7c4;border-radius:10px}h3{font-size:21px;line-height:1.5;margin:4px 0 12px}.eyebrow{font-size:12px;color:#54704b;font-weight:700}dt{font-weight:700;margin-top:12px}dd{margin:4px 0}.note{margin:15px 0}.flow{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:20px 0}.flow span{padding:9px 12px;background:#e6eddb}.flow b{color:#73866a}'
    page=f'''<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>크모 · 예측 반영 전후 Top3</title><style>{css}</style><main>
<header><b class="logo">CMO</b><span>같은 실제 상품 · 같은 판단 시점</span></header><h1>예측 반영 전후 상품 Top3</h1>
<p class="lead">기존 후보 선정은 그대로 재현하고, 예측을 보조 근거로 넣은 실험 순위를 비교했습니다.</p><p class="muted">판단 시점 2026-10-12 · 비교 기간 2026-09-14 ~ 10-11 · 이전 기간 2026-08-17 ~ 09-13<br>저장된 실제 52개 상품 · {esc(result['metadata']['snapshot_id'])}</p>
<div class="note"><b>순위는 바뀌었지만, 이번 변화는 Prophet의 성과로 볼 수 없습니다.</b><br>실험 Top3는 전주 같은 요일 1개·최근 평균 2개로 만들어졌습니다. Prophet만 적용하고 같은 오차 조건을 사용하면 적격 후보는 0개입니다. 이 결과는 순위 변화 재현이며, 판매자가 실제로 먼저 처리해야 하는지를 검증한 결과는 아닙니다.</div>
<h2>기존 Top3</h2><p>실제 <code>planCatalog</code> 함수로 52개 상품의 점수·순서·선정 조건이 저장본과 일치함을 확인했습니다. 아래 세 상품은 모두 3점으로 동률이며 상품 ID 순서로 정렬됐습니다.</p>
<div class="scroll"><table><thead><tr><th>순위</th><th>상품</th><th>이전 → 최근 최초 주문</th><th>기존 신호 점수</th></tr></thead><tbody>{before}</tbody></table></div>
<h2>예측을 반영한 실험 Top3</h2><p>실제 수량이 예측보다 적고, 그 차이가 과거 예측 오차 참고값보다 큰 상품을 점검 후보로 골랐습니다. 변경·광고 증액을 바로 실행하는 추천은 아닙니다.</p>
<div class="scroll"><table><thead><tr><th>순위</th><th>상품</th><th>선택된 예측 / 최근 28일</th><th>예상 대비 부족량</th><th>변화</th></tr></thead><tbody>{after}</tbody></table></div>
<h2>왜 먼저 확인할까</h2>{''.join(details)}
<h2>기존 1·2위가 빠진 이유</h2>{''.join(moved)}<div class="note"><b>모델이 부정확하면 실제 문제도 가릴 수 있습니다.</b><br>예측 오차보다 차이가 작다는 이유만으로 “정상”이라고 판단할 수 없습니다. 기존 주문·결제금액·광고 감소 근거는 유지해야 하며, 이 실험 순위로 운영 Top3를 자동 교체하지 않았습니다.</div>
<h2>실험 규칙과 계산</h2><div class="flow"><span>52개 상품</span><b>→</b><span>기존 조건 통과 6개</span><b>→</b><span>예측 부족량·오차 대조</span><b>→</b><span>실험 후보 3개</span><b>→</b><span>판매자·전문가 확인 필요</span></div>
<ol><li>기존 판매 상태·자료 완전성·이전 28일 수량 5개 이상·대량 주문 영향 제외 조건 유지. 목표·주력 지정은 이 수집본에 없음.</li><li>앞선 세 검증 구간에서 14일 합계 오차가 가장 작은 방법을 선택. 마지막 시험의 정답으로 방법을 선택하지 않음.</li><li>최근 28일은 14일씩 두 번 미리 예측한 값을 합산. 두 번째 예측은 첫 14일의 실적까지 알고 실행한 순차 예측.</li><li><b>부족량 = 예상 28일 수량 − 실제 28일 수량.</b> 예측 오차 참고값 = max(1개, 앞선 검증 14일 평균 절대 오차 × 2).</li><li>부족량 1개 이상이면서 오차 참고값보다 클 때 후보. 부족량 → 기존 점수 → 상품 ID 순으로 최대 3개. 3개가 안 되면 채우지 않음.</li></ol>
<p class="note">오차 참고값·1개 기준은 이번 비교용 가설입니다. 통계적 신뢰구간·유의성 검정·공식 마케팅 기준이 아닙니다. 앞선 예측 실험에서 상품별 방법 선택은 14일 시험 오차를 평균 하나보다 9.9% 키웠습니다. 따라서 이번 순위도 실제 업무에 적용하기 전 별도 검증이 필요합니다.</p>
<div class="scroll"><table><thead><tr><th>같은 조건을 통과한 상품</th><th>기존 점수</th><th>이전 → 실제</th><th>검증 선택 방법</th><th>예상</th><th>부족량</th><th>오차 참고값</th><th>판정</th></tr></thead><tbody>{allrows}</tbody></table></div>
<details><summary>Prophet만 사용했을 때: 오차 조건 통과 후보 0개</summary><p>동일한 6개 상품에 같은 기간·부족량·오차 조건을 적용했습니다. 예측 차이가 있어도 과거 오차가 더 커서, 3개를 억지로 채우지 않았습니다.</p><div class="scroll"><table><thead><tr><th>상품</th><th>Prophet 예상</th><th>실제</th><th>부족량</th><th>오차 참고값</th></tr></thead><tbody>{prophetrows}</tbody></table></div></details>
<details><summary>기준을 바꾸면 후보가 유지될까</summary><p>오차 참고값에 적용하는 배수만 변경한 민감도 비교입니다. 임계값을 결과에 맞춰 최적화하지 않았습니다.</p><table><thead><tr><th>오차 참고값 배수</th><th>통과 후보</th><th>상품 ID</th></tr></thead><tbody>{sens}</tbody></table><p>오차 검사를 생략하고 부족량만 정렬한 Top3: {', '.join(r['product_id'] for r in result['unguarded_shortfall_top3'])}</p></details>
<h2>다음 검증</h2><p>기존·실험 후보를 같은 상품 자료와 함께 익명 순서로 판매자·전문가에게 보여주고, 먼저 확인할 필요성·실행할 작업 유무·불필요한 수정 위험을 평가해야 합니다. 순위가 달라졌다는 것만으로 유용성이 좋아졌다고 결론내리지 않습니다.</p>
<details><summary>재현 정보</summary><pre style="white-space:pre-wrap;font-size:12px">{esc(json.dumps(result['metadata'],ensure_ascii=False,indent=2))}</pre></details>
<p><a href="../../forecast/20261027/report.html">52개 상품 예측 비교 보고서</a> · <a href="results.json">전체 비교 결과 JSON</a></p><p class="foot">로컬 비교 · 추가 LLM 호출 0회 · 추가 네이버 API 호출 0회 · 모델 재학습 0회 · 운영 정책·스토어 변경 없음.<br>상품 분석의 우선 검토 후보를 비교했습니다. 주간 작업의 유형별 제한·진행 중 실행 이력은 이 저장본에 없어 별도로 재현하지 않았습니다.</p></main></html>'''
    (output/'report.html').write_text(page)


if __name__=='__main__':
    run()
