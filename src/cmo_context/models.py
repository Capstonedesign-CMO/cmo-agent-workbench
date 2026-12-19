from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator


# Keep Decimal arithmetic/serialization; prevent schema-based docs examples
# from generating arbitrary, very long strings from Decimal's regex.
DecimalNumber = Annotated[Decimal, Field(examples=["28"])]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Period(Contract):
    start: date
    end: date
    days: int


class Periods(Contract):
    timezone: str = "Asia/Seoul"
    boundary: str = "inclusive"
    previous: Period
    recent: Period
    recent_short: Period
    previous_short: Period


class Product(Contract):
    product_id: str = Field(description="CMO에서는 원상품 ID(originProductNo)를 상품 ID로 사용", examples=["1001"])
    channel_product_ids: list[str] = Field(examples=[["2001"]])
    name: str = Field(examples=["원목 십자가 · 목 상품"])
    sale_status: str | None = Field(examples=["SALE"])
    price: DecimalNumber | None = Field(examples=["35000"], description="판매가격(원). 문자열로 반환")
    stock_quantity: DecimalNumber | None = Field(examples=["0"], description="조회된 재고 수량. 문자열로 반환")
    representative_image_url: str | None = Field(examples=["https://example.com/cmo-demo/1001.jpg"])
    detail_text: str | None
    detail_image_urls: list[str]
    detail_text_status: Literal["available", "missing", "truncated"]
    options: dict[str, Any] | None
    seo: dict[str, Any] | None
    # Validators must not inject new nulls into archived, content-addressed Contexts.
    customer_benefits: dict[str, Any] | None = Field(default=None, json_schema_extra=lambda s: s.pop('default', None))
    delivery_info: dict[str, Any] | None = Field(default=None, json_schema_extra=lambda s: s.pop('default', None))
    price_snapshot: dict[str, Any] | None = Field(default=None, json_schema_extra=lambda s: s.pop('default', None), description="상품 목록의 기본가·할인가와 각 조회 시각. 현재 결제금액·개인 쿠폰과 구분")
    collected_at: AwareDatetime
    evidence_refs: list[str]


class Comparison(Contract):
    label: str
    unit: str
    previous: DecimalNumber | None = Field(examples=["56"])
    recent: DecimalNumber | None = Field(examples=["28"])
    difference: DecimalNumber | None = Field(examples=["-28"])
    change_percent: DecimalNumber | None = Field(examples=["-50.000000"])
    status: Literal["complete", "partial", "unavailable"]
    reason: str | None = None
    evidence_refs: list[str]


class DailyOrders(Contract):
    date: date
    status: Literal["complete", "partial", "unavailable"]
    initial_quantity: DecimalNumber | None
    remaining_quantity: DecimalNumber | None
    initial_payment_amount: DecimalNumber | None
    remaining_payment_amount: DecimalNumber | None
    product_order_count: int | None


class WeeklyOrders(Contract):
    start: date
    end: date
    initial_quantity: DecimalNumber | None
    remaining_quantity: DecimalNumber | None
    status: Literal["complete", "partial", "unavailable"]


class LargeOrder(Contract):
    previous_max_quantity: DecimalNumber | None
    recent_max_quantity: DecimalNumber | None
    previous_max_share_percent: DecimalNumber | None
    recent_max_share_percent: DecimalNumber | None
    comparison_excluding_largest_each_period: Comparison


class OrdersAnalysis(Contract):
    initial_quantity: Comparison
    remaining_quantity: Comparison
    initial_payment_amount: Comparison
    remaining_payment_amount: Comparison
    product_order_count: Comparison
    recent_short_initial_quantity: Comparison
    large_order: LargeOrder
    daily: list[DailyOrders]
    weekly: list[WeeklyOrders]
    interpretation: str = "결제일 기준 주문 묶음을 최신 조회 상태로 집계. 잔여 수량은 당시 날짜의 재고나 확정 매출이 아님."


class AdLink(Contract):
    ad_id: str
    product_id: str
    valid_from: date
    valid_to: date
    verification: Literal["verified", "current_only", "unverified"]
    evidence: str


