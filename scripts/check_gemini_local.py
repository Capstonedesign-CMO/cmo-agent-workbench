"""One explicit live Gemini smoke test with synthetic commerce data."""
import json
import tempfile
from pathlib import Path
from fastapi.testclient import TestClient
from cmo_context.api import create_app
from cmo_context.gemini_contract import DEFAULT_GEMINI_MODEL
from cmo_context.llm_provider import GeminiGenerateContentModel

ROOT = Path(__file__).resolve().parents[1]
key = json.loads((ROOT / 'var/deploy/gemini-secrets.json').read_text())['GEMINI_API_KEY']
model = GeminiGenerateContentModel(DEFAULT_GEMINI_MODEL, key)
with tempfile.TemporaryDirectory() as temporary:
    with TestClient(create_app(ROOT / 'fixtures/demo', ROOT / 'config/domain.v1.json', Path(temporary) / 'context.db', llm_model=model)) as client:
        context = client.post('/products/1001/context', json={'seller_conditions': {'goal': '납기 유지', 'additional_weekly_capacity': 0, 'advertising_budget_won': '100000', 'promotion_active': False}}).json()
        record = client.post('/generations', json={'context': context}).json()
        trace = client.get('/generations/' + record['generation_id'] + '/attempts').json()['items']
        summary = {k: record[k] for k in ['provider', 'model', 'status', 'attempt_count', 'usage', 'latency_ms', 'error_code']}
        summary['attempts'] = [{'status': a['status'], 'error_code': a['error_code'], 'issues': (a['validation'] or {}).get('issues', [])} for a in trace]
        print(json.dumps(summary, ensure_ascii=False))
        if record['status'] == 'completed':
            print('actions:', [p['action_code'] for p in record['result'].get('proposals', [])])
        (ROOT / 'var/deploy/gemini-local-report.json').write_text(json.dumps({'record': record, 'attempts': trace}, ensure_ascii=False, indent=2))
        assert record['status'] == 'completed', 'Live Gemini demo did not pass'
