import copy
import json

from cmo_context.prompt_references import compact_reference_catalog, reference_catalog


def expand(catalogue):
    refs = []

    def walk(tree, parent):
        for key, value in tree.items():
            path = parent + '/' + key
            refs.append(path)
            if value is not True:
                walk(value, path)

    assert catalogue['format'] == 'json-pointer-tree-v1'
    walk(catalogue['paths'], '')
    return refs


def test_catalogue_preserves_all_actual_paths_and_original_data():
    metric = {'label': '同時購入', 'unit': '건', 'previous': None, 'recent': '3', 'status': 'partial'}
    document = {'product': {'a/b~c': '원문', '__proto__': '원자료 필드'},
                'analysis': {'customer_purchase': {'associations': {'pairs': [
                    {'metrics': {'pair_orders': metric}, 'seller_confirmation': {'can_introduce': 'yes'}},
                    {'metrics': {'pair_orders': metric}}]}}, 'marketing': {'metrics': {}}},
                'past_cases': []}
    before = copy.deepcopy(document)
    catalogue = compact_reference_catalog(document)
    assert sorted(expand(catalogue)) == sorted(reference_catalog(document))
    assert '/product/a~1b~0c' in expand(catalogue)
    assert '/analysis/customer_purchase/associations/pairs/1/metrics/pair_orders' in expand(catalogue)
    assert '/analysis/customer_purchase/associations/pairs/1/metrics/pair_orders/recent' not in expand(catalogue)
    assert document == before
    assert len(json.dumps(catalogue).encode()) < len(json.dumps(reference_catalog(document)).encode())


def test_empty_catalogue_does_not_invent_paths():
    assert expand(compact_reference_catalog({})) == []