class DailyAds(Contract):
    date: date
    status: Literal["complete", "partial", "unavailable"]
    metrics: dict[str, DecimalNumber | None]


class AdvertisingAnalysis(Contract):
    status: Literal["complete", "partial", "unavailable"]
    scope: str = "선택 상품과 기간 연결이 검증된 광고 소재. 광고 실적은 전체 스토어 유입·매출과 별개."
    reason: str | None = None
    available_at: AwareDatetime | None = Field(default=None, description="SearchAd cycleBaseTm. API를 호출한 시각과 별개")
    items: list[AdLink]
    metrics: dict[str, Comparison]
    daily: list[DailyAds]


class Signal(Contract):
    code: str
    kind: Literal["observed_change", "data_limitation", "current_state"]
    metric_ref: str | None = None
    evidence_refs: list[str]


class SalesReportAnalysis(Contract):
    source: str
    period_end: date
    metrics: dict[str, Comparison]
    weekly: list[dict[str, Any]] = Field(default_factory=list)
    interpretation: str = "판매분석 집계의 결제 상품 수량·결제금액. 상품주문 원자료의 최초·잔여 수량과 별개."


class Analysis(Contract):
    orders: OrdersAnalysis
    advertising: AdvertisingAnalysis
    signals: list[Signal]
    sales_report: SalesReportAnalysis | None = None
    marketing: dict[str, Any] | None = None
    store_planning: dict[str, Any] | None = None
    product_patterns: dict[str, Any] | None = None
    customer_purchase: dict[str, Any] | None = None
    channel_response: dict[str, Any] | None = None
    source_details: dict[str, Any] | None = Field(default=None, json_schema_extra=lambda s: s.pop('default', None))


class SellerConditions(Contract):
    marketing_goal: str | None = Field(default=None, max_length=100)
    fulfillment_capacity: str | None = Field(default=None, max_length=100)
    inventory_status: str | None = Field(default=None, max_length=100)
    available_actions: list[str] | None = Field(default=None, max_length=20)
    product_type: str | None = Field(default=None, max_length=100)
    product_lifecycle_stage: str | None = Field(default=None, max_length=100)
    margin_level: str | None = Field(default=None, max_length=100)
    ad_budget_flexibility: str | None = Field(default=None, max_length=100)
    max_daily_orders: int | None = Field(default=None, ge=0, le=1000000000)
    inventory_quantity: int | None = Field(default=None, ge=0, le=1000000000)
    goal: str | None = Field(default=None, min_length=1, max_length=500)
    advertising_budget_won: DecimalNumber | None = Field(default=None, ge=0, examples=["100000"])
    additional_weekly_capacity: int | None = Field(default=None, ge=0)
    lead_time_days: int | None = Field(default=None, ge=0)
    promotion_active: bool | None = None
    notes: str | None = Field(default=None, max_length=2000)


class OperationEvent(Contract):
    event_id: str
    date: date
    kind: Literal["price_change", "promotion", "ad_pause", "ad_change", "supply_change", "other"]
    description: str = Field(max_length=1000)
    source: Literal["seller", "api_verified"] = "seller"


class MissingInformation(Contract):
    key: str
    reason: str
    related_signals: list[str]
    blocks: list[str] = Field(description="해당 조건을 확인하기 전 제한할 대응 범위")


class Quality(Contract):
    orders_missing_dates: list[date]
    advertising_missing_dates: list[date]
    warnings: list[str]
    last_collected_at: AwareDatetime


class Evidence(Contract):
    evidence_id: str
    source: str
    fields: list[str]
    period: Period | None = None
    collected_at: AwareDatetime
    note: str | None = None


class PastCase(Contract):
    case_id: str
    product_id: str
    action: str
    executed_at: AwareDatetime
    observed_changes: dict[str, DecimalNumber | None]
    concurrent_changes: list[str]
    outcome_type: Literal["observational", "randomized_experiment"]
    review_status: Literal["reviewed", "unreviewed"]
    observation_evidence: str
    context_id: str | None = None
    execution_id: str | None = None
    situation: dict[str, Any] = Field(default_factory=dict)


