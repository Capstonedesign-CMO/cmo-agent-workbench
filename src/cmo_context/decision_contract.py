"""Decision generation contract: seller questions are answered before this call."""
from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .models import Context, Contract, DecimalNumber
from .output_contract import ContextRef, HoldResult, Hypothesis, Observation, Proposal


class MetricClaim(Contract):
    metric_ref: ContextRef
    field: Literal["previous", "recent", "difference", "change_percent"]
    value: DecimalNumber
    unit: str = Field(min_length=1)


class DecisionObservation(Observation):
    numeric_claims: list[MetricClaim] = Field(default_factory=list, max_length=8)


class ActionParameters(Contract):
    budget_change_won: DecimalNumber | None = None
    price_won: DecimalNumber | None = Field(default=None, ge=0)


class ExecutionPlan(Contract):
    mode: Literal["change", "check"]
    target: str = Field(min_length=1, max_length=300)
    context_refs: list[ContextRef] = Field(min_length=1, max_length=8)
    current_text_ref: ContextRef | None = None
    current_text: str | None = Field(default=None, min_length=1, max_length=1500)
    replacement_text: str | None = Field(default=None, min_length=1, max_length=1500)
    checks_before_execution: list[str] = Field(max_length=4)
    completion_check: str = Field(min_length=1, max_length=500)
    record_fields: list[str] = Field(min_length=1, max_length=5)
    follow_up_metric_refs: list[ContextRef] = Field(max_length=3)


class DecisionProposal(Proposal):
    parameters: ActionParameters = Field(default_factory=ActionParameters)
    # Optional when reading historical records; required for new outputs by policy.
    execution_plan: ExecutionPlan | None = None


class DecisionProposals(Contract):
    type: Literal["proposals"]
    observations: list[DecisionObservation] = Field(min_length=1, max_length=5)
    hypotheses: list[Hypothesis] = Field(max_length=3)
    proposals: list[DecisionProposal] = Field(min_length=1, max_length=3)
    limitations: list[str] = Field(max_length=5)

    @model_validator(mode="after")
    def local_ids(self):
        for rows, key in [(self.observations, "observation_id"),
                          (self.hypotheses, "hypothesis_id"), (self.proposals, "proposal_id")]:
            if len({getattr(row, key) for row in rows}) != len(rows):
                raise ValueError("duplicate " + key)
        hypotheses = {h.hypothesis_id for h in self.hypotheses}
        if any(not set(p.hypothesis_refs).issubset(hypotheses) for p in self.proposals):
            raise ValueError("unknown hypothesis reference")
        return self


DecisionResult = Annotated[DecisionProposals | HoldResult, Field(discriminator="type")]


class DecisionLLMResult(Contract):
    result: DecisionResult


class OutputIssue(Contract):
    code: Literal["SCHEMA_INVALID", "UNKNOWN_REFERENCE", "VALUE_MISMATCH", "CONDITION_CONFLICT",
                  "UNBOUND_NUMBER", "UNSUPPORTED_ACTION", "MISSING_CONDITION", "FACT_LOSS", "UNSUPPORTED_FACT", "WEAK_JUSTIFICATION", "QUALITY_REVIEW_UNAVAILABLE"]
    path: str
    message: str


class OutputValidation(Contract):
    status: Literal["passed", "failed"]
    issues: list[OutputIssue]


class GenerationRequest(Contract):
    context_id: str | None = Field(default=None, examples=["ctx_replace_with_post_context_response"])
    context: Context | None = None

    @model_validator(mode="after")
    def one_context_source(self):
        if (self.context_id is None) == (self.context is None):
            raise ValueError("provide exactly one of context_id or context")
        return self


class Usage(Contract):
    input_tokens: int | None = Field(default=None, ge=0)
    output_tokens: int | None = Field(default=None, ge=0)
    cached_input_tokens: int | None = Field(default=None, ge=0)


class ManualValidationRequest(GenerationRequest):
    raw_output: str = Field(max_length=100000)


class GenerationRecord(Contract):
    schema_version: Literal["1.1.0"] = "1.1.0"
    generation_id: str
    context_id: str
    store_id: str
    product_id: str
    status: Literal["pending", "completed", "validation_failed", "provider_failed"]
    provider: str
    model: str
    prompt_version: str
    output_policy_version: str
    output_policy_digest: str
    created_at: datetime
    updated_at: datetime
    result: DecisionResult | None = None
    validation: OutputValidation | None = None
    attempt_count: int = 0
    usage: Usage = Field(default_factory=Usage)
    latency_ms: int | None = None
    error_code: str | None = None

    @model_validator(mode="after")
    def only_verified_result(self):
        if self.status == "completed":
            if self.result is None or self.validation is None or self.validation.status != "passed" or self.validation.issues:
                raise ValueError("completed generation requires a passed result")
        elif self.result is not None:
            raise ValueError("unchecked results must not be public")
        return self
