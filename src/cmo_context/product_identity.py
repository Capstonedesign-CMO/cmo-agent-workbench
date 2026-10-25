"""Scoped product identity; deterministic known-form checks plus independent review."""
import re
import unicodedata

FORMS = ('목각인형', '나무인형', '독서대', '수납함', '티테이블', '테이블', '키링', '열쇠고리', '십자가', '차걸이', '룸미러', '탁상용', '차량용')
def normalized(text):
    return re.sub(r'\s', '', unicodedata.normalize('NFKC', str(text or '')))
MATERIALS = ('원목', '월넛', '오크', '느티나무', 'LDPE', '백금도금', '오닉스', '올리브', '장미목', '홍대추')
def material_evidence(document):
    lines = str(document.get('product', {}).get('detail_text') or '').splitlines()
    sections = []
    for i, line in enumerate(lines):
        match = re.match(r'^\s*(?:소재|재료)\s*(?:[:：]\s*(.*))?$', line)
        if not match: continue
        if (match.group(1) or '').strip(): sections.append(line)
        else:
            block = []
            for item in lines[i + 1:i + 4]:
                if not item.strip() or re.match(r'^(?:크기|사이즈|주의|배송|월~금)', item.strip()): break
                block.append(item)
            if block: sections.append(line + '\n' + '\n'.join(block))
    return {'source_ref': '/product/detail_text', 'explicit': bool(sections), 'excerpts': sections}
def product_identity(document):
    p = document.get('product', {})
    return {'product_id': p.get('product_id'), 'name': p.get('name', ''), 'name_ref': '/product/name', 'detail_ref': '/product/detail_text',
            'primary_forms': [t for t in FORMS if t in normalized(p.get('name'))], 'material_evidence': material_evidence(document),
            'scope': '선택 상품의 이름·상세 원문만 상품 정체성의 근거입니다. 브랜드 공통 설명·증정품·관련 상품·마케팅 사례는 이 상품의 형태가 아닙니다.'}
PRODUCT_IDENTITY_GUIDANCE = '\n상품 정체성 대조: decision_scope.product_identity의 선택 상품을 분석합니다. 프롬프트의 지침·예시·다른 상품·함께 구매 상품·증정품의 이름이나 형태를 선택 상품의 속성으로 옮기지 마세요. 새 상품 형태·재료·용도는 /product/name 또는 이 상품을 설명하는 /product/detail_text의 실제 구절로 확인해야 합니다. 관련 상품·증정품은 별도 대상으로 명시합니다. replacement_text뿐 아니라 title·reason·steps·실행 전 확인·완료 기준도 같은 상품과 일치해야 합니다. 확인하지 않은 형태를 판매자에게 다시 확인하게 넘기지 말고 그 표현을 제거하세요. SEO 제목·설명·태그는 오류가 있을 수 있는 편집 대상이며 상품 사실의 독립 근거가 아닙니다. 소재·재료 명시 구절을 우선하고 브랜드 소개의 나무·공방 문구를 개별 상품 소재로 옮기지 마세요. 옵션별 소재·크기·도금·혜택은 해당 옵션에만 연결하고 모든 옵션에 일반화하지 마세요.'
IDENTITY_REVIEW_GUIDANCE = '\n생성 지침에 나온 단어는 상품의 사실이 아닙니다. product_identity.name과 evidence의 선택 상품 원문을 기준으로 변경 문구와 실행 안내의 상품 형태·재료·용도를 각각 독립적으로 대조하세요. source_facts는 기존 문구 보존 검사이며 새 표현의 사실 검사를 대체하지 않습니다. source_facts를 모두 보존해도 근거 없는 형태·속성이 추가되면 grounding을 낮게 평가하고 해당 표현을 findings에 인용하세요. 브랜드 공통 문단·관련 상품·증정품의 속성으로 선택 상품을 바꾸면 안 됩니다. material_evidence가 있으면 그 소재·재료 명시 구절을 우선 대조하세요. 기존 SEO·태그와 소재 원문이 충돌하면 SEO·태그를 새 주장 근거로 인정하지 않습니다. 나무 공방이라는 브랜드 설명만으로 이 상품이 원목이라고 판단하지 마세요. 옵션별 속성도 모든 옵션에 일반화하면 안 됩니다. findings에는 해결되지 않은 실제 품질 결함만 적고, 이미 가설로 표시한 내용에 대한 일반적인 주의사항은 넣지 마세요. 근거 없는 새 특징은 grounding을 통과점수 미만으로 평가하세요. 점수와 무관하게 근거 결함을 인용한 finding은 재작성 대상입니다.'
def identity_checks(result, document, issue):
    p = document.get('product', {})
    known = normalized(p.get('name', '') + '\n' + p.get('detail_text', ''))
    material = material_evidence(document)
    material_source = normalized('\n'.join(material['excerpts'])) if material['explicit'] else known
    pairs = ((document.get('analysis', {}).get('customer_purchase') or {}).get('associations') or {}).get('pairs', [])
    companions = [pair.get('companion_product', {}).get('name') for pair in pairs]
    prose = {'statement', 'title', 'reason', 'steps', 'intended_outcome', 'replacement_text', 'target', 'checks_before_execution', 'completion_check'}
    def walk(node, path='/result', check=False):
        if isinstance(node, dict):
            for key, value in node.items(): walk(value, path + '/' + key, key in prose)
        elif isinstance(node, list):
            for i, value in enumerate(node): walk(value, path + '/' + str(i), check)
        elif check and isinstance(node, str):
            seo = path.endswith('/execution_plan/replacement_text') and result['proposals'][int(path.split('/')[3])]['execution_plan'].get('current_text_ref') == '/product/seo/pageTitle'
            text = node
            if not seo:
                for name in companions:
                    if name: text = text.replace(name, '')
            support = normalized(p.get('name')) if seo else known
            for term in FORMS:
                if term in normalized(text) and term not in support:
                    issue('UNSUPPORTED_FACT', path, '선택 상품의 원문에서 확인되지 않은 상품 형태·용도: ' + term + '. 다른 상품·지침의 표현을 옮기지 마세요')
            if seo:
                for term in MATERIALS:
                    if term in normalized(text) and term not in material_source:
                        issue('UNSUPPORTED_FACT', path, '선택 상품 소재 근거와 일치하지 않는 표현: ' + term + '. 소재·재료 명시 구절을 우선하며 SEO·태그·브랜드 문단은 소재 근거가 아닙니다')
    walk(result)


def revalidate_stored_identity(record, document):
    if record.get('status') != 'completed' or (record.get('result') or {}).get('type') != 'proposals':
        return record
    issues = []
    identity_checks(record['result'], document, lambda code, path, message: issues.append({'code': code, 'path': path, 'message': message}))
    return {**record, 'status': 'validation_failed', 'result': None, 'validation': {'status': 'failed', 'issues': issues}} if issues else record
