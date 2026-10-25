"""Reference hints for generation; validation still resolves the original Context."""


def reference_catalog(document: dict) -> list[str]:
    refs = []

    def walk(node, path):
        refs.append(path)
        if isinstance(node, list) and path in ("/analysis/customer_purchase/associations/pairs", "/analysis/channel_response/items"):
            for i, value in enumerate(node):
                walk(value, path + "/" + str(i))
            return
        if not isinstance(node, dict) or {"label", "unit", "previous"}.issubset(node):
            return
        for key, value in node.items():
            walk(value, path + "/" + key.replace("~", "~0").replace("/", "~1"))

    for root in ("product", "analysis", "seller_conditions", "operation_events",
                 "data_quality", "past_cases", "missing_information"):
        if root in document:
            walk(document[root], "/" + root)
    return refs


def compact_reference_catalog(document: dict) -> dict:
    """Lossless prefix tree; internal nodes and leaves are catalogue paths."""
    paths = {}
    for ref in reference_catalog(document):
        segments = ref[1:].split("/")
        node = paths
        for i, key in enumerate(segments):
            if i == len(segments) - 1:
                node.setdefault(key, True)
            else:
                if key not in node or node[key] is True:
                    node[key] = {}
                node = node[key]
    return {"format": "json-pointer-tree-v1", "paths": paths}
