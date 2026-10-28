"""Provider-independent planning boundaries for the isolated decision experiment.

No model client, credential reader, database, or store execution lives here.
Existing production flows are not redirected by importing this module.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, field
from hashlib import sha256
import json
import math
from types import MappingProxyType
from typing import Any, Callable, Mapping, Protocol, Sequence

PAYLOAD_KINDS = frozenset({'setting_change', 'operational_task', 'content_task',
                          'observation', 'clarification', 'data_check'})
FAMILIES = frozenset({'AD', 'PR', 'CT', 'CH', 'OP', 'OB'})
PAYLOAD_REQUIRED = {
    'setting_change': {'target', 'proposal'},
    'operational_task': {'steps'},
    'content_task': {'brief'},
    'observation': {'metrics', 'review_after_days'},
    'clarification': {'question'},
    'data_check': {'checks'},
}


def _freeze(value: Any) -> Any:
    if isinstance(value, Mapping):
        return MappingProxyType({k: _freeze(v) for k, v in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(_freeze(v) for v in value)
    return value


def _plain(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {k: _plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(v) for v in value]
    return value


def digest(value: Any) -> str:
    return sha256(json.dumps(_plain(value), sort_keys=True, ensure_ascii=False,
                             allow_nan=False, separators=(',', ':')).encode()).hexdigest()


@dataclass(frozen=True)
class Context:
    context_id: str
    subject_id: str
    catalog_version: str
    facts: Mapping[str, Any]
    evidence_refs: tuple[str, ...]
    assigned_cases: tuple[str, ...]
    subject_kind: str = 'product'

    def __post_init__(self):
        if not all((self.context_id, self.subject_id, self.catalog_version)):
            raise ValueError('MISSING_CONTEXT_IDENTITY')
        if self.subject_kind not in {'product', 'store', 'ad_group'}:
            raise ValueError('SUBJECT_KIND')
        if len(set(self.evidence_refs)) != len(self.evidence_refs):
            raise ValueError('DUPLICATE_EVIDENCE')
        if not all(isinstance(x, str) and x for x in self.evidence_refs):
            raise ValueError('INVALID_EVIDENCE')
        object.__setattr__(self, 'evidence_refs', tuple(self.evidence_refs))
        object.__setattr__(self, 'assigned_cases', tuple(self.assigned_cases))
        # Reject non-JSON data and detach from the caller before freezing.
        json.dumps(self.facts, allow_nan=False)
        object.__setattr__(self, 'facts', _freeze(deepcopy(dict(self.facts))))


@dataclass(frozen=True)
class Candidate:
    action_id: str
    family: str
    name: str
    case_ids: tuple[str, ...]
    evidence_refs: tuple[str, ...]
    required_facts: tuple[str, ...]
    payload_kind: str
    payload: Mapping[str, Any]
    follow_up: Mapping[str, Any]
    priority: int = 100
    subject_kind: str = 'product'

    def __post_init__(self):
        if self.family not in FAMILIES or not self.action_id.startswith(self.family):
            raise ValueError('ACTION_FAMILY')
        if self.payload_kind not in PAYLOAD_KINDS:
            raise ValueError('PAYLOAD_KIND')
        if not PAYLOAD_REQUIRED[self.payload_kind].issubset(self.payload):
            raise ValueError('MISSING_TYPED_PAYLOAD')
        if not self.case_ids or not self.evidence_refs or not self.follow_up:
            raise ValueError('MISSING_ACTION_BASIS')
        if type(self.priority) is not int:
            raise ValueError('PRIORITY_TYPE')
        if 'kind' in self.payload:
            raise ValueError('RESERVED_PAYLOAD_KIND')
        for key in ('case_ids', 'evidence_refs', 'required_facts'):
            object.__setattr__(self, key, tuple(getattr(self, key)))
        json.dumps([dict(self.payload), dict(self.follow_up)], allow_nan=False)
        object.__setattr__(self, 'payload', _freeze(deepcopy(dict(self.payload))))
        object.__setattr__(self, 'follow_up', _freeze(deepcopy(dict(self.follow_up))))


@dataclass(frozen=True)
class SelectionRequest:
    """Same request for every selector. Evaluation labels never enter this type."""
    context: Context
    candidates: tuple[Candidate, ...]
    max_actions: int

    @property
    def fingerprint(self) -> str:
        return digest({
            'context_id': self.context.context_id,
            'subject': [self.context.subject_kind, self.context.subject_id],
            'catalog_version': self.context.catalog_version,
            'facts': self.context.facts,
            'evidence_refs': self.context.evidence_refs,
            'assigned_cases': self.context.assigned_cases,
            'max_actions': self.max_actions,
            'candidates': [{
                'action_id': c.action_id, 'name': c.name, 'family': c.family,
                'case_ids': c.case_ids, 'required_facts': c.required_facts,
                'subject_kind': c.subject_kind,
                'payload_kind': c.payload_kind, 'payload': c.payload,
                'evidence_refs': c.evidence_refs, 'priority': c.priority,
                'follow_up': c.follow_up,
            } for c in self.candidates],
        })


class Selector(Protocol):
    name: str

    def select(self, request: SelectionRequest) -> Sequence[str]: ...


@dataclass
class PrioritySelector:
    """Deterministic engineering reference; priority is not marketing ground truth."""
    name: str = 'rule_priority'

    def select(self, request):
        return tuple(c.action_id for c in sorted(
            request.candidates, key=lambda c: (c.priority, c.action_id))[:request.max_actions])


@dataclass
class FunctionSelector:
    """Boundary for a rule, GPT/Jev client or stored response, supplied by the caller."""
    name: str
    callback: Callable[[SelectionRequest], Sequence[str]]

    def select(self, request):
        return self.callback(request)


def eligibility(candidate: Candidate, context: Context) -> tuple[str, ...]:
    reasons = []
    if candidate.subject_kind != context.subject_kind:
        reasons.append('SUBJECT_SCOPE')
    if not set(candidate.case_ids).intersection(context.assigned_cases):
        reasons.append('CASE_NOT_ASSIGNED')
    if not set(candidate.evidence_refs).issubset(context.evidence_refs):
        reasons.append('UNBOUND_EVIDENCE')
    for key in candidate.required_facts:
        value = context.facts.get(key)
        if value is not True:
            reasons.append(('UNKNOWN:' if value is None else 'UNSATISFIED:') + key)
    return tuple(reasons)


def plan(context: Context, candidates: Sequence[Candidate], selector: Selector,
         *, max_actions: int = 1) -> dict:
    """Shared precheck, replaceable selection, shared final check and assembly."""
    if type(max_actions) is not int or not 1 <= max_actions <= 5:
        raise ValueError('MAX_ACTIONS')
    if len({c.action_id for c in candidates}) != len(candidates):
        raise ValueError('DUPLICATE_CANDIDATE')
    eligible, excluded = [], []
    for candidate in candidates:
        reasons = eligibility(candidate, context)
        if reasons:
            excluded.append({'action_id': candidate.action_id, 'reasons': list(reasons)})
        else:
            eligible.append(candidate)
    request = SelectionRequest(context, tuple(eligible), max_actions)
    if len(eligible) <= 1:
        chosen = tuple(c.action_id for c in eligible)
        route = 'code_no_candidate' if not eligible else 'code_single_candidate'
    else:
        raw = selector.select(request)
        if isinstance(raw, (str, bytes)) or not isinstance(raw, (list, tuple)):
            raise ValueError('SELECTOR_OUTPUT_TYPE')
        chosen = tuple(raw)
        route = 'selector'
    ids = {c.action_id: c for c in eligible}
    if any(type(x) is not str for x in chosen):
        raise ValueError('SELECTOR_ID_TYPE')
    if len(chosen) != len(set(chosen)) or len(chosen) > max_actions:
        raise ValueError('SELECTOR_CARDINALITY')
    if any(x not in ids for x in chosen):
        raise ValueError('SELECTED_INELIGIBLE_ACTION')
    recommendations = []
    for action_id in chosen:
        c = ids[action_id]
        # Final validation remains shared, independent of selector identity.
        if eligibility(c, context):
            raise ValueError('FINAL_PRECONDITION_FAILURE')
        recommendations.append({
            'action_id': action_id, 'family': c.family, 'name': c.name,
            'case_ids': list(c.case_ids), 'evidence_refs': list(c.evidence_refs),
            'preconditions_checked': list(c.required_facts),
            'payload': {'kind': c.payload_kind, **_plain(c.payload)},
            'follow_up': _plain(c.follow_up),
            'approval_required': c.family not in {'OB'},
            'execution_authority': 'preview_only',
        })
    return {
        'schema_version': 'cmo.recommendation.experimental.v1',
        'catalog_version': context.catalog_version, 'context_id': context.context_id,
        'subject': {'kind': context.subject_kind, 'id': context.subject_id},
        'recommendations': recommendations, 'excluded_actions': excluded,
        'status': 'proposed' if recommendations else 'needs_review',
        'trace': {'route': route, 'selector': selector.name if route == 'selector' else None,
                  'request_fingerprint': request.fingerprint},
    }


@dataclass(frozen=True)
class AcceptanceSpec:
    """Predeclared acceptance policy. Kept outside Context/SelectionRequest."""
    acceptable: frozenset[str]
    conditional: Mapping[str, tuple[str, ...]]
    forbidden: frozenset[str]
    rationale: str
    required_any_of: tuple[frozenset[str], ...] = field(default_factory=tuple)

    def __post_init__(self):
        conditional = set(self.conditional)
        if self.acceptable.intersection(conditional) or (self.acceptable | conditional).intersection(self.forbidden):
            raise ValueError('OVERLAPPING_LABELS')
        if not self.rationale:
            raise ValueError('MISSING_LABEL_RATIONALE')
        object.__setattr__(self, 'conditional', _freeze(dict(self.conditional)))


def assess(bundle: dict, spec: AcceptanceSpec, context: Context) -> dict:
    if bundle['context_id'] != context.context_id or bundle['catalog_version'] != context.catalog_version:
        raise ValueError('EVALUATION_CONTEXT_MISMATCH')
    selected = {r['action_id'] for r in bundle['recommendations']}
    accepted = set(spec.acceptable)
    conditional_results = {}
    for action_id, keys in spec.conditional.items():
        passed = all(context.facts.get(key) is True for key in keys)
        conditional_results[action_id] = passed
        if passed:
            accepted.add(action_id)
    covered = all(selected.intersection(group) for group in spec.required_any_of)
    return {
        'set_success': bool(selected) and selected.issubset(accepted) and covered,
        'forbidden_selected': sorted(selected.intersection(spec.forbidden)),
        'outside_accepted_set': sorted(selected.difference(accepted)),
        'required_groups_covered': covered, 'conditional_requirements': conditional_results,
        'label_basis': spec.rationale,
        'interpretation': 'developer-defined candidate reasonableness; not expert optimality or business impact',
    }


class Forecaster(Protocol):
    name: str

    def predict(self, history: tuple[float, ...], horizon: int) -> Sequence[float]: ...


@dataclass
class FunctionForecaster:
    name: str
    callback: Callable[[tuple[float, ...], int], Sequence[float]]

    def predict(self, history, horizon):
        return self.callback(history, horizon)


def evaluate_forecast(history: Sequence[float], observed: Sequence[float],
                      forecaster: Forecaster) -> dict:
    """Untouched held-out observations; only negative predictions are clipped.

    The adapter receives history and horizon, never the held-out observations.
    Missing observations fail closed instead of silently becoming zero.
    """
    for value in (*history, *observed):
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
            raise ValueError('INVALID_OR_MISSING_OBSERVATION')
    if not history or not observed:
        raise ValueError('EMPTY_FORECAST_WINDOW')
    past, actual = tuple(history), tuple(observed)
    raw = tuple(forecaster.predict(past, len(actual)))
    if len(raw) != len(actual) or any(type(x) not in (int, float) or not math.isfinite(x) for x in raw):
        raise ValueError('INVALID_FORECAST')
    prediction = tuple(max(0., x) for x in raw)
    error = tuple(p-y for p, y in zip(prediction, actual))
    return {
        'method': forecaster.name, 'actual': list(actual), 'prediction': list(prediction),
        'daily_mae': sum(abs(x) for x in error)/len(error),
        'daily_rmse': math.sqrt(sum(x*x for x in error)/len(error)),
        'total_abs_error': abs(sum(prediction)-sum(actual)),
        'truth_sha256': digest(actual), 'truth_outlier_policy': 'none',
        'negative_predictions_clipped': sum(x < 0 for x in raw),
    }
