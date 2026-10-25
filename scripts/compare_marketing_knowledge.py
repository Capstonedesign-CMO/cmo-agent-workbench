"""Paired synthetic inputs. Use --live-model explicitly for real Gemini calls."""
import argparse
import copy
import hashlib
import importlib.util
import json
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))

from fastapi.testclient import TestClient
from cmo_context.api import create_app
from cmo_context.gemini_contract import DEFAULT_GEMINI_MODEL
from cmo_context.llm_provider import GeminiGenerateContentModel, MockDecisionModel, ProviderError
from cmo_context.models import Context
from cmo_context.output_harness import check_output, load_output_policy
from cmo_context.prompts import build_messages, PROMPT_VERSION


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline-prompts', type=Path, required=True, help='Before-edit prompts.py snapshot')
    parser.add_argument('--live-model', action='store_true')
    parser.add_argument('--model', default=DEFAULT_GEMINI_MODEL)
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'var/experiments/marketing-knowledge')
    parser.add_argument('--reuse-before', type=Path, help='Reuse exact Context and before runs from an earlier report; rerun only after')
    args = parser.parse_args()
    spec = importlib.util.spec_from_file_location('cmo_context.baseline_prompts', args.baseline_prompts)
    baseline = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(baseline)
    if args.live_model:
        key = os.getenv('GEMINI_API_KEY')
        if not key:
            key = json.loads((ROOT / 'var/deploy/gemini-secrets.json').read_text())['GEMINI_API_KEY']
        model = GeminiGenerateContentModel(args.model, key)
    else:
        model = MockDecisionModel()
    previous = json.loads(args.reuse_before.read_text()) if args.reuse_before else None
    if previous and (previous['provider'] != model.provider or previous['model'] != model.model
                     or previous['before_version'] != baseline.PROMPT_VERSION):
        raise ValueError('Baseline report must use the same provider, model and before prompt version')
    policy, _ = load_output_policy(ROOT / 'config/output.v1.json')
    scenarios = json.loads((ROOT / 'fixtures/evaluation/marketing-knowledge-scenarios.json').read_text())
    report = {'created_at': datetime.now(timezone.utc).isoformat(), 'synthetic': True,
              'provider': model.provider, 'model': model.model, 'before_version': baseline.PROMPT_VERSION,
              'after_version': PROMPT_VERSION, 'quality_claim': '응답 의미와 실행 적합성은 별도 검토 필요', 'cases': []}
    args.output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as temporary:
        with TestClient(create_app(db_path=Path(temporary) / 'contexts.db', llm_model=MockDecisionModel())) as client:
            for index, case in enumerate(scenarios['cases']):
                response = client.post('/products/' + case['product_id'] + '/context', json={
                    'seller_conditions': case['seller_conditions'], 'past_cases': case.get('past_cases', [])})
                response.raise_for_status()
                document = response.json()
                document['product'].update(case.get('product_overrides', {}))
                for evidence in document['evidence']:
                    if evidence['evidence_id'] in document['product']['evidence_refs']:
                        evidence['note'] = '합성 평가용 상품 자료. marketing-knowledge-scenarios.json 기준.'
                document['context_id'] = 'ctx_eval_' + hashlib.sha256(json.dumps(document,sort_keys=True).encode()).hexdigest()[:24]
                previous_case = next((item for item in previous['cases'] if item['id'] == case['id']), None) if previous else None
                if previous_case:
                    document = copy.deepcopy(previous_case['context'])
                context = Context.model_validate(document)
                item = {'id':case['id'], 'title':case['title'], 'context':document,
                        'review_points':case['review_points'], 'runs':{}}
                # Alternate order to reduce a constant ordering bias; one run is still only an exploratory check.
                variants = [('before',baseline.build_messages),('after',build_messages)]
                if previous_case:
                    item['runs']['before'] = copy.deepcopy(previous_case['runs']['before'])
                    variants = [('after',build_messages)]
                if index % 2: variants.reverse()
                for name, builder in variants:
                    messages = builder(context, policy)
                    attempts = []
                    result = None
                    status = 'validation_failed'
                    for number in range(policy.max_rewrites + 1):
                        sent = list(messages)
                        try:
                            reply = model.generate(sent)
                        except ProviderError as exc:
                            attempts.append({'messages':sent,'status':'provider_failed','error_code':exc.code})
                            status = 'provider_failed'
                            break
                        body, validation = check_output(reply.text, context, policy)
                        attempts.append({'messages':sent,'raw_output':reply.text,'validation':validation.model_dump(mode='json'),
                                         'usage':reply.usage.model_dump(mode='json'),'status':validation.status})
                        if validation.status == 'passed':
                            status = 'completed'
                            result = body.model_dump(mode='json')['result']
                            break
                        messages = messages + [{'role':'assistant','content':reply.text},
                            {'role':'user','content':'검증 실패 항목을 수정해 전체 JSON을 다시 작성하세요.\n' + validation.model_dump_json()}]
                    item['runs'][name] = {'status':status, 'result':result, 'attempts':attempts}
                    print(case['id'], name, status, 'attempts', len(attempts), flush=True)
                report['cases'].append(item)
                (args.output_dir / 'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
    lines = ['# 마케팅 판단 지식 적용 전후 비교', '',
             f"모델: {model.provider} / {model.model}. 프롬프트: {baseline.PROMPT_VERSION} → {PROMPT_VERSION}.", '',
             '합성 상황의 탐색 비교다. 각 조건의 단일 실행이며 코드 검증 통과가 응답 품질 개선의 증명은 아니다.', '']
    for item in report['cases']:
        lines.extend(['## ' + item['title'], '', '확인 기준: ' + ' / '.join(item['review_points']), ''])
        for name in ('before','after'):
            run = item['runs'][name]
            lines.extend(['### ' + ('적용 전' if name == 'before' else '적용 후'), '', '상태: ' + run['status'], ''])
            result = run['result']
            if result:
                if result['type'] == 'hold': lines.extend([result['message'], '', '필요 정보: ' + ' / '.join(result['required_information']), ''])
                for proposal in result.get('proposals', []):
                    lines.extend(['**' + proposal['title'] + '**', '', proposal['reason'], ''])
                    plan = proposal.get('execution_plan') or {}
                    for label, field in [('작업 위치','target'),('현재 원문','current_text'),('교체 문구','replacement_text'),('완료 기준','completion_check')]:
                        if plan.get(field): lines.extend([label + ': ' + plan[field], ''])
            else:
                last = run['attempts'][-1]
                lines.extend([last.get('error_code') or json.dumps(last.get('validation'),ensure_ascii=False), ''])
    (args.output_dir / 'review.md').write_text('\n'.join(lines))


if __name__ == '__main__':
    main()
