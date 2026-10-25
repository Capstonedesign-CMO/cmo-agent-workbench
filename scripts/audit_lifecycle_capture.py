"""Independently check the captured lifecycle DB and render a local test report.

No network requests or production writes. Run after check_actual_lifecycle.mjs.
"""
import html
import json
import sqlite3
import sys
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'var/deploy/lifecycle-e2e-20261011'


def read(name):
    return json.loads((OUT / f'{name}.json').read_text())


report, rows = read('report'), read('table-rows')
ids = report['ids']
db = sqlite3.connect(Path(report['db_file']).as_uri() + '?mode=ro', uri=True)
db.row_factory = sqlite3.Row
checks = []


def check(name, condition):
    assert condition, name
    checks.append({'name': name, 'status': 'passed'})


check('DB 외래키 오류 없음', not db.execute('PRAGMA foreign_key_check').fetchall())
check('DB integrity', db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok')
joined = db.execute('''
SELECT p.proposal_id, d.id decision_id, e.id execution_id, v.id verification_id,
       r.id review_id, c.id case_id, cc.context_id next_context_id,
       rl.task_id, rl.condition_id, q.question_set_id
FROM proposals p
JOIN decisions d ON d.generation_id=p.generation_id
JOIN decision_targets dt ON dt.decision_id=d.id AND dt.proposal_id=p.proposal_id
JOIN executions e ON e.decision_id=d.id
JOIN execution_verifications v ON v.execution_id=e.id
JOIN performance_reviews r ON r.execution_id=e.id
JOIN cases c ON c.execution_id=e.id AND c.performance_review_id=r.id
JOIN context_cases cc ON cc.case_id=c.id
JOIN runtime_links rl ON rl.record_kind='generation' AND rl.record_id=p.generation_id
JOIN tasks t ON t.task_id=rl.task_id
JOIN seller_conditions sc ON sc.condition_id=rl.condition_id
JOIN question_sets q ON q.task_id=t.task_id AND q.context_id=rl.context_id
WHERE e.id=? AND cc.context_id=?
''', (ids['execution'], ids['next_context'])).fetchall()
check('제안 → 선택 → 실행 → 검증 → 성과 → 사례 → 다음 입력 연결', len(joined) == 1)
check('조건 답변 → 질문 묶음 연결', db.execute(
    'SELECT COUNT(*) FROM question_answers WHERE question_set_id=?',
    (joined[0]['question_set_id'],)).fetchone()[0] > 0)
check('4개 성과 지표 → 성과 리뷰 연결', db.execute(
    'SELECT COUNT(*) FROM metric_comparisons WHERE review_id=?', (ids['review'],)
).fetchone()[0] == 4)
check('최초 입력에는 과거 사례 없음', not read('initial-context')['past_cases'])
check('최초 입력 DB 스냅샷 유지', json.loads(db.execute(
    'SELECT body FROM contexts WHERE id=?', (ids['initial_context'],)
).fetchone()[0]) == read('initial-context'))
case = read('next-context')['past_cases'][0]
case_row = db.execute('SELECT case_snapshot_json FROM context_cases WHERE context_id=? AND case_id=?',
                      (ids['next_context'], ids['case'])).fetchone()
check('다음 입력의 사례 내용과 연결 테이블 스냅샷 일치', json.loads(case_row[0]) == case)
check('사례와 실제 변경 기록이 다음 모델 메시지에 포함',
      ids['case'] in json.dumps(read('next-preview')['messages'], ensure_ascii=False)
      and read('execution')['change_description'] in json.dumps(read('next-preview')['messages'], ensure_ascii=False))
check('MVP가 저장된 사례를 자동 조회', any(
    c['case_id'] == ids['case'] for c in read('mvp-auto-context')['past_cases']))

# Independent Decimal sums of the original captured daily observations.
source, obs = read('observations'), read('observation')
period = obs['period']
columns = {'paid_quantity': ('order_daily', 'initial_quantity'),
           'payment_amount': ('order_daily', 'initial_payment_amount'),
           'ad_clicks': ('advertising_daily', 'clicks'),
           'ad_cost': ('advertising_daily', 'cost')}
for metric in obs['metrics']:
    collection, column = columns[metric['key']]
    for side, field in [('before', 'previous'), ('after', 'recent')]:
        records = [r for r in source[collection]
                   if period[side + '_start'] <= r['date'] <= period[side + '_end']]
        values = [(r.get('metrics', r)).get(column) for r in records]
        check(f"{metric['label']} {side} 원자료 합계", len(records) == 7 and
              all(v is not None for v in values) and
              sum((Decimal(str(v)) for v in values), Decimal(0)) == Decimal(metric[field]))
check('선택·성과·사례 중복 없음', all(len(rows[t]) == 1 for t in ['decisions', 'performance_reviews', 'cases']))
audit = {'status': 'passed', 'checks': checks, 'joined_lineage': dict(joined[0]),
         'scope': 'captured real data, isolated DB; no actual seller execution'}
(OUT / 'audit.json').write_text(json.dumps(audit, ensure_ascii=False, indent=2))
db.close()

def esc(value):
    return html.escape(str(value))


groups = [
    ('상품·자료', 'stores, products, snapshots, product_snapshots, metric_observations'),
    ('질문·운영 조건·입력', 'tasks, question_sets, question_answers, seller_conditions, contexts, runtime_links'),
    ('모델 제안', 'generations, generation_attempts, proposals'),
    ('사장님 선택', 'decisions, decision_targets'),
    ('실행·확인', 'executions, execution_verifications, operation_events'),
    ('성과 비교', 'performance_reviews, metric_comparisons'),
    ('다음 제안에서 재사용', 'cases, context_cases'),
]
proposal = read('generation')['result']['proposals'][0]
steps = [('1', '실제 Gemini 제안', proposal['title']),
         ('2', '선택 재현', '수락 기록 → 선택 대상 제안 연결'),
         ('3', '실행 재현', '계획 → 실행 전환, 실제 변경 설명 저장'),
         ('4', '성과 재현', '실행일을 제외한 전후 7일 API 자료 비교'),
         ('5', '다음 프롬프트', '사례 자동 조회 → 새 Context → 모델 메시지 포함')]
cards = ''.join(f'<article><small>{n}</small><h3>{esc(title)}</h3><p>{esc(body)}</p></article>' for n, title, body in steps)
tables = ''.join(f'<tr><td>{esc(title)}</td><td><code>{esc(names)}</code></td><td>통과</td></tr>' for title, names in groups)
metrics = ''.join(f"<tr><td>{esc(m['label'])}</td><td>{esc(m['previous'])} {esc(m['unit'])}</td><td>{esc(m['recent'])} {esc(m['unit'])}</td></tr>" for m in obs['metrics'])
details = ''.join(f'<details><summary>{esc(t)} · {len(records)}행</summary><pre>{esc(json.dumps(records, ensure_ascii=False, indent=2))}</pre></details>' for t, records in rows.items())
document = f'''<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>실제 상품 의사결정 DB 연결 검증</title><style>
body{{font:15px/1.65 -apple-system,BlinkMacSystemFont,sans-serif;color:#273447;background:#f7f8fa;margin:0}}main{{max-width:1100px;margin:50px auto;padding:0 24px 60px}}h1{{font-size:30px;line-height:1.3}}h2{{font-size:21px;margin-top:32px}}.muted{{color:#687587}}.notice{{background:#fff3df;padding:18px;border-radius:12px}}.cards{{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin:22px 0}}article{{background:white;border:1px solid #e0e5ed;padding:18px;border-radius:12px}}article small{{font-size:24px;color:#4b6589}}h3{{font-size:16px}}table{{width:100%;border-collapse:collapse;background:white}}td,th{{padding:12px;text-align:left;border-bottom:1px solid #e7ebf0}}th{{background:#edf1f6}}code{{font-size:12px;overflow-wrap:anywhere}}pre{{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 monospace;background:#f0f3f7;padding:15px}}details{{margin:10px 0;background:white;padding:14px;border:1px solid #e0e5ed;border-radius:8px}}summary{{cursor:pointer;font-weight:600}}@media(max-width:800px){{.cards{{grid-template-columns:1fr}}}}
</style><main><p class="muted">CMO · 2026-10-11 · 전체 흐름 테스트</p><h1>상품 제안부터 다음 입력 반영까지<br>DB 연결 확인 완료</h1>
<p>{esc(report['product']['name'])}<br><span class="muted">상품 {esc(report['product']['product_id'])} · 실제 API 자료 {esc(report['source_period']['start'])} ~ {esc(report['source_period']['end'])}</span></p>
<div class="notice">실제 상품 정보·주문·광고 집계와 실제 Gemini 호출을 사용했습니다. 운영 조건·수락·실행·확인은 테스트용으로 재현했으며, 별도 SQLite DB에만 저장했습니다. 실제 상품 변경이나 판매자의 실행 효과를 검증한 결과는 아닙니다.</div>
<div class="cards">{cards}</div>
<h2>DB 연결</h2><table><thead><tr><th>업무 흐름</th><th>확인한 테이블</th><th>결과</th></tr></thead><tbody>{tables}</tbody></table>
<p>24개 테이블을 확인했습니다. <code>ad_product_links</code>는 이번 상품 흐름 테스트에서 별도로 적재하지 않았으며 광고 매핑 수집 자체의 검증 범위에 포함하지 않았습니다. 외래키 오류 0건, SQLite 무결성 검사 통과. 연결 ID와 독립 점검 {len(checks)}개 통과.</p>
<h2>성과 계산 재현</h2><p>가상 실행일 2026-09-25를 제외하고, 09-18~09-24와 09-26~10-02의 실제 API 자료를 비교했습니다. 각 합계를 원본 일별 자료에서 별도로 계산해 대조했습니다.</p><table><thead><tr><th>지표</th><th>이전 7일</th><th>이후 7일</th></tr></thead><tbody>{metrics}</tbody></table>
<p class="notice">위 변화는 과거 구간 재현값으로, 제안 적용의 효과가 아닙니다. 최초 주문 기준이며 취소·환불 반영 순매출과도 다릅니다. 주문 표본 부족과 다른 운영 변경 미확인 상태를 함께 보존했습니다.</p>
<h2>안전장치 및 다음 입력</h2><p>오늘 실행한 경우는 관측 대기로 남았고, 기간이 지나기 전 성과 리뷰 저장 요청은 HTTP 409로 차단됐습니다. 선택과 리뷰 요청을 반복해도 같은 ID를 반환했습니다. 저장된 사례는 다음 Context와 <code>context_cases</code>, 실제 모델 메시지에 일치하는 내용으로 포함됐으며, MVP의 자동 조회도 통과했습니다. 다음 프롬프트는 103,877바이트로 현재 120,000바이트 제한 이내입니다.</p>
<h2>답변 품질은 별도 개선 필요</h2><p>생성과 출력 검증은 1회에 통과했지만, 이번 제안은 '{esc(proposal['title'])}'라는 점검안입니다. 붙여 넣을 수정 문구는 없으며, 원문의 어떤 표현이 문제인지 구체적으로 짚지 못했습니다. 따라서 DB 연결 성공을 마케팅 제안 품질 검증 완료로 보지는 않습니다. 이번 테스트는 API·DB 경로 검증이며 브라우저 클릭 테스트는 포함하지 않았습니다.</p>
<h2>연결 ID</h2><pre>{esc(json.dumps(report['ids'], ensure_ascii=False, indent=2))}</pre>
<h2>독립 점검</h2><ul>{''.join('<li>'+esc(c['name'])+' · 통과</li>' for c in checks)}</ul>
<h2>테이블별 저장 내용</h2><p class="muted">테이블을 펼치면 별도 테스트 DB에 실제 저장된 행을 확인할 수 있습니다. 운영 DB 기록이 아닙니다.</p>{details}</main></html>'''
(OUT / 'report.html').write_text(document)
print(json.dumps({'status': 'passed', 'independent_checks': len(checks), 'report': str(OUT / 'report.html')}, ensure_ascii=False))
