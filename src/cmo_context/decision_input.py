"""Single pre-Jev input envelope, built from the actual Context pipeline."""
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from pydantic import Field, model_validator

from .models import Contract, Context
from .metrics import order_daily, daily_sum
from .source_details import CAPABILITIES


SourceKey = Literal[tuple(CAPABILITIES)]


class SourceAvailability(Contract):
    status: Literal['available', 'partial', 'unavailable']
    reason: str | None
    source: str
    implementation: str


class ForecastInput(Contract):
    status: Literal['available', 'unavailable']
    reason: str | None
    result: dict[str, Any] | None

    @model_validator(mode='after')
    def validate_state(self):
        if self.status == 'available' and self.result is None:
            raise ValueError('available forecast requires result')
        if self.status == 'unavailable' and (self.result is not None or not self.reason):
            raise ValueError('unavailable forecast requires null result and reason')
        return self


class DecisionInput(Contract):
    schema_version: Literal['cmo.decision-context.v2'] = 'cmo.decision-context.v2'
    fact_pack: Context
    forecast: ForecastInput
    source_availability: dict[SourceKey, SourceAvailability] = Field(min_length=len(CAPABILITIES), max_length=len(CAPABILITIES))
    limitations: list[str] = Field(default_factory=list)


def aligned_forecast(data, pid, as_of, record=None):
    def missing(reason):
        return ForecastInput(status='unavailable', reason=reason, result=None)
    if record is None:
        return missing('no_registered_forecast_for_this_snapshot')
    # A caller/adapter must provide a provenance-bound record, not an unlabelled
    # number copied from a different product, snapshot or forecast horizon.
    if record.get('product_id') != pid or record.get('snapshot_id') != data.raw.snapshot_id:
        return missing('product_or_snapshot_mismatch')
    try:
        start, end = (date.fromisoformat(record[k]) for k in ('forecast_start', 'forecast_end'))
        train_end = date.fromisoformat(record['train_end'])
        expected = Decimal(str(record['expected_units']))
        if (record.get('metric') != 'initial_quantity' or record.get('unit') != 'units'
                or not expected.is_finite() or expected < 0 or isinstance(record['expected_units'], bool)
                or train_end >= start or start > end or end >= as_of or (end-start).days > 365
                or not record.get('evidence_refs') or not record.get('model_id')):
            return missing('invalid_metric_training_window_or_provenance')
    except (KeyError, ValueError, TypeError, InvalidOperation):
        return missing('invalid_forecast_record')
    rows = order_daily(data, pid, start, end)
    actual = daily_sum(rows, start, end, 'initial_quantity')
    if actual is None:
        return missing('actual_period_not_complete')
    return ForecastInput(status='available', reason=None, result={
        'product_id': pid, 'snapshot_id': data.raw.snapshot_id,
        'model_id': record['model_id'], 'metric': 'initial_quantity', 'unit': 'units',
        'train_end': str(train_end),
        'target_period': {'start': str(start), 'end': str(end), 'days': (end-start).days+1},
        'expected_units': str(expected), 'actual_same_period_units': str(actual),
        'actual_minus_expected_units': str(actual-expected),
        'evidence_refs': list(record['evidence_refs']),
        'limitations': ['예측 차이는 원인·통계적 이상·액션 효과를 확정하지 않음.',
                        '사후 주문 상태를 포함하는 저장 스냅샷 기준. 과거 시점 완전 복원과 구분.']})


def build_decision_input(context, data, as_of, forecast_record=None):
    details = context.analysis.source_details or {}
    return DecisionInput(fact_pack=context,
                         forecast=aligned_forecast(data, context.product.product_id, as_of, forecast_record),
                         source_availability=details.get('data_availability', {}),
                         limitations=['질문·선택지·문제 분류·액션 판정은 이 입력에 포함하지 않음.',
                                      'not_collected는 미연동 자료이며 0 또는 해당 문제 없음이 아님.',
                                      'API 응답에 없는 과거 정보는 재수집으로 복구 가능한지 별도 확인 필요.'])
