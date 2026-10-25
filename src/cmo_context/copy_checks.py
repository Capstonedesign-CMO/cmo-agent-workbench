"""Source-bound numeric and explicitly protected phrase preservation."""
import re
import unicodedata

def compact(value):
    return re.sub(r'[\s,]', '', unicodedata.normalize('NFKC', str(value or ''))).lower()

def copy_numbers(text):
    clean = re.sub(r'^\s*\d+[.)]\s+', '', str(text or ''), flags=re.M)
    return list(dict.fromkeys(compact(x) for x in re.findall(r'[+-]?\d[\d,]*(?:\.\d+)?\s*(?:개월|시간|퍼센트|원|개|일|달|주|%|명|건|년|월)?', clean)))


def target_prose_without_source_quotes(plan, document, resolve):
    text = str((plan or {}).get('target') or '')
    ref = (plan or {}).get('current_text_ref')
    if not isinstance(ref, str) or not ref.startswith('/'):
        return text
    try:
        source = resolve(document, ref)
    except (KeyError, IndexError, TypeError, ValueError):
        return text
    current = plan.get('current_text')
    if not isinstance(source, str) or not current or current not in source:
        return text

    def remove_verified(match):
        excerpt = next(v for v in match.groups()[1:] if v is not None)
        return '' if len(excerpt) >= 4 and excerpt in current else match.group(0)

    return re.sub(r'''(['"])(.*?)\1|“([^”]+)”|‘([^’]+)’''', remove_verified, text)

def check_copy(plan, document, config, path, issue, resolve):
    if plan.mode != 'change' or not plan.replacement_text:
        return
    original, target = plan.current_text or '', plan.replacement_text
    valid = False
    try:
        source = resolve(document, plan.current_text_ref)
        valid = isinstance(source, str) and bool(original) and original in source
    except (KeyError, IndexError, TypeError, ValueError, AttributeError):
        pass
    before, after = copy_numbers(original) if valid else [], copy_numbers(target)
    numeric_text = target
    for pair in ((document.get('analysis', {}).get('customer_purchase') or {}).get('associations') or {}).get('pairs', []):
        name = pair.get('companion_product', {}).get('name')
        if isinstance(name, str) and len(name) >= 4:
            numeric_text = numeric_text.replace(name, '')
    for n in copy_numbers(numeric_text) if config.allow_source_numbers else after:
        if not config.allow_source_numbers or n not in before:
            issue('UNSUPPORTED_FACT', path + '/replacement_text', '변경 문구의 수치·단위를 확보한 원문에서 확인할 수 없음: ' + n)
    if valid and config.preserve_source_numbers:
        for n in before:
            if n not in after:
                issue('FACT_LOSS', path + '/replacement_text', '원문의 수치·단위가 변경 문구에서 빠짐: ' + n)
    if valid:
        for term in config.protected_terms:
            if compact(term) in compact(original) and compact(term) not in compact(target):
                issue('FACT_LOSS', path + '/replacement_text', '원문에서 보존하도록 지정한 조건·혜택이 빠짐: ' + term)
