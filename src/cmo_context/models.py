from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field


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


class Analysis(Contract):
    orders: OrdersAnalysis
    advertising: AdvertisingAnalysis
    signals: list[Signal]


class SellerConditions(Contract):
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


class ContextRequest(Contract):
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
