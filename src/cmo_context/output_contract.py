"""Decision-output DTO proposal v1. No LLM calls or semantic harness are implemented here."""
from decimal import Decimal, InvalidOperation
from typing import Annotated, Literal

from pydantic import Field, StrictBool, StrictInt, StrictStr, model_validator

from .models import Contract

SCHEMA_VERSION = "1.0.0"
ConditionKey = Literal["goal", "advertising_budget_won", "additional_weekly_capacity",
                       "lead_time_days", "promotion_active", "notes"]
AnswerValue = StrictStr | StrictInt | StrictBool | None
ContextRef = Annotated[str, Field(pattern=r"^(?:/(?:[^~/]|~0|~1)*)+$",
                                  examples=["/analysis/orders/initial_quantity"])]


class Option(Contract):
    option_id: str = Field(min_length=1)
    label: str = Field(min_length=1)
    mode: Literal["fixed", "custom", "unknown"]
    value: AnswerValue

    @model_validator(mode="after")
    def consistent_mode(self):
        if self.mode == "fixed" and self.value is None:
            raise ValueError("fixed option requires a value")
        if self.mode != "fixed" and self.value is not None:
            raise ValueError("custom/unknown options have null value")
        return self


class Question(Contract):
    question_id: str = Field(pattern=r"^q[1-9][0-9]*$")
    target_key: ConditionKey
    question: str = Field(min_length=1, max_length=300)
    reason: str = Field(min_length=1, max_length=500)
    context_refs: list[ContextRef] = Field(min_length=1)
    input_type: Literal["single_choice", "number", "text"]
    options: list[Option]
    allow_unknown: Literal[True] = True

    @model_validator(mode="after")
    def coherent_widget(self):
        if self.input_type == "single_choice":
            if not self.options or not any(o.mode == "unknown" for o in self.options):
                raise ValueError("single_choice requires options and an unknown option")
            if len({o.option_id for o in self.options}) != len(self.options):
                raise ValueError("duplicate option_id")
        elif self.options:
            raise ValueError("number/text widgets use an empty options array")
        if self.target_key == "promotion_active" and self.input_type != "single_choice":
            raise ValueError("promotion_active uses boolean choices")
        if self.target_key in {"goal", "notes"} and self.input_type == "number":
            raise ValueError("text condition cannot use number widget")
        if self.target_key in {"advertising_budget_won", "additional_weekly_capacity", "lead_time_days"} and self.input_type == "text":
            raise ValueError("numeric condition cannot use text widget")
        for option in self.options:
            if option.mode != "fixed":
                continue
            if self.target_key in {"goal", "notes"} and (not isinstance(option.value, str) or not option.value.strip()):
                raise ValueError("text condition expects non-empty string values")
            if self.target_key in {"additional_weekly_capacity", "lead_time_days"}:
                if type(option.value) is not int or option.value < 0:
                    raise ValueError("quantity/days expect non-negative integer values")
            if self.target_key == "promotion_active" and type(option.value) is not bool:
                raise ValueError("promotion_active expects true/false values")
            if self.target_key == "advertising_budget_won":
                if type(option.value) not in {str, int}:
                    raise ValueError("budget expects decimal string or integer")
                try:
                    amount = Decimal(str(option.value))
                except InvalidOperation as exc:
                    raise ValueError("invalid budget option") from exc
                if not amount.is_finite() or amount < 0:
                    raise ValueError("budget expects a non-negative finite value")
        return self


class QuestionsResult(Contract):
    type: Literal["questions"]
    questions: list[Question] = Field(min_length=1, max_length=4)

    @model_validator(mode="after")
    def unique_questions(self):
        if len({q.question_id for q in self.questions}) != len(self.questions):
            raise ValueError("duplicate question_id")
        if len({q.target_key for q in self.questions}) != len(self.questions):
            raise ValueError("one question per target_key per generation")
        return self


class Observation(Contract):
    observation_id: str = Field(pattern=r"^o[1-9][0-9]*$")
    statement: str = Field(min_length=1, max_length=500)
    context_refs: list[ContextRef] = Field(min_length=1)
    evidence_refs: list[str]


class Hypothesis(Contract):
    hypothesis_id: str = Field(pattern=r"^h[1-9][0-9]*$")
    statement: str = Field(min_length=1, max_length=500)
    context_refs: list[ContextRef] = Field(min_length=1)
    verification_needed: str = Field(min_length=1, max_length=500)