class MarketingDay(Contract):
    date: date
    values: dict[str, DecimalNumber | None]

class MarketingPeriod(Contract):
    start: date
    end: date
    status: Literal["complete", "partial"]
    values: dict[str, DecimalNumber | None]
    source_ref: str = Field(min_length=1, max_length=500)

class MarketingData(Contract):
    daily: list[MarketingDay] = Field(default_factory=list, max_length=366)
    periods: list[MarketingPeriod] = Field(default_factory=list, max_length=100)
    source_ref: str = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def validate_material(self):
        from .marketing import SOURCES
        import re
        allowed=(set(SOURCES)-{'revenue','orders','units_sold','canceled_orders','completed_orders','refunded_orders'})|{'initial_revenue','remaining_revenue','initial_quantity','remaining_quantity','product_orders','distinct_orders','canceled_product_orders','canceled_distinct_orders','completed_product_orders','completed_distinct_orders','refunded_product_orders','refunded_distinct_orders'}
        if len({r.date for r in self.daily})!=len(self.daily):raise ValueError('일별 자료 날짜 중복')
        seen=set()
        for row in [*self.daily,*self.periods]:
            if isinstance(row,MarketingPeriod):
                if row.start>row.end or (row.end-row.start).days>365:raise ValueError('기간 순서·길이 오류')
                for key in row.values:
                    ident=(row.start,row.end,key)
                    if ident in seen:raise ValueError('기간·지표 집계 중복')
                    seen.add(ident)
            if isinstance(row,MarketingDay) and any(k in row.values for k in ['visitors','buyers']):raise ValueError('순 방문자·구매자는 기간별 중복 제거 집계로 전달하세요')
            for k,v in row.values.items():
                if k not in allowed:raise ValueError('알 수 없는 원자료 필드: '+k)
                if v is not None and (not v.is_finite() or (v<0 and k!='ad_profit') or not re.fullmatch(r'-?\d+(?:\.\d{1,6})?',str(v))):raise ValueError('원자료는 유한한 수치·소수점 6자리 이내로 전달하세요')
        return self

class ContextRequest(Contract):
    marketing_data: MarketingData | None = None
    seller_conditions: SellerConditions = Field(default_factory=SellerConditions)
    operation_events: list[OperationEvent] = Field(default_factory=list, max_length=100)
    include_past_cases: bool = True
    past_cases: list[PastCase] | None = Field(default=None, max_length=100,
                                           description="출력부가 관리하는 과거 사례. 미지정이면 공급 자료의 사례 사용")


class Harness(Contract):
    status: Literal["ready", "ready_with_limitations"]
    permitted_next_step: str = "필요한 판매자 조건 확인 후 근거를 포함한 대응 제안 생성"
    unavailable_actions: list[str]
    domain_rules: list[dict[str, Any]]


class Context(Contract):
    schema_version: str = "1.0.0"
    context_id: str
    snapshot_id: str
    store_id: str
    source_mode: Literal["mock", "capture"]
    created_at: AwareDatetime
    policy_version: str
    policy_digest: str
    series_included: bool = False
    product: Product
    periods: Periods
    analysis: Analysis
    seller_conditions: SellerConditions
    operation_events: list[OperationEvent]
    missing_information: list[MissingInformation]
    input_harness: Harness
    data_quality: Quality
    past_cases: list[PastCase]
    evidence: list[Evidence]


class ProductList(Contract):
    schema_version: str = "1.0.0"
    snapshot_id: str
    source_mode: Literal["mock", "capture"]
    items: list[Product]


class Issue(Contract):
    product_id: str
    product_name: str
    score: DecimalNumber
    signals: list[Signal]
    context_id: str


class Issues(Contract):
    policy_version: str
    ranking_basis: str = "확인할 변화의 임시 가중치 합. 매출 예측·대응 정답 점수가 아님."
    items: list[Issue]


class Observations(Contract):
    product_id: str
    snapshot_id: str
    source_mode: Literal["mock", "capture"]
    period: Period
    order_daily: list[DailyOrders]
    advertising_daily: list[DailyAds]
    data_quality: Quality
