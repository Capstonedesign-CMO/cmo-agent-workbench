"""Deterministic checks, not a judge of every natural-language marketing claim."""
import hashlib
import json
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path

from pydantic import Field, ValidationError, field_validator

from .decision_contract import DecisionLLMResult, OutputIssue, OutputValidation
from .models import Context, Contract
from .output_contract import ActionCode, ConditionKey


class ActionRule(Contract):
    required_conditions: list[ConditionKey]
    requires_ad_data: bool = False


class OutputPolicy(Contract):
    version: str
    max_rewrites: int = Field(ge=0, le=2)
    actions: dict[ActionCode, ActionRule]

    @field_validator("actions")
    @classmethod
    def nonempty_actions(cls, value):
        if not value:
            raise ValueError("action policy is empty")
        return value


def load_output_policy(path: Path) -> tuple[OutputPolicy, str]:
    raw = path.read_bytes()
    return OutputPolicy.model_validate_json(raw), hashlib.sha256(raw).hexdigest()


def resolve_pointer(document, pointer: str):
    if not pointer.startswith("/"):
        raise KeyError(pointer)
    for part in pointer[1:].split("/"):
        key = part.replace("~1", "/").replace("~0", "~")
        if isinstance(document, list):
            if not re.fullmatch(r"0|[1-9][0-9]*", key):
                raise KeyError(pointer)
            document = document[int(key)]
        elif isinstance(document, dict):
            document = document[key]
        else:
            raise KeyError(pointer)
    return document


def check_output(raw: str, context: Context, policy: OutputPolicy):
    issues = []

    def issue(code, path, message):
        issues.append(OutputIssue(code=code, path=path, message=message))

    try:
        body = DecisionLLMResult.model_validate_json(raw)
    except ValidationError as exc:
        # Do not echo unknown raw values from model output into error messages.
        for error in exc.errors(include_input=False, include_context=False, include_url=False)[:10]:
            issue("SCHEMA_INVALID", "/" + "/".join(map(str, error["loc"])), error["type"])
        return None, OutputValidation(status="failed", issues=issues)

    document = context.model_dump(mode="json")
    result = body.result.model_dump(mode="json")
    evidence = {e.evidence_id for e in context.evidence}

    def visit(node, path="/result"):
        if isinstance(node, dict):
            for i, pointer in enumerate(node.get("context_refs", [])):
                try:
                    resolve_pointer(document, pointer)
                except (KeyError, IndexError, ValueError, TypeError):
                    issue("UNKNOWN_REFERENCE", f"{path}/context_refs/{i}", "현재 Context에 없는 연결값")
            for i, ref in enumerate(node.get("evidence_refs", [])):
                if ref not in evidence:
                    issue("UNKNOWN_REFERENCE", f"{path}/evidence_refs/{i}", "현재 Context에 없는 근거 ID")
            for key, value in node.items():
                visit(value, path + "/" + key)
        elif isinstance(node, list):
            for i, value in enumerate(node):
                visit(value, path + "/" + str(i))

    visit(result)
    if body.result.type == "proposals":
        for i, observation in enumerate(body.result.observations):
            for j, claim in enumerate(observation.numeric_claims):
                path = f"/result/observations/{i}/numeric_claims/{j}"
                try:
                    metric = resolve_pointer(document, claim.metric_ref)
                    expected = metric[claim.field]
                    expected_unit = "%" if claim.field == "change_percent" else metric["unit"]
                    if expected is None or isinstance(expected, bool) or Decimal(str(expected)) != claim.value or expected_unit != claim.unit:
                        issue("VALUE_MISMATCH", path, "수치 또는 단위가 Context와 다름")
                    if claim.metric_ref not in observation.context_refs:
                        issue("UNKNOWN_REFERENCE", path, "수치의 지표를 observation.context_refs에도 연결해야 함")
                    if not set(metric.get("evidence_refs", [])).issubset(observation.evidence_refs):
                        issue("UNKNOWN_REFERENCE", path, "수치의 근거 ID가 observation.evidence_refs에 누락됨")
                except (KeyError, IndexError, ValueError, TypeError, InvalidOperation):
                    issue("UNKNOWN_REFERENCE", path, "계산 지표가 아닌 수치 연결값")
        for i, proposal in enumerate(body.result.proposals):
            path = f"/result/proposals/{i}"
            rule = policy.actions.get(proposal.action_code)
            if rule is None:
                issue("UNSUPPORTED_ACTION", path, "출력 정책에서 허용하지 않은 행동")
                continue
            for key in rule.required_conditions:
                if getattr(context.seller_conditions, key) is None:
                    issue("MISSING_CONDITION", path, "대응에 필요한 조건 미확보: " + key)
            if rule.requires_ad_data and context.analysis.advertising.status == "unavailable":
                issue("CONDITION_CONFLICT", path, "상품과 연결된 광고 자료가 없음")
            budget = proposal.parameters.budget_change_won
            price = proposal.parameters.price_won
            if proposal.action_code == "ADJUST_AD_BUDGET":
                if budget is None or budget == 0:
                    issue("MISSING_CONDITION", path, "광고비 변경액이 필요함")
                elif budget > 0:
                    allowed = context.seller_conditions.advertising_budget_won
                    capacity = context.seller_conditions.additional_weekly_capacity
                    if allowed is None or capacity is None:
                        issue("MISSING_CONDITION", path, "증액 전 추가 예산과 공급 여력 확인 필요")
                    elif budget > allowed or capacity <= 0:
                        issue("CONDITION_CONFLICT", path, "증액이 추가 예산 또는 공급 여력과 충돌")
            elif budget is not None:
                issue("CONDITION_CONFLICT", path, "광고비 변경액과 행동 코드가 맞지 않음")
            if proposal.action_code == "ADJUST_PRICE" and price is None:
                issue("MISSING_CONDITION", path, "가격 변경안에 변경 가격이 필요함")
            elif proposal.action_code != "ADJUST_PRICE" and price is not None:
                issue("CONDITION_CONFLICT", path, "변경 가격과 행동 코드가 맞지 않음")

    # Numbers must be in typed claims/parameters; UI reads their associated metrics.
    # This deliberately restricts digit-bearing prose rather than claiming to verify all prose.
    prose_keys = {"statement", "verification_needed", "title", "reason", "steps",
                  "intended_outcome", "limitations", "message", "required_information"}

    def check_prose(node, path="/result", prose=False):
        if isinstance(node, dict):
            for key, value in node.items():
                check_prose(value, path + "/" + key, key in prose_keys)
        elif isinstance(node, list):
            for i, value in enumerate(node):
                check_prose(value, path + "/" + str(i), prose)
        elif prose and isinstance(node, str) and re.search(r"[0-9]", node):
            issue("UNBOUND_NUMBER", path, "자유 문장에 숫자를 쓰지 않고 numeric_claims 또는 parameters로 전달")

    check_prose(result)
    return body, OutputValidation(status="failed" if issues else "passed", issues=issues)