# Initial action catalog; domain owner may revise with a contract version change.
ActionCode = Literal["CHECK_DELIVERY_NOTICE", "UPDATE_PRODUCT_DESCRIPTION", "ADJUST_PRICE",
                     "REVIEW_AD_SETTINGS", "ADJUST_AD_BUDGET", "CREATE_CHANNEL_CONTENT", "OBSERVE_ORDERS"]


class Proposal(Contract):
    proposal_id: str = Field(pattern=r"^p[1-9][0-9]*$")
    action_code: ActionCode
    priority: Literal["high", "medium", "low"]
    title: str = Field(min_length=1, max_length=200)
    reason: str = Field(min_length=1, max_length=1000)
    context_refs: list[ContextRef] = Field(min_length=1)
    evidence_refs: list[str]
    hypothesis_refs: list[str]
    steps: list[str] = Field(min_length=1, max_length=5)
    intended_outcome: str = Field(min_length=1, max_length=500)


class ProposalsResult(Contract):
    type: Literal["proposals"]
    observations: list[Observation] = Field(min_length=1, max_length=5)
    hypotheses: list[Hypothesis] = Field(max_length=3)
    proposals: list[Proposal] = Field(min_length=1, max_length=3)
    limitations: list[str] = Field(max_length=5)

    @model_validator(mode="after")
    def unique_ids_and_local_references(self):
        for rows, key in [(self.observations, "observation_id"), (self.hypotheses, "hypothesis_id"), (self.proposals, "proposal_id")]:
            if len({getattr(row, key) for row in rows}) != len(rows):
                raise ValueError("duplicate " + key)
        valid_hypotheses = {h.hypothesis_id for h in self.hypotheses}
        for proposal in self.proposals:
            if not set(proposal.hypothesis_refs).issubset(valid_hypotheses):
                raise ValueError("unknown hypothesis reference")
        return self


class HoldResult(Contract):
    type: Literal["hold"]
    reason_code: Literal["INSUFFICIENT_DATA", "CONFLICTING_DATA", "NO_SUPPORTED_ACTION"]
    message: str = Field(min_length=1, max_length=500)
    context_refs: list[ContextRef] = Field(min_length=1)
    required_information: list[str]


Result = Annotated[QuestionsResult | ProposalsResult | HoldResult, Field(discriminator="type")]


class LLMResult(Contract):
    result: Result


class ValidationIssue(Contract):
    code: Literal["SCHEMA_INVALID", "UNKNOWN_REFERENCE", "VALUE_MISMATCH", "CONDITION_CONFLICT",
                  "REPEATED_QUESTION", "UNVERIFIED_CAUSAL_CLAIM", "UNSUPPORTED_ACTION"]
    path: str
    message: str


class ValidationRecord(Contract):
    status: Literal["passed", "failed"]
    issues: list[ValidationIssue]


class GenerationResponse(Contract):
    schema_version: Literal["1.0.0"] = SCHEMA_VERSION
    generation_id: str
    context_id: str
    store_id: str
    product_id: str
    result: Result | None
    validation: ValidationRecord

    @model_validator(mode="after")
    def only_passed_result_is_public(self):
        if self.validation.status == "passed" and (self.result is None or self.validation.issues):
            raise ValueError("passed requires a result and no blocking issues")
        if self.validation.status == "failed" and (self.result is not None or not self.validation.issues):
            raise ValueError("failed requires null result and blocking issues")
        return self


class QuestionAnswer(Contract):
    question_id: str
    answer_status: Literal["answered", "unknown"]
    selected_option_id: str | None
    value: AnswerValue

    @model_validator(mode="after")
    def unknown_is_not_a_zero(self):
        if self.answer_status == "unknown" and self.value is not None:
            raise ValueError("unknown answer must have null value")
        if self.answer_status == "answered" and self.value is None:
            raise ValueError("answered requires a value")
        return self


class QuestionAnswers(Contract):
    schema_version: Literal["1.0.0"] = SCHEMA_VERSION
    generation_id: str
    answers: list[QuestionAnswer] = Field(min_length=1, max_length=4)

    @model_validator(mode="after")
    def unique_question_ids(self):
        if len({a.question_id for a in self.answers}) != len(self.answers):
            raise ValueError("duplicate question answer")
        return self
