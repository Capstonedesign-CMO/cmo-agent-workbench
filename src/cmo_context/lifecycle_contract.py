"""Seller choices, actual executions and explicitly sourced observations."""
from datetime import date
from decimal import Decimal
from typing import Literal
from pydantic import AwareDatetime, Field, model_validator, field_validator
from .models import Contract

class DecisionCreate(Contract):
    generation_id: str = Field(min_length=1, max_length=100)
    proposal_id: str = Field(min_length=1, max_length=100)
    choice: Literal['accept','reject','defer']
    reason: str = Field(default='',max_length=2000)
    idempotency_key: str = Field(min_length=8,max_length=100)

class ExecutionCreate(Contract):
    decision_id: str = Field(min_length=1,max_length=100)
    state: Literal['planned','executed']
    executed_at: AwareDatetime | None = None
    change_description: str = Field(default='',max_length=4000)
    concurrent_changes: list[str] = Field(default_factory=list,max_length=30)
    idempotency_key: str = Field(min_length=8,max_length=100)
    @model_validator(mode='after')
    def actual(self):
        if self.state=='executed' and (self.executed_at is None or not self.change_description.strip()):
            raise ValueError('실제 실행에는 날짜와 변경 내용이 필요합니다')
        if self.state=='planned' and self.executed_at is not None:
            raise ValueError('실행 전 상태에는 실행 날짜를 설정할 수 없습니다')
        return self

class ExecutionUpdate(Contract):
    revision: int = Field(ge=1)
    executed_at: AwareDatetime
    change_description: str = Field(min_length=1,max_length=4000)
    concurrent_changes: list[str] = Field(default_factory=list,max_length=30)

class VerificationCreate(Contract):
    method: Literal['seller_confirmation','api_comparison']
    confirmed: bool = False
    evidence: str = Field(min_length=1,max_length=2000)
    idempotency_key: str = Field(min_length=8,max_length=100)
    @field_validator('evidence')
    @classmethod
    def nonempty(cls,value):
        if not value.strip(): raise ValueError('확인 내용이 필요합니다')
        return value

class ObservationMetric(Contract):
    key: Literal['paid_quantity','payment_amount','ad_cost','ad_revenue','ad_clicks','ad_impressions','channel_views','channel_clicks','channel_reactions']
    previous: Decimal = Field(ge=0,max_digits=18,decimal_places=6,examples=['40'])
    recent: Decimal = Field(ge=0,max_digits=18,decimal_places=6,examples=['28'])

class PerformanceCreate(Contract):
    before_start: date
    before_end: date
    after_start: date
    after_end: date
    metrics: list[ObservationMetric] = Field(default_factory=list,max_length=9)
    source: Literal['waiting','seller_reported']
    evidence: str = Field(default='',max_length=2000)
    concurrent_changes: list[str] = Field(default_factory=list,max_length=30)
    idempotency_key: str = Field(min_length=8,max_length=100)
    @model_validator(mode='after')
    def periods(self):
        if self.before_start>self.before_end or self.after_start>self.after_end or self.before_end>=self.after_start:
            raise ValueError('비교 기간은 중복 없이 앞뒤 순서로 지정하세요')
        if self.before_end-self.before_start!=self.after_end-self.after_start:
            raise ValueError('비교 기간의 일수를 맞춰 주세요')
        if len({m.key for m in self.metrics})!=len(self.metrics): raise ValueError('지표가 중복되었습니다')
        if self.source=='waiting' and self.metrics: raise ValueError('관측 대기에는 실측값을 설정할 수 없습니다')
        if self.source=='seller_reported' and (not self.metrics or not self.evidence.strip()): raise ValueError('관측값과 출처가 필요합니다')
        return self

class CaseReview(Contract):
    reviewed: Literal[True]
    note: str = Field(min_length=1,max_length=2000)

    @field_validator('note')
    @classmethod
    def nonempty(cls,value):
        if not value.strip(): raise ValueError('검토 내용이 필요합니다')
        return value
