import hashlib
import json
from decimal import Decimal
from pathlib import Path
from typing import Any

from pydantic import Field, model_validator

from .models import Contract, MissingInformation, SellerConditions, Signal


class Requirement(Contract):
    key: str
    reason: str
    on_signals: list[str]
    blocks: list[str]


class Constraint(Contract):
    key: str
    equals: str | int | bool
    blocks: list[str]


class DomainPolicy(Contract):
    version: str
    comparison_days: int = Field(ge=7, le=180)
    short_days: int = Field(ge=1, le=28)
    max_detail_chars: int = Field(ge=100, le=50000)
    max_past_cases: int = Field(ge=0, le=20)
    minimum_previous_quantity: Decimal = Field(ge=0)
    quantity_decline_percent: Decimal = Field(ge=-100, le=0)
    large_order_share_percent: Decimal = Field(ge=0, le=100)
    ranking_weights: dict[str, Decimal]
    condition_requirements: list[Requirement]
    condition_constraints: list[Constraint]
    domain_rules: list[dict[str, Any]]
    marketing_plan: dict[str, Any] | None = None

    @model_validator(mode="after")
    def validate_requirements(self):
        if self.marketing_plan is not None:
            from .marketing import validate_plan
            validate_plan(self.marketing_plan)
        if self.short_days > self.comparison_days:
            raise ValueError("short_days exceeds comparison_days")
        for row in [*self.condition_requirements, *self.condition_constraints]:
            if row.key not in SellerConditions.model_fields:
                raise ValueError("unknown condition key: " + row.key)
        if any(v < 0 for v in self.ranking_weights.values()):
            raise ValueError("ranking weight must be nonnegative")
        return self


def load_policy(path: Path) -> tuple[DomainPolicy, str]:
    body = json.loads(path.read_text())
    policy = DomainPolicy.model_validate(body)
    digest = hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:24]
    return policy, digest


def missing_information(policy: DomainPolicy, conditions: SellerConditions,
                        signals: list[Signal]) -> list[MissingInformation]:
    codes = {s.code for s in signals}
    result = []
    for row in policy.condition_requirements:
        matching = sorted(codes.intersection(row.on_signals))
        if (not row.on_signals or matching) and getattr(conditions, row.key) is None:
            result.append(MissingInformation(key=row.key, reason=row.reason,
                                             related_signals=matching, blocks=row.blocks))
    from .marketing import question_missing, plan
    result.extend(MissingInformation.model_validate(r) for r in question_missing(plan(policy),conditions.model_dump(mode="json"),codes))
    return result


def constrained_actions(policy: DomainPolicy, conditions: SellerConditions) -> list[str]:
    result = []
    for row in policy.condition_constraints:
        value = getattr(conditions, row.key)
        if value is not None and value == row.equals:
            result.extend(row.blocks)
    from .marketing import question_constraints
    result.extend(question_constraints(conditions.model_dump(mode="json")))
    return result
