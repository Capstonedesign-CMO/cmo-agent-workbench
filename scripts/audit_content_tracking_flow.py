"""Independently audit the isolated DB and render the actual test results."""
import html
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'var/deploy/content-tracking-e2e-20261012'
read = lambda n: json.loads((OUT / f'{n}.json').read_text())
esc = lambda s: html.escape(str(s))
report, content, summary, generation = [read(n) for n in ['report', 'content-generation', 'tracking-summary', 'next-generation']]
assert report['status'] == 'passed'
conn = sqlite3.connect(Path(report['db_file']).as_uri() + '?mode=ro', uri=True)
conn.row_factory = sqlite3.Row
checks = []


def check(name, condition):
    assert condition, name
    checks.append({'name': name, 'status': 'passed'})


link = content['input']['tracking']['link_id']
item = summary['items'][0]
check('외래키 오류 0건', not conn.execute('PRAGMA foreign_key_check').fetchall())
check('SQLite 무결성', conn.execute('PRAGMA integrity_check').fetchone()[0] == 'ok')
daily = conn.execute('SELECT * FROM tracking_daily WHERE link_id=?', (link,)).fetchall()
check('원자료 요청 수 25', sum(r['requests'] for r in daily) == 25)
check('필터링 클릭 20', sum(r['qualified_clicks'] for r in daily) == 20)
check('요청 = 클릭 + 반복 + 제외', all(r['requests'] == r['qualified_clicks'] + r['repeats'] + r['excluded'] for r in daily))
for side, field in [('before', 'previous'), ('after', 'recent')]:
    total = sum(r['qualified_clicks'] for r in daily if item['period'][side + '_start'] <= r['date'] <= item['period'][side + '_end'])
    check(f'{side} 원본 일별 합계 일치', str(total) == item['metric'][field])
joined = conn.execute('''SELECT l.link_id,p.publication_id,p.content_version_id,p.execution_id,
 e.decision_id,r.id review_id,k.id case_id,cc.context_id
 FROM tracking_links l JOIN publications p ON p.publication_id=l.publication_id
 JOIN content_versions v ON v.content_version_id=p.content_version_id AND v.generation_id=l.generation_id
 JOIN executions e ON e.id=p.execution_id JOIN decisions d ON d.id=e.decision_id
 JOIN decision_targets t ON t.decision_id=d.id AND t.content_version_id=v.content_version_id
 JOIN performance_reviews r ON r.execution_id=e.id JOIN cases k ON k.performance_review_id=r.id
 JOIN context_cases cc ON cc.case_id=k.id WHERE cc.context_id=?''', (read('next-context')['context_id'],)).fetchall()
check('콘텐츠 버전 → 게시 → 선택·실행 → 리뷰 → 사례 → 다음 입력 연결', len(joined) == 1)
check('최초 입력에 클릭·사례 없음', not read('before-context')['analysis'].get('channel_response') and not read('before-context')['past_cases'])
check('후속 입력에 클릭·문안·사례 존재', read('next-context')['analysis']['channel_response']['items'][0]['metric']['recent'] == '12' and bool(read('next-context')['past_cases']))
check('후속 응답이 링크 근거를 참조', any('E_TRACKING_' + link in o['evidence_refs'] for o in generation['result']['observations']))
check('다음 입력에 IP·UA 없음', '192.0.2.' not in json.dumps(read('next-context')) and 'Safari/605' not in json.dumps(read('next-context')))
audit = {'status': 'passed', 'checks': checks, 'lineage': dict(joined[0])}
(OUT / 'audit.json').write_text(json.dumps(audit, ensure_ascii=False, indent=2))
conn.close()

proposal = generation['result']['proposals'][0]
result = content['result']
next_input = read('next-context')['analysis']['channel_response']['items'][0]
numeric_used = any(c['metric_ref'].startswith('/analysis/channel_response') for o in generation['result']['observations'] for c in o['numeric_claims'])
first_issues = content['attempts'][0]['validation']['issues']
decision_attempts = read('next-attempts')
details = ''.join(f'<details><summary>{esc(label)}</summary><pre>{esc(json.dumps(read(name), ensure_ascii=False, indent=2))}</pre></details>' for name, label in [
    ('content-generation', '실제 콘텐츠 응답 · 검증 및 재작성'), ('publication', '가상 게시 기록'),
    ('tracking-summary', '클릭 집계 · 기간 · 다음 확인 날짜'), ('review', '비교 리뷰와 저장된 사례'),
    ('next-context', '다음 의사결정 입력 전체'), ('next-generation', '실제 후속 Gemini 응답'),
    ('next-attempts', '후속 응답 시도·출력 검사·품질 검토'), ('audit', '독립 DB 감사 결과')])
