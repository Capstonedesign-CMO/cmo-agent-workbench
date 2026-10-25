"""Gemini request schema derived from the shared decision contract."""
from .prompts import strict_schema

DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite'


def gemini_schema() -> dict:
    source = strict_schema()
    definitions = source.get('$defs', {})
    # Bound follow-up metrics directly. Expanding every nested list bound in this
    # union exceeds Gemini's structured-output complexity; other bounds remain
    # described to the model and enforced by the independent output harness.
    allowed = {'type', 'description', 'enum', 'properties', 'required', 'items', 'anyOf', 'format'}

    def convert(node, field=None):
        if '$ref' in node:
            name = node['$ref'].removeprefix('#/$defs/')
            return convert(definitions[name])
        result = {key: value for key, value in node.items() if key in allowed}
        if field == 'follow_up_metric_refs':
            result.update({key: node[key] for key in ('minItems', 'maxItems') if key in node})
        hints = []
        if 'pattern' in node: hints.append('문자열 형식: ' + node['pattern'])
        for key, label in [('minItems', '최소 항목 수'), ('maxItems', '최대 항목 수'), ('minLength', '최소 글자 수'), ('maxLength', '최대 글자 수')]:
            if key in node: hints.append(label + ': ' + str(node[key]))
        if hints: result['description'] = (result.get('description', '') + ' ' + '; '.join(hints)).strip()
        if 'const' in node:
            result['enum'] = [node['const']]
        if 'properties' in result:
            result['properties'] = {key: convert(value, key) for key, value in result['properties'].items()}
        for key in ('items', 'additionalProperties'):
            if isinstance(result.get(key), dict): result[key] = convert(result[key])
        if 'anyOf' in result:
            branches = [convert(branch) for branch in result['anyOf']]
            # Decimal values stay strings to avoid lossy JSON floating-point conversion.
            if {'string', 'number'} <= {branch.get('type') for branch in branches}:
                branches = [branch for branch in branches if branch.get('type') != 'number']
            flattened = []
            for branch in branches:
                if set(branch) == {'anyOf'}: flattened.extend(branch['anyOf'])
                else: flattened.append(branch)
            if len(flattened) == 1: result.update(flattened[0]); result.pop('anyOf', None)
            else: result['anyOf'] = flattened
        return result

    return convert(source)


def gemini_request(messages: list[dict[str, str]], max_output_tokens: int = 4096, *, schema: dict | None = None) -> dict:
    systems = [message['content'] for message in messages if message['role'] == 'system']
    contents = []
    for message in messages:
        if message['role'] == 'system': continue
        if message['role'] not in {'user', 'assistant'}: raise ValueError('unsupported role')
        contents.append({'role': 'model' if message['role'] == 'assistant' else 'user',
                         'parts': [{'text': message['content']}]})
    return {'systemInstruction': {'parts': [{'text': '\n\n'.join(systems)}]},
            'contents': contents, 'generationConfig': {
                'maxOutputTokens': max_output_tokens,
                'responseFormat': {'text': {'mimeType': 'APPLICATION_JSON', 'schema': schema or gemini_schema()}}}}
