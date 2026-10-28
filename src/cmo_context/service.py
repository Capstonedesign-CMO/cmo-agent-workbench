import hashlib
import json
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

from pydantic import ValidationError

from .adapters import KST, Normalized, instant, normalize
from .domain import constrained_actions, load_policy, missing_information
from .metrics import ad_analysis, ad_daily, detect_signals, order_analysis, order_daily, period, periods_for
from .models import (Analysis, Context, ContextRequest, Evidence, Harness, Issue, Issues,
                     Observations, PastCase, ProductList, Quality)
from .provider import DataError, ProductNotFound, SnapshotProvider
from .storage import ContextArchive
from .marketing import calculate, source_from_context, merge_source
from .source_details import build_source_details


class ContextService:
    def __init__(self, provider: SnapshotProvider, policy_path: Path, archive: ContextArchive):
        self.provider = provider
        self.policy_path = policy_path
        self.archive = archive
        self.policy_loader = None

    def load(self):
        try:
            policy, digest = self.policy_loader() if self.policy_loader else load_policy(self.policy_path)
            return normalize(self.provider.load(), policy.max_detail_chars), policy, digest
        except (KeyError, TypeError, ValueError, ValidationError) as exc:
            if isinstance(exc, DataError):
                raise
            raise DataError("invalid capture/policy: " + str(exc)) from exc

    def products(self) -> ProductList:
        data, _, _ = self.load()
        return ProductList(snapshot_id=data.raw.snapshot_id,
                           source_mode=data.raw.manifest["source_mode"], items=list(data.products.values()))

    def decision_context(self, pid, as_of=None, request=None, forecast_record=None):
        from .decision_input import build_decision_input
        data, policy, digest = self.load()
        frozen = ContextService(self.provider, self.policy_path, self.archive)
        frozen.load = lambda: (data, policy, digest)
        target = as_of or date.fromisoformat(data.raw.manifest['as_of'])
        context = frozen.context(pid, target, request)
        return build_decision_input(context, data, target, forecast_record)

    def _quality(self, data: Normalized, daily_orders, daily_ads, pid: str) -> Quality:
        warnings = list(data.warnings_by_product.get(pid, []))
        if data.products[pid].detail_text_status == "truncated":
            warnings.append("상품 상세 텍스트를 정책의 최대 길이로 제한")
        return Quality(
            orders_missing_dates=[r.date for r in daily_orders if r.status != "complete"],
            advertising_missing_dates=[r.date for r in daily_ads if r.status != "complete"],
            warnings=sorted(set(warnings)), last_collected_at=instant(data.raw.manifest["collected_at"]),
        )

    def context(self, pid: str, as_of: date | None = None,
                request: ContextRequest | None = None, include_series: bool = False) -> Context:
        data, policy, policy_digest = self.load()
        if pid not in data.products:
            raise ProductNotFound(pid)
        request = request or ContextRequest()
        as_of = as_of or date.fromisoformat(data.raw.manifest["as_of"])
        if as_of > instant(data.raw.manifest["collected_at"]).astimezone(KST).date():
            raise DataError("as_of cannot be later than snapshot collection date")
        from .marketing import validate_conditions,plan
        try:validate_conditions(plan(policy),request.seller_conditions)
        except ValueError as e:raise DataError(str(e)) from e
        windows = periods_for(as_of, policy)
        orders = order_analysis(data, pid, windows)
        ads = ad_analysis(data, pid, windows)
        signals = detect_signals(data, pid, orders, ads, policy)
        from .marketing_source import source_from_data
        source=source_from_data(data,pid,as_of)
        extra=request.marketing_data.model_dump(mode="json") if request.marketing_data else None
        if extra:
            source=merge_source(source,extra);source['evidence_refs'].append('E_MARKETING_INPUT')
        marketing,extra_signals=calculate(source,policy.model_dump(mode="json"),{"source_mode":data.raw.manifest.get("source_mode","capture"),"analysis":{"advertising":ads.model_dump(mode="json")}})
        from .models import Signal
        signals.extend(Signal.model_validate(r) for r in extra_signals)
        missing = missing_information(policy, request.seller_conditions, signals)
        quality = self._quality(data, orders.daily, ads.daily, pid)
        source_details = build_source_details(data, pid, windows.previous.start, windows.recent.end)
        try:
            cases = (request.past_cases if request.past_cases is not None else
                     [PastCase.model_validate(row) for row in data.raw.manifest.get("past_cases", [])])
        except ValidationError as exc:
            raise DataError("invalid past case: " + str(exc)) from exc
        cases = [row for row in cases if row.product_id == pid and row.review_status == "reviewed"
                 and row.executed_at.astimezone(KST).date() < as_of]
        cases.sort(key=lambda row: row.executed_at, reverse=True)
        cases = cases[:policy.max_past_cases] if request.include_past_cases else []
        created = datetime.now(KST)
        evidence = [
            Evidence(evidence_id="E_PRODUCT_" + pid, source="commerce.products/detail",
                     fields=["originProductNo", "channelProductNo", "originProduct.detailContent", "salePrice", "statusType"],
                     collected_at=data.products[pid].collected_at, note="현재 상품 등록 정보. 이미지 URL은 이미지 내용 해석 결과가 아님."),
            Evidence(evidence_id="E_ORDERS_" + pid, source="commerce.product_orders",
                     fields=["order.paymentDate", "productOrder.initialQuantity", "productOrder.remainQuantity", "productOrder.initialPaymentAmount", "productOrder.remainPaymentAmount"],
                     period=period(windows.previous.start, windows.recent.end), collected_at=quality.last_collected_at,
                     note="전체 페이지 수집·날짜 커버리지 확인 후 집계. 고객 식별 정보는 컨텍스트에서 제외."),
            Evidence(evidence_id="E_ADS_" + pid, source="searchad.stats + reviewed_ad_product_links",
                     fields=["impCnt", "clkCnt", "salesAmt", "purchaseCcnt", "purchaseConvAmt"],
                     period=period(windows.previous.start, windows.recent.end), collected_at=quality.last_collected_at,
                     note="연결·자료 미확보이면 수치 없음. salesAmt는 광고비(VAT 포함)."),
        ]
        evidence.append(Evidence(evidence_id='E_SOURCE_DETAILS_' + pid, source='structured_source_inventory',
                                 fields=['order_structured_diagnostics', 'customerBenefit', 'deliveryInfo',
                                         'searchad_campaigns', 'searchad_adgroups', 'avgRnk', 'ccnt', 'convAmt'],
                                 period=period(windows.previous.start, windows.recent.end),
                                 collected_at=quality.last_collected_at,
                                 note='필드·기간 미확보는 unavailable. 관측 구조 코드만 집계하며 고객·주문 식별자와 자유 클레임 원문 제외.'))
        if request.marketing_data:
            evidence.append(Evidence(evidence_id='E_MARKETING_INPUT',source=request.marketing_data.source_ref,fields=sorted({k for row in [*request.marketing_data.daily,*request.marketing_data.periods] for k in row.values}),collected_at=created,note='추가 제공한 집계 자료. 네이버 API 직접 수집 결과로 취급하지 않음.'))
        unavailable = sorted({action for item in missing for action in item.blocks})
        if ads.status == "unavailable":
            unavailable.append("광고 실적에 근거한 확정적 제안")
        unavailable.extend(constrained_actions(policy, request.seller_conditions))
        if not include_series:
            orders.daily = []
            ads.daily = []
        result = Context(
            context_id="pending", snapshot_id=data.raw.snapshot_id, store_id=data.raw.manifest["store_id"],
            source_mode=data.raw.manifest["source_mode"], created_at=created,
            policy_version=policy.version, policy_digest=policy_digest, series_included=include_series,
            product=data.products[pid],
            periods=windows, analysis=Analysis(orders=orders, advertising=ads, signals=signals,marketing=marketing,
                                              source_details=source_details),
            seller_conditions=request.seller_conditions, operation_events=request.operation_events,
            missing_information=missing,
            input_harness=Harness(status="ready_with_limitations" if missing or unavailable or quality.orders_missing_dates else "ready",
                                  unavailable_actions=unavailable, domain_rules=policy.domain_rules),
            data_quality=quality, past_cases=cases, evidence=evidence,
        )
        # Time-independent ID identifies the input contents including policy, conditions and history.
        identity = result.model_dump(mode="json", exclude={"created_at", "context_id"})
        # Preserve pre-pattern IDs when this optional enrichment is absent.
        if identity["analysis"].get("product_patterns") is None:
            identity["analysis"].pop("product_patterns", None)
        if identity["analysis"].get("customer_purchase") is None:
            identity["analysis"].pop("customer_purchase", None)
        if identity["analysis"].get("channel_response") is None:
            identity["analysis"].pop("channel_response", None)
        result.context_id = "ctx_" + hashlib.sha256(json.dumps(identity, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:24]
        existing = self.archive.get(result.context_id)
        if existing:
            return existing
        self.archive.save(result)
        return self.archive.get(result.context_id) or result

    def issues(self, limit: int) -> Issues:
        data, policy, _ = self.load()
        items = []
        for pid in data.products:
            ctx = self.context(pid)
            score = sum((policy.ranking_weights.get(s.code, Decimal(str((policy.marketing_plan or {}).get('metrics',{}).get(s.code.removeprefix('MARKETING_').rsplit('_',1)[0].lower(),{}).get('weight',0)))) for s in ctx.analysis.signals), Decimal(0))
            if score > 0:
                items.append(Issue(product_id=pid, product_name=ctx.product.name, score=score,
                                   signals=ctx.analysis.signals, context_id=ctx.context_id))
        items.sort(key=lambda item: (-item.score, item.product_id))
        return Issues(policy_version=policy.version, items=items[:limit])

    def observations(self, pid: str, start: date, end: date) -> Observations:
        if start > end or (end - start).days > 365:
            raise DataError("observation range must be ordered and at most 366 days")
        data, _, _ = self.load()
        if pid not in data.products:
            raise ProductNotFound(pid)
        if end >= instant(data.raw.manifest["collected_at"]).astimezone(KST).date():
            raise DataError("observations end must be a closed day before snapshot collection date")
        orders = order_daily(data, pid, start, end)
        ads = ad_daily(data, pid, start, end)
        return Observations(product_id=pid, snapshot_id=data.raw.snapshot_id,
                            source_mode=data.raw.manifest["source_mode"], period=period(start, end),
                            order_daily=orders, advertising_daily=ads,
                            data_quality=self._quality(data, orders, ads, pid))
