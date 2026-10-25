"""Deterministic checks, not a judge of every natural-language marketing claim."""
import hashlib
import json
import re
import unicodedata
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Literal

from pydantic import Field, ValidationError, field_validator

from .decision_contract import DecisionLLMResult, OutputIssue, OutputValidation
from .decision_readiness import can_draft_copy, hold_checks
from .models import Context, Contract
from .output_contract import ActionCode, ConditionKey
from .product_identity import identity_checks
from .copy_checks import check_copy, target_prose_without_source_quotes


class ActionRule(Contract):
    required_conditions: list[ConditionKey]
    requires_ad_data: bool = False


class CopyChecks(Contract):
    allow_source_numbers: bool = True
    preserve_source_numbers: bool = True
    protected_terms: list[str] = Field(default_factory=lambda: ["한 달", "베스트 리뷰", "참여함"], max_length=30)


class QualityReviewSettings(Contract):
    enabled: bool = True
    minimum_score: int = Field(default=4, ge=1, le=5)
    instructions: str = Field(default="원문 조건 보존, 근거 일치, 변경 필요성, 실행 구체성을 평가합니다.", min_length=1, max_length=5000)


class OutputPolicy(Contract):
    version: str
    interpretation_mode: Literal["bounded", "cmo"] = "bounded"
    max_rewrites: int = Field(ge=0, le=2)
    actions: dict[ActionCode, ActionRule]
    require_execution_plan: bool = False
    copy_checks: CopyChecks = Field(default_factory=CopyChecks)
    quality_review: QualityReviewSettings = Field(default_factory=QualityReviewSettings)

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
                    message = "현재 Context에 없는 연결값: " + pointer
                    candidate = "/analysis" + pointer
                    try:
                        resolve_pointer(document, candidate)
                        message += ". 실제 경로: " + candidate + ". 경로를 수정하고 해당 자료가 문장을 뒷받침하는지도 확인해야 함"
                    except (KeyError, IndexError, ValueError, TypeError):
                        message += ". available_context_refs와 원자료를 확인해 수정해야 함"
                    issue("UNKNOWN_REFERENCE", f"{path}/context_refs/{i}", message)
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
            weekly = context.analysis.sales_report.weekly if context.analysis.sales_report else []
            if any(ref == "/analysis/sales_report/weekly" or ref.startswith("/analysis/sales_report/weekly/")
                   for ref in observation.context_refs) and (not weekly or any(
                       row.get("observed_days", 0) < row.get("expected_days", 7) for row in weekly)):
                issue("CONDITION_CONFLICT", f"/result/observations/{i}/context_refs",
                      "주별 판매분석에 관측 날짜 누락이 있어 확정적인 실적 근거로 사용할 수 없음. "
                      "집계 지표의 status와 reason을 확인하고, 자료 부족은 /data_quality/warnings에 연결해 설명해야 함")
            for j, claim in enumerate(observation.numeric_claims):
                path = f"/result/observations/{i}/numeric_claims/{j}"
                try:
                    metric = resolve_pointer(document, claim.metric_ref)
                    expected = metric[claim.field]
                    expected_unit = "%" if claim.field == "change_percent" else metric["unit"]
                    if expected is None or isinstance(expected, bool) or Decimal(str(expected)) != claim.value or expected_unit != claim.unit:
                        issue("VALUE_MISMATCH", path,
                              f"{metric.get('label', claim.metric_ref)} · {claim.field}: "
                              f"응답 {claim.value} {claim.unit} / Context {expected} {expected_unit}. "
                              "value와 unit은 Context 값을 반올림·재계산하지 않고 그대로 전달해야 함")
                    if claim.metric_ref not in observation.context_refs:
                        issue("UNKNOWN_REFERENCE", path, "수치의 지표를 observation.context_refs에도 연결해야 함")
                    if not set(metric.get("evidence_refs", [])).issubset(observation.evidence_refs):
                        issue("UNKNOWN_REFERENCE", path, "수치의 근거 ID가 observation.evidence_refs에 누락됨")
                except (KeyError, IndexError, ValueError, TypeError, InvalidOperation):
                    issue("UNKNOWN_REFERENCE", path, "계산 지표가 아닌 수치 연결값")
        for i, proposal in enumerate(body.result.proposals):
            path = f"/result/proposals/{i}"
            task = (context.analysis.store_planning or {}).get("weekly_task_request")
            if task and policy.interpretation_mode != "cmo" and not (context.seller_conditions.goal is None and can_draft_copy(document, proposal.model_dump(mode="json"))):
                if proposal.action_code != task["action_code"]:
                    issue("CONDITION_CONFLICT", path, "선택한 이번 주 작업과 다른 행동입니다. 해당 작업을 구체화하거나 보류하세요")
                follow = proposal.execution_plan.follow_up_metric_refs if proposal.execution_plan else []
                if not any(m["context_ref"] in follow for m in task["follow_up_metrics"]):
                    issue("MISSING_CONDITION", path + "/execution_plan/follow_up_metric_refs", "이번 주 작업에 연결된 다음 확인 지표가 필요합니다")
            rule = policy.actions.get(proposal.action_code)
            if rule is None:
                issue("UNSUPPORTED_ACTION", path, "출력 정책에서 허용하지 않은 행동")
                continue
            for key in rule.required_conditions:
                if getattr(context.seller_conditions, key) is None and not (key == "goal" and can_draft_copy(document, proposal.model_dump(mode="json"))):
                    issue("MISSING_CONDITION", path, "대응에 필요한 조건 미확보: " + key)
            if rule.requires_ad_data and context.analysis.advertising.status == "unavailable":
                issue("CONDITION_CONFLICT", path, "상품과 연결된 광고 자료가 없음")
            budget = proposal.parameters.budget_change_won
            price = proposal.parameters.price_won
            from .marketing import action_conflict
            conflict=action_conflict(proposal.action_code,budget,context.seller_conditions)
            if conflict:issue('CONDITION_CONFLICT',path,conflict)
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
            plan = proposal.execution_plan
            plan_path = path + "/execution_plan"
            if policy.require_execution_plan and context.seller_conditions.goal is not None and "/seller_conditions/goal" not in proposal.context_refs:
                issue("UNKNOWN_REFERENCE", path + "/context_refs", "실행안을 판매자 목표에 연결해야 함")
            if plan is None:
                if policy.require_execution_plan:
                    issue("MISSING_CONDITION", plan_path, "수정 위치·변경안 또는 구체적인 확인 작업·완료 기준이 필요함")
                continue
            if (plan.current_text is None) != (plan.current_text_ref is None):
                issue("MISSING_CONDITION", plan_path, "현재 문구와 원문 연결값을 함께 제공해야 함")
            if plan.current_text_ref:
                try:
                    original = resolve_pointer(document, plan.current_text_ref)
                    if not isinstance(original, str) or not plan.current_text or plan.current_text not in original:
                        issue("VALUE_MISMATCH", plan_path + "/current_text", "수정 대상 원문이 Context의 해당 텍스트에 없음")
                    if plan.current_text_ref not in plan.context_refs:
                        issue("UNKNOWN_REFERENCE", plan_path + "/context_refs", "수정 대상 원문 연결값이 실행안의 근거에 누락됨")
                except (KeyError, IndexError, ValueError, TypeError):
                    issue("UNKNOWN_REFERENCE", plan_path + "/current_text_ref", "현재 Context에 없는 원문 연결값")
            if plan.mode == "check":
                if plan.replacement_text is not None:
                    issue("CONDITION_CONFLICT", plan_path, "확인 작업에는 미확인 변경 문구를 넣을 수 없음")
                if not plan.checks_before_execution:
                    issue("MISSING_CONDITION", plan_path, "확인 작업에 확인할 항목이 필요함")
            else:
                if proposal.action_code in {"UPDATE_PRODUCT_DESCRIPTION", "CREATE_CHANNEL_CONTENT"} and not plan.replacement_text:
                    issue("MISSING_CONDITION", plan_path, "문구 변경·작성에는 그대로 사용할 변경 문구가 필요함")
                if proposal.action_code == "UPDATE_PRODUCT_DESCRIPTION" and not plan.current_text:
                    issue("MISSING_CONDITION", plan_path, "상세 설명 변경에는 확보된 수정 대상 원문이 필요함")
                if plan.current_text and plan.current_text == plan.replacement_text:
                    issue("VALUE_MISMATCH", plan_path, "현재 문구와 변경 문구가 같음")
                if plan.replacement_text and re.search(r"안내된\s*기간|확인된\s*기간|추후\s*안내|여기에\s*입력|\bOO\b|\{\{", plan.replacement_text):
                    issue("MISSING_CONDITION", plan_path + "/replacement_text", "변경 문구에 미완성 표현이 있음. 확인된 사실로 완성하거나 확인 작업으로 전환해야 함")
            if proposal.action_code == "UPDATE_PRODUCT_DESCRIPTION" and plan.mode != "change":
                issue("CONDITION_CONFLICT", plan_path, "구체적인 문구 변경이 불가능하면 변경 행동 대신 확인 행동 또는 보류를 선택해야 함")
            check_copy(plan, document, policy.copy_checks, plan_path, issue, resolve_pointer)
            for j, ref in enumerate(plan.follow_up_metric_refs):
                try:
                    metric = resolve_pointer(document, ref)
                    if not ref.startswith("/analysis/") or not isinstance(metric, dict) or not {"status", "unit", "recent"}.issubset(metric):
                        raise KeyError(ref)
                except (KeyError, IndexError, ValueError, TypeError):
                    issue("UNKNOWN_REFERENCE", f"{plan_path}/follow_up_metric_refs/{j}", "추적 지표는 현재 분석 지표의 연결값이어야 함")

    # Numbers must be in typed claims/parameters; UI reads their associated metrics.
    # This deliberately restricts digit-bearing prose rather than claiming to verify all prose.
    prose_keys = {"statement", "verification_needed", "title", "reason", "steps",
                  "intended_outcome", "limitations", "message", "required_information",
                  "target", "checks_before_execution", "completion_check", "record_fields"}

    def check_prose(node, path="/result", prose=False):
        if isinstance(node, dict):
            for key, value in node.items():
                check_prose(value, path + "/" + key, key in prose_keys)
        elif isinstance(node, list):
            for i, value in enumerate(node):
                check_prose(value, path + "/" + str(i), prose)
        elif prose and isinstance(node, str):
            target = re.fullmatch(r"/result/proposals/(\d+)/execution_plan/target", path)
            checked = target_prose_without_source_quotes(result['proposals'][int(target[1])].get('execution_plan'), document, resolve_pointer) if target else node
            if re.search(r"[0-9]", checked):
                issue("UNBOUND_NUMBER", path, "자유 문장에 숫자를 쓰지 않고 numeric_claims 또는 parameters로 전달")

    for i, proposal in enumerate(result.get("proposals", [])):
        if can_draft_copy(document, proposal):
            plan = proposal["execution_plan"]
            path = f"/result/proposals/{i}/execution_plan"
            if plan["replacement_text"].startswith(plan["current_text"]):
                issue("WEAK_JUSTIFICATION", path + "/replacement_text", "옛 검색 제목 뒤에 키워드만 나열하지 말고 실제 용도·상품 형태를 앞에 두세요")
            if not plan["follow_up_metric_refs"]:
                issue("MISSING_CONDITION", path + "/follow_up_metric_refs", "실제 관측 가능한 다음 확인 지표가 필요합니다")
    identity_checks(result, document, issue)
    check_prose(result)
    hold_checks(result, document, issue)
    if result.get('type') == 'hold' and document['seller_conditions'].get('fulfillment_capacity') in {'enough', 'some', 'at_limit'}:
        for i, text in enumerate(result.get('required_information', [])):
            if re.search(r'(?:제작|생산|공급).{0,15}여력', text) and not re.search(r'(?:수량|몇\s*개|최대|주당|하루|기간|납기)', text):
                issue('WEAK_JUSTIFICATION', f'/result/required_information/{i}', '판매자가 이미 답한 공급 여력을 다시 요청함. 필요한 실제 수량·납기가 미확보라면 그 항목만 구체적으로 질문하세요')
    if (document.get("analysis", {}).get("customer_purchase") or {}).get("associations"):
        current_pairs = document["analysis"]["customer_purchase"]["associations"].get("pairs", [])
        def answered_request(text, pair):
            patterns = {"independent_purchase": r"(?:증정|의무\s*세트|독립.{0,8}구매)", "can_introduce": r"(?:판매|함께.{0,5}소개).{0,10}가능\s*(?:여부|한지|합니까|하나요)"}
            return any(pair.get("seller_confirmation", {}).get(key) in {"yes", "no"} and re.search(pattern, text) for key, pattern in patterns.items())
        if result.get("type") == "hold" and any(p.get("decision_support", {}).get("workflow_version") == "association-intro-2" for p in current_pairs):
            selected_indices = {int(m.group(1)) for ref in result.get("context_refs", []) if (m := re.match(r"^/analysis/customer_purchase/associations/pairs/(\d+)(?:/|$)", ref))}
            selected_pairs = [current_pairs[i] for i in selected_indices if i < len(current_pairs)]
            for i, text in enumerate(result.get("required_information", [])):
                if re.search(r"(?:동시\s*구매|함께\s*(?:산|구매|담긴)|조합\s*주문).{0,15}(?:건수|주문\s*수|발생\s*여부|비율)", text):
                    issue("WEAK_JUSTIFICATION", f"/result/required_information/{i}", "이미 제공된 동시 구매 집계를 추가 정보로 요구할 수 없음")
                if selected_pairs and all(answered_request(text, p) for p in selected_pairs):
                    issue("WEAK_JUSTIFICATION", f"/result/required_information/{i}", "판매자가 이미 답한 소개·독립 구매 조건을 다시 요구할 수 없음")
        risky = re.compile(r"(?:다음|향후|앞으로).{0,12}구매.{0,5}확률|(?:네이버|스마트스토어).{0,25}(?:개인별|고객별|유사도).{0,25}(?:노출\s*(?:순서|순위)|우선\s*노출|자동\s*추천)")
        def association_text(value, path="/result"):
            if isinstance(value, str) and any(risky.search(t) and not re.search(r"아닙|않|없|금지|불가|단정하지|확정하지|뜻하지", t) for t in re.split(r"[。.!?\n]", value)):
                issue("CONDITION_CONFLICT", path, "동시 구매 집계로 미래 구매 확률이나 네이버 개인별 노출 제어를 확정할 수 없음")
            elif isinstance(value, list):
                for i, v in enumerate(value):
                    association_text(v, f"{path}/{i}")
            elif isinstance(value, dict):
                for k, v in value.items():
                    association_text(v, f"{path}/{k}")
        association_text(result)
        for i, p in enumerate(result.get("proposals", [])):
            refs = p.get("context_refs", []) + (p.get("execution_plan") or {}).get("context_refs", [])
            pairs = document["analysis"]["customer_purchase"]["associations"].get("pairs", [])
            declared = {int(m.group(1)) for ref in refs if (m := re.match(r"^/analysis/customer_purchase/associations/pairs/(\d+)(?:/|$)", ref))}
            plan = p.get("execution_plan") or {}
            source, next_text = plan.get("current_text") or "", plan.get("replacement_text") or ""
            added = (next_text[len(source):] if source and next_text.startswith(source) else next_text.replace(source, '', 1)) if plan.get("mode") == "change" else ""
            normalize = lambda v: re.sub(r"\s+", "", unicodedata.normalize("NFKC", v or ""))
            inferred = {j for j, pair in enumerate(pairs) if len(normalize(pair.get("companion_product", {}).get("name"))) >= 4 and normalize(pair["companion_product"]["name"]) in normalize(added)}
            related = any(r.startswith("/analysis/customer_purchase/associations") for r in refs) or bool(inferred) or bool(re.search(r"(?:함께\s*(?:살펴볼\s*상품|살펴보|구매|소개)|연관\s*상품)", added))
            selected = declared | inferred
            for index in sorted(inferred - declared):
                issue("UNKNOWN_REFERENCE", f"/result/proposals/{i}/context_refs", f"새로 소개한 상대 상품의 조합 경로가 누락됨: /analysis/customer_purchase/associations/pairs/{index}")
            if related and any(pair.get("decision_support") for pair in pairs):
                if not selected:
                    issue("MISSING_CONDITION", f"/result/proposals/{i}", "사용한 상품 조합의 실제 경로가 필요함")
                if "E_PURCHASE_ASSOCIATIONS" not in p.get("evidence_refs", []):
                    issue("UNKNOWN_REFERENCE", f"/result/proposals/{i}", "동시 구매 집계 근거가 제안에 누락됨")
                for index in selected:
                    if index >= len(pairs) or not pairs[index].get("decision_support"):
                        continue
                    plan = p.get("execution_plan") or {}
                    support = pairs[index]["decision_support"]
                    if support.get("workflow_version") == "association-intro-2":
                        known_request = r"(?:동시\s*구매|함께\s*(?:산|구매|담긴)|조합\s*주문).{0,15}(?:건수|주문\s*수|발생\s*여부|비율).{0,12}(?:확인|점검|집계|계산|추적)"
                        for text in p.get("steps", []) + plan.get("checks_before_execution", []):
                            if re.search(known_request, text) and not re.search(r"(?:실행\s*(?:후|이후)|소개\s*(?:후|이후)|새로\s*발생|향후|앞으로|다음\s*수집)", text):
                                issue("WEAK_JUSTIFICATION", f"/result/proposals/{i}", "이미 계산한 동시 구매 건수·비율을 판매자에게 다시 확인시키지 말고 누락된 판매자 조건만 확인하세요")
                            if plan.get("mode") == "check" and answered_request(text, pairs[index]):
                                issue("WEAK_JUSTIFICATION", f"/result/proposals/{i}", "판매자가 이미 답한 소개·독립 구매 조건을 반복 점검하지 마세요")
                        if plan.get("mode") == "check" and support["status"] in {"intro_test_ready", "intro_pilot_ready"} and "detail" in (document["seller_conditions"].get("available_actions") or []) and (document["product"].get("detail_text") or "").strip():
                            issue("WEAK_JUSTIFICATION", f"/result/proposals/{i}", "소개 조건과 원문이 확보됐습니다. 반복 점검 대신 상세 설명의 정확한 위치와 붙여 넣을 소개 문구를 작성하세요")
                        if plan.get("mode") == "change" and p["action_code"] == "UPDATE_PRODUCT_DESCRIPTION":
                            normalize = lambda v: re.sub(r"\s+", "", unicodedata.normalize("NFKC", v or ""))
                            source, next_text = (plan.get("current_text") or "").strip(), (plan.get("replacement_text") or "").strip()
                            lines = [re.sub(r'^\d+[.)]\s*', '', line.strip()) for line in source.splitlines()]
                            anchor = any(len(line) >= 4 and normalize(line[:12]) in normalize(plan.get("target")) for line in lines)
                            if not anchor or not re.search(r"(?:아래|뒤|다음|하단|덧붙|이어서)", plan.get("target") or ""):
                                issue("MISSING_CONDITION", f"/result/proposals/{i}/execution_plan/target", "확보한 원문의 식별 문구와 그 바로 아래에 추가할 위치를 명시하세요")
                            added = next_text[len(source):].strip()
                            if not source or not next_text.startswith(source) or len(added) < 10:
                                issue("FACT_LOSS", f"/result/proposals/{i}/execution_plan/replacement_text", "기존 문단을 그대로 보존하고 그 뒤에 완성된 조합 소개 문구를 덧붙이세요")
                            names = [s for s in re.split(r"[\s/.,·]+", pairs[index].get("companion_product", {}).get("name", "")) if len(s) >= 2 and not re.search(r"\d", s) and s not in {"아임우드", "심상무", "상품", "선물", "나무"}]
                            if names and not any(normalize(s) in normalize(added) for s in names):
                                issue("MISSING_CONDITION", f"/result/proposals/{i}/execution_plan/replacement_text", "추가 소개 문구에 함께 소개할 상대 상품을 실제 이름으로 명시하세요")
                            if support["status"] == "intro_pilot_ready" and not any(re.search(r"(?:사례|표본|주문).*(?:적|부족)|소규모.*시험", v) for v in result.get("limitations", [])):
                                issue("MISSING_CONDITION", "/result/limitations", "사례가 적은 조합은 제한된 소개 시험이며 효과가 확인되지 않았다는 한계를 표시하세요")
                            if re.search(r"인기\s*(?:조합|상품)|검증된\s*조합|많은\s*(?:고객|분).*(?:함께|선택)|구매\s*확률", added):
                                issue("UNSUPPORTED_FACT", f"/result/proposals/{i}/execution_plan/replacement_text", "동시 구매 관측을 인기·검증된 조합 또는 미래 구매 확률로 홍보할 수 없음")
                    if plan.get("mode") == "change":
                        if pairs[index]["decision_support"]["status"] not in {"intro_test_ready", "intro_pilot_ready"} or document["seller_conditions"].get("fulfillment_capacity") not in {"enough", "some"}:
                            issue("CONDITION_CONFLICT", f"/result/proposals/{i}", "독립 구매·판매 가능·공급 조건 확인 전 조합 소개를 변경할 수 없음")
                        if p["action_code"] == "UPDATE_PRODUCT_DESCRIPTION" and "detail" not in (document["seller_conditions"].get("available_actions") or []):
                            issue("CONDITION_CONFLICT", f"/result/proposals/{i}", "판매자가 상세페이지 수정을 가능한 작업으로 선택하지 않음")
                        if not all(f"/analysis/customer_purchase/associations/pairs/{index}/metrics/{k}" in plan.get("follow_up_metric_refs", []) for k in ("anchor_orders", "pair_orders")):
                            issue("MISSING_CONDITION", f"/result/proposals/{i}", "조합 시험에 기준 상품 주문 수와 조합 주문 수의 추적 경로가 필요함")
            if any(r.startswith("/analysis/customer_purchase/associations") for r in refs) and p["action_code"] in {"ADJUST_PRICE", "ADJUST_AD_BUDGET"}:
                issue("CONDITION_CONFLICT", f"/result/proposals/{i}", "함께 구매 집계만으로 가격·광고 예산 변경을 결정하지 않습니다. 마진·광고 성과를 별도로 확인하세요.")
    comparison = (document.get("analysis", {}).get("channel_response") or {}).get("comparison")
    if comparison and result["type"] == "proposals":
        labels = {"blog": r"네이버 블로그|블로그", "threads": r"Threads|스레드", "x": "X", "daangn": "당근"}
        for i, p in enumerate(result["proposals"]):
            if p["action_code"] != "CREATE_CHANNEL_CONTENT":
                continue
            path = f"/result/proposals/{i}"
            plan = p.get("execution_plan") or {}
            if not any(r == "/analysis/channel_response/comparison" or r.startswith("/analysis/channel_response/comparison/") for r in p.get("context_refs", [])):
                issue("UNKNOWN_REFERENCE", path + "/context_refs", "같은 조건의 채널 비교 근거가 필요합니다")
            if plan.get("mode") != "change" or not (plan.get("replacement_text") or "").strip():
                issue("MISSING_CONDITION", path + "/execution_plan/replacement_text", "채널 작성 화면에 바로 붙일 완성 문구가 필요합니다")
            target = plan.get("target") or ""
            if not any(re.search(labels[k], target) for k in comparison.get("test_channels", []) if k in labels) or not re.search(r"제목|본문|첫\s*문장|도입|게시글|포스팅", target):
                issue("MISSING_CONDITION", path + "/execution_plan/target", "시험 후보 채널과 구체적 작성 위치를 지정하세요")
            if "/analysis/channel_response/comparison/next_test/metric" not in plan.get("follow_up_metric_refs", []):
                issue("MISSING_CONDITION", path + "/execution_plan/follow_up_metric_refs", "게시 후 같은 일주일의 게시물당 링크 클릭을 연결하세요")
            if not re.search(r"(?:게시|발행).*(?:날|일|시점)|published_at|posted_at|publish_date", " ".join(plan.get("record_fields", []))):
                issue("MISSING_CONDITION", path + "/execution_plan/record_fields", "실제 게시일을 기록해야 합니다")
    return body, OutputValidation(status="failed" if issues else "passed", issues=issues)