lineage_html = ''.join(f'<tr><td>{esc(k)}</td><td><code>{esc(v)}</code></td></tr>' for k, v in audit['lineage'].items())
schema_rows = ''.join(f'<tr><td><code>{esc(t)}</code></td><td>{n}</td></tr>' for t, n in report['table_counts'].items())
steps = [('01', '콘텐츠 생성', '실제 상품 + 실제 Gemini'), ('02', '게시 기록', '분리 DB의 가상 블로그 게시'), ('03', '클릭 집계', '테스트 요청·날짜 재현'), ('04', '성과 기록', '기간 비교 → 리뷰 → 사례'), ('05', '다음 의사결정', '자동 입력 + 실제 Gemini')]
cards = ''.join(f'<article><small>{n}</small><h3>{esc(t)}</h3><p>{esc(b)}</p><span class="ok">통과</span></article>' for n, t, b in steps)
checklist = ''.join(f'<li>✓ {esc(c["name"])}</li>' for c in checks)
document = f'''<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CMO 콘텐츠 → 클릭 → 다음 제안 테스트</title>
<style>body{{margin:0;background:#f6f7f9;color:#283244;font:15px/1.7 -apple-system,BlinkMacSystemFont,sans-serif}}main{{max-width:1120px;margin:48px auto;padding:0 24px 64px}}h1{{font-size:34px;line-height:1.35;letter-spacing:-1px}}h2{{margin-top:36px;font-size:23px}}h3{{font-size:17px}}.muted,small{{color:#687587}}.notice{{background:#fff3d9;border:1px solid #ead6a8;padding:18px 22px;border-radius:12px}}.cards{{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin:28px 0}}article,.box{{background:white;border:1px solid #dee3ea;border-radius:12px;padding:20px}}article small{{font-size:22px}}article p{{font-size:13px}}.ok{{color:#247357;font-size:13px;font-weight:600}}.columns{{display:grid;grid-template-columns:1fr 1fr;gap:18px}}.copy{{white-space:pre-wrap;overflow-wrap:anywhere}}.numbers{{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:20px 0}}.numbers b{{display:block;font-size:29px}}table{{width:100%;border-collapse:collapse;background:white}}td,th{{padding:12px;text-align:left;border-bottom:1px solid #e3e7ed}}th{{background:#eaf0f5}}code{{font-size:12px;overflow-wrap:anywhere}}details{{margin:12px 0;padding:16px;background:white;border:1px solid #dee3ea;border-radius:10px}}summary{{font-weight:600;cursor:pointer}}pre{{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.7 monospace;background:#f0f2f6;padding:16px}}ul{{padding-left:22px}}.bar{{height:16px;background:#cad6e6;border-radius:5px;margin:8px 0 18px}}.bar.second{{background:#4b796a}}.pill{{display:inline-block;background:#e7edf3;padding:3px 9px;border-radius:20px;font-size:12px}}@media(max-width:850px){{.cards{{grid-template-columns:1fr 1fr}}.columns{{grid-template-columns:1fr}}.numbers{{grid-template-columns:1fr 1fr}}h1{{font-size:28px}}}}</style></head>
<body><main><p class="muted">CMO · 2026.10.12 · 실제 상품 통합 테스트</p><h1>콘텐츠가 클릭 기록이 되고,<br>다음 판단의 근거로 돌아오는 흐름</h1><p><b>{esc(report['product']['name'])}</b><br><span class="muted">상품 {esc(report['product']['product_id'])} · 64,500원 · API 자료 {esc(report['source_period']['start'])} ~ {esc(report['source_period']['end'])}</span></p>
<div class="notice"><b>실제 자료와 테스트 재현을 구분했습니다.</b><br>상품 정보·180일 주문 집계와 두 번의 생성 작업은 실제 자료 및 Gemini 호출입니다. 운영 답변, 블로그 게시 주소, 클릭, 관측 날짜는 별도 SQLite DB에서 재현한 테스트입니다. 실제 블로그 게시나 운영 DB의 클릭·선택·실행 기록을 만들지 않았습니다. 아래 클릭은 실제 고객 반응이 아닙니다.</div>
<div class="cards">{cards}</div><h2>1. 실제로 생성된 블로그 초안</h2><div class="box"><span class="pill">{esc(content['model'])} · 최종 검증 통과 · {len(content['attempts'])}회 시도</span><h3>{esc(result['title'])}</h3><p class="copy">{esc(result['body'])}</p><p>{esc(' '.join(result['hashtags']))}</p><p class="muted">링크의 isolated.test는 테스트 주소입니다. 운영 서비스의 실제 추적 링크로 공개된 글이 아닙니다.</p></div>
<p>첫 응답은 근거 주장과 본문 문구가 달라 <code>{esc(first_issues[0]['code'] if first_issues else '없음')}</code>로 차단됐습니다. 자동 재작성 후 원문 대조와 별도 LLM 검토를 통과했습니다.</p>
<div class="notice">문안 품질에서 남은 문제: 내부 판매 상태 코드 <code>SALE</code>을 그대로 “SALE 중”으로 썼습니다. 정상 판매 중이라는 뜻이므로 소비자가 할인 행사로 오해할 수 있어, 실제 게시 전에 표현을 고쳐야 합니다. 검증 통과가 완성된 광고 문안이라는 뜻은 아닙니다.</div>
<h2>2. 게시 버전과 링크를 연결</h2><div class="box"><p>가상 블로그 게시 → 검증된 문안 버전 → 추적 링크 → 선택·실행 기록이 같은 ID로 연결됐습니다.</p><p><code>content_versions → publications → tracking_links<br>decisions → decision_targets → executions</code></p><p>같은 요청을 반복해도 같은 게시 ID를 반환했고, 같은 링크를 다른 글에 재등록하는 요청은 409로 차단했습니다.</p><p class="muted">게시 시각은 2026-09-25로 재현했습니다. 새로 만든 콘텐츠가 당시 실제 게시됐다는 뜻이 아닙니다.</p></div>
<h2>3. 클릭 25건을 보내 실제 집계 코드 확인</h2><div class="numbers"><article><b>25</b>전체 요청</article><article><b>20</b>필터링 클릭</article><article><b>1</b>30분 구간 반복</article><article><b>4</b>봇·HEAD·미리보기 제외</article></div>
<div class="columns"><div class="box"><h3>첫 7일 · 8회</h3><p>09.26 ~ 10.02</p><div class="bar" style="width:66.7%"></div><h3>다음 7일 · 12회</h3><p>10.03 ~ 10.09</p><div class="bar second" style="width:100%"></div><p>차이 +4회 · 변화율 +50%<br>다음 확인일 10.10</p></div><div class="box"><h3>무엇을 확인했나</h3><p>공개 게이트웨이 → API → 302 상품 이동 경로 통과. 실제 상품 목적지는 <code>/imwood/products/5708432887</code>입니다.</p><p>일별 DB 원자료의 합계와 기간 비교 값을 독립 계산해 대조했습니다. IP·브라우저 원문은 다음 입력과 반복 제거 테이블에 저장되지 않았습니다.</p><p class="muted">클릭은 방문자 수·주문 수·구매 전환율이 아닙니다. 첫 7일/다음 7일 변화이며 문안 변경 전후 효과 비교도 아닙니다.</p></div></div>
<h2>4. 입력 전후 비교</h2><div class="columns"><div class="box"><h3>게시·클릭 기록 전</h3><p>상품과 주문·광고 자료만 존재<br>채널 반응: 없음<br>과거 홍보 사례: 0건</p></div><div class="box"><h3>기록을 저장한 뒤</h3><p>블로그 제목·본문 발췌 + 게시 ID<br>클릭 8 → 12, +50%와 두 관측 기간<br>검토한 사례 1건 + 클릭 근거 ID</p><p><code>/analysis/channel_response/items/0/metric</code></p></div></div><p>두 개의 <code>channel_observations</code> → <code>performance_reviews</code> → <code>metric_comparisons</code> → <code>cases</code> → <code>context_cases</code>를 거쳐, 다음 MVP Context와 프롬프트에 자동으로 포함됐습니다. 다음 입력은 {read('next-preview')['prompt_budget']['bytes']:,}바이트로 120,000바이트 제한 이내입니다.</p>
<h2>5. 그 입력을 받은 실제 Gemini의 다음 제안</h2><div class="box"><span class="pill">{esc(generation['model'])} · {generation['attempt_count']}회 시도 · 출력 검증 통과</span><h3>{esc(proposal['title'])}</h3><p>{esc(proposal['reason'])}</p><p><b>작업 위치</b><br>{esc(proposal['execution_plan']['target'])}</p><ul>{''.join('<li>'+esc(s)+'</li>' for s in proposal['steps'])}</ul><p><b>붙여 넣을 수정 문구:</b> 없음<br><b>다음 확인 지표 지정:</b> 없음</p></div>
<div class="notice"><b>연결은 됐지만, 후속 제안의 구체성은 부족합니다.</b><br>모델이 추적 링크 근거를 인용했으므로 데이터 순환은 확인됐습니다. 하지만 확보된 8회·12회를 답변에서 수치로 설명하지 않았고, 이미 입력한 문안·클릭을 다시 확인하라고 제안했습니다. 수정 문구와 다음 지표도 비어 있습니다. 이 응답은 CMO가 할 일을 골라 주는 수준에 아직 못 미칩니다. 클릭 집계가 있는 경우 “이미 확인한 자료를 다시 확인시키지 않기”, 확인된 문안 문제를 짚기, 실행안의 다음 지표 지정에 대한 검사와 지침을 보완할 필요가 있습니다.</div>
<p>후속 모델의 첫 응답에는 클릭 12회와 수정 문구·다음 클릭 지표가 있었지만 <code>/channel_response</code>라는 잘못된 경로 등으로 차단됐습니다. 재작성 응답은 경로를 맞추는 대신 점검안으로 축소했고, 수치·수정 문구·다음 지표가 빠졌는데도 최종 검토를 통과했습니다. 재작성 과정의 정보 보존과 구체성 검사가 부족하다는 증거입니다.</p><h2>실제 MVP 화면 확인</h2><p>분리 DB를 읽기 전용으로 연결한 실제 MVP에서 보관함 → 검토한 홍보 초안 → 게시 기록 → 크모 실험실 이동을 확인했습니다. 실험실에는 클릭 20회, 8→12회, 저장한 기록 1건이 표시됐습니다. 운영 추적 게시물 수는 테스트 전후 모두 0건입니다.</p><details><summary>크모 실험실 검증 화면</summary><img src="mvp-lab.png" alt="분리 DB의 실제 MVP 클릭 집계" style="width:100%;height:auto"></details><details><summary>콘텐츠 생성·게시 버전 검증 화면</summary><img src="mvp-content.png" alt="실제 Gemini 초안과 가상 게시 기록" style="width:100%;height:auto"></details><h2>DB 연결 및 독립 점검</h2><p>{len(report['checks'])}단계 통합 검사와 {len(checks)}개 독립 점검 통과 · 외래키 오류 0건 · 무결성 정상. 콘텐츠의 게시 기록이 생성한 선택·실행은 테스트 기록이며 후속 제안을 사장님이 실제 수락한 기록은 만들지 않았습니다.</p><ul>{checklist}</ul><details><summary>이 흐름의 실제 연결 ID</summary><table>{lineage_html}</table></details><details><summary>확인한 {len(report['table_counts'])}개 테이블의 행 수</summary><table>{schema_rows}</table></details>
<h2>중간값 직접 확인</h2>{details}</main></body></html>'''
(OUT / 'report.html').write_text(document)
print(json.dumps({'status': 'passed', 'independent_checks': len(checks), 'report': str(OUT / 'report.html'), 'numeric_click_claim_used': numeric_used, 'replacement_text_present': bool(proposal['execution_plan']['replacement_text']), 'follow_up_metric_present': bool(proposal['execution_plan']['follow_up_metric_refs'])}, ensure_ascii=False))
