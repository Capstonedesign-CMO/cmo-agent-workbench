"""Import received case v0.5; retain v0.3 actions and frozen experiment inputs.

No model calls. No production writes. Runtime wording adaptations are local,
explicitly separated from the received case document and action definitions.
"""
from pathlib import Path
import copy
import hashlib
import json
import re

R = Path(__file__).resolve().parents[1]


def build():
    old = json.loads((R / 'config/decision-v2/catalog.v03.json').read_text())
    generated_dir = R / 'deploy/cloudflare/generated'
    generated_dir.mkdir(parents=True, exist_ok=True)
    (generated_dir / 'action-catalog-v03.mjs').write_text('// Generated from versioned configuration.\nexport const ACTION_CATALOG=' + json.dumps(old, ensure_ascii=False, separators=(',', ':')) + ';\n')
    source = R / 'config/decision-v2/sources/cases.v05.md'
    # A shared checkout contains normalized JSON; the received private document is optional.
    if not source.exists():
        current = json.loads((R / 'config/decision-v2/catalog.v05.json').read_text())
        (generated_dir / 'action-catalog-v05.mjs').write_text('// Generated from versioned configuration.\nexport const ACTION_CATALOG=' + json.dumps(current, ensure_ascii=False, separators=(',', ':')) + ';\n')
        print(json.dumps({'cases': 51, 'actions': 50, 'mode': 'normalized_config', 'model_calls': 0}))
        return
    rows, sources = {}, {}
    for line in source.read_text().splitlines():
        cells = [x.strip() for x in line.strip().strip('|').split('|')]
        if not line.startswith('|'):
            continue
        if re.fullmatch(r'[A-I]\d{2}', cells[0]) and len(cells) == 6:
            assert cells[0] not in rows
            rows[cells[0]] = cells
        elif re.fullmatch(r'(?:N|S|D|F)\d{2}', cells[0]) and len(cells) == 5:
            sources[cells[0]] = dict(zip(['id', 'type', 'title', 'claim', 'received_checked_at'], cells))
    assert len(rows) == 51
    out = copy.deepcopy(old)
    out.update(version='0.5', status='received_cases_with_inherited_actions',
               purpose='Received case v0.5 plus inherited Action v0.3 with explicit local SEO wording adjustments.',
               action_catalog_version='0.3+local-seo-review.1', model_calls=0,
               source_sha256=hashlib.sha256(source.read_bytes()).hexdigest(),
               provenance={'cases': str(source.relative_to(R)),
                           'actions': 'config/decision-v2/catalog.v03.json',
                           'received_action_v05': False,
                           'note': 'Both new attachments are case lists; only the second includes the completed change log.'})
    changed = []
    for case in out['case_catalog']['cases']:
        row = rows[case['id']]
        if case['name'] != row[1]:
            changed.append({'id': case['id'], 'field': 'name', 'before': case['name'], 'after': row[1]})
        case['name'], case['rule'] = row[1], row[2]
        case['received_data_description'], case['received_scope_description'] = row[3:5]
        case['basis'] = {'description': row[5], 'source_ids': re.findall(r'\b[NSDF]\d{2}\b', row[5]),
                         'numeric_thresholds': 'project_hypothesis_unless_explicitly_stated'}
    by_id = {c['id']: c for c in out['case_catalog']['cases']}
    by_id['G02']['jev'] = 'Only semantic relevance needs a model; lexical repeats/promotions/decorations are code review signals.'
    by_id['G03'].update(inputs=['product.seo.sellerTags', 'product.search_fields', 'product.store_name', 'restricted_tags'],
                       jev='Unrelated meaning remains unassessed without a separate evidence-backed semantic review.')
    out['case_catalog'].update(version='0.5', sources=sources)
    old_ct = next(a for a in old['actions'] if a['id'] == 'CT03')
    for action in out['actions']:
        action['definition_version'] = '0.3'
        if action['id'] == 'CT03':
            action.update(what='제한·브랜드/카테고리 중복·홍보성 태그를 정리하고, 근거가 확인된 관련 키워드만 보완할 때',
                          not_for='태그 개수가 적다는 이유만으로 추가하거나, 상품명에서 뺀 표현을 관련성 확인 없이 이동할 때',
                          local_revision='seo-review.1', inherited_definition=old_ct)
    out['runtime_changes'] = {
        'G02': 'Retain exact-token repeat review and add limited promotional/decorative patterns. No invented title-length cutoff.',
        'G03': 'Remove tag-count rule. Match captured tag text against captured restricted-tag checks, brand/category/store fields and limited promotional patterns.',
        'unknowns': 'No inferred semantic irrelevance, restricted-tag validity, category fitness or official ranking score.',
        'thresholds': 'Existing numerical policies remain hypotheses; no tuning from this import.',
        'actions': 'Same 50 Action IDs and Case links; CT03 guidance locally adapted, not a newly received action catalog.'}
    target = R / 'config/decision-v2/catalog.v05.json'
    target.write_text(json.dumps(out, ensure_ascii=False, indent=2) + '\n')
    generated = R / 'deploy/cloudflare/generated/action-catalog-v05.mjs'
    generated.parent.mkdir(parents=True, exist_ok=True)
    generated.write_text('// Generated by scripts/build_catalog_v05.py. Do not edit.\nexport const ACTION_CATALOG=' +
                         json.dumps(out, ensure_ascii=False, separators=(',', ':')) + ';\n')
    print(json.dumps({'cases': len(rows), 'actions': len(out['actions']), 'case_version': '0.5',
                      'action_version': out['action_catalog_version'], 'renamed': changed, 'model_calls': 0}, ensure_ascii=False))


if __name__ == '__main__':
    build()
