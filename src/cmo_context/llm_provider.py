"""Provider boundary. Default mock mode makes no network requests."""
import json
import os
import re
from dataclasses import dataclass, field
from typing import Protocol

import httpx

from .decision_contract import Usage
from .openai_runtime import OPENAI_MODEL, OPENAI_REASONING_EFFORT
from .prompts import strict_schema
from .gemini_contract import DEFAULT_GEMINI_MODEL, gemini_request


class ProviderError(Exception):
    def __init__(self, code: str, *, usage: Usage | None = None, raw_text: str | None = None,
                 response_id: str | None = None):
        super().__init__(code)
        self.code = code
        self.usage = usage or Usage()
        self.raw_text = raw_text
        self.response_id = response_id


@dataclass
class ModelReply:
    text: str
    usage: Usage = field(default_factory=Usage)
    provider_response_id: str | None = None


class DecisionModel(Protocol):
    provider: str
    model: str

    def generate(self, messages: list[dict[str, str]]) -> ModelReply: ...


class MockDecisionModel:
    provider = "mock"
    model = "fixture-decision-v1"

    def generate(self, messages: list[dict[str, str]]) -> ModelReply:
        # The first user message carries Context; rewrite feedback does not replace it.
        payload = next(m["content"].split("\n", 1)[1] for m in messages if m["role"] == "user")
        context = json.loads(payload)
        conditions = context["seller_conditions"]
        metric = context["analysis"]["orders"]["initial_quantity"]
        metric_ref = "/analysis/orders/initial_quantity"
        report = context["analysis"].get("sales_report")
        if metric["recent"] is None and report:
            metric = report["metrics"]["paid_quantity"]
            metric_ref = "/analysis/sales_report/metrics/paid_quantity"
        if conditions["goal"] is None:
            result = {"type": "hold", "reason_code": "INSUFFICIENT_DATA",
                      "message": "판매자 목표를 확인한 뒤 대응 후보를 작성합니다.",
                      "context_refs": ["/seller_conditions/goal"], "required_information": ["판매자 목표"]}
        else:
            has_ad = context["analysis"]["advertising"]["status"] != "unavailable"
            capacity_zero = conditions["additional_weekly_capacity"] == 0
            action = "CHECK_DELIVERY_NOTICE" if capacity_zero else "REVIEW_AD_SETTINGS" if has_ad else "OBSERVE_ORDERS"
            texts = {
                "CHECK_DELIVERY_NOTICE": ("현재 제작·배송 안내 확인", "추가 공급이 어려운 조건이므로 현재 안내와 실제 운영 조건을 먼저 대조합니다.",
                                          ["상품에 표시된 제작·배송 안내를 확인합니다.", "실제 운영 조건과 다른 내용이 있다면 수정 내용을 기록합니다."], "운영 조건과 안내의 불일치 줄이기"),
                "REVIEW_AD_SETTINGS": ("광고 집행 변경 기록 확인", "광고 자료와 운영 변경 기록을 함께 확인한 뒤 대응 방향을 결정합니다.",
                                       ["비교 기간에 광고 중지·예산 변경이 있었는지 확인합니다.", "확인한 변경 날짜와 내용을 기록합니다."], "수치 변화와 운영 변경의 관계 점검"),
                "OBSERVE_ORDERS": ("주문 흐름과 운영 기록 확인", "확인된 주문 자료와 운영 조건을 함께 살펴봅니다.",
                                   ["주별 주문 흐름과 자료 누락 여부를 확인합니다.", "행사·가격 변경 등 운영 기록을 보완합니다."], "비교 가능한 판매 흐름 확보"),
            }
            title, reason, steps, outcome = texts[action]
            target, checks, complete = {
                "CHECK_DELIVERY_NOTICE": (
                    "스마트스토어 상품 상세 설명의 주문 제작·배송 안내",
                    ["상세 설명에서 주문 제작·배송 안내 문구를 찾아 실제 제작 방식과 대조합니다.",
                     "현재 납기를 판매자에게 확인하고, 안내와 다르면 원문과 확인한 납기를 기록한 뒤 수정안을 요청합니다."],
                    "현재 안내 원문과 실제 제작 방식·납기가 기록되고, 일치 여부가 확인되어야 합니다."),
                "REVIEW_AD_SETTINGS": (
                    "선택 상품과 연결된 검색광고의 집행 변경 이력",
                    ["상품과 연결된 광고의 중지·예산 변경 이력을 비교 기간별로 확인합니다.",
                     "변경 날짜와 사유를 기록하고 주문·클릭 변화와 함께 대조합니다."],
                    "해당 광고의 변경 날짜·항목·사유와 비교 기간이 기록되어야 합니다."),
                "OBSERVE_ORDERS": (
                    "선택 상품의 주문 집계 기간과 운영 변경 기록",
                    ["비교 기간의 수집 누락 날짜를 확인하고, 미확보 값을 주문 없음으로 처리하지 않습니다.",
                     "판매자가 확인한 행사·가격·판매 상태 변경 날짜를 같은 기록에 남깁니다."],
                    "비교 가능한 날짜와 누락 날짜가 구분되고 운영 변경 날짜가 기록되어야 합니다."),
            }[action]
            plan = {"mode": "check", "target": target, "context_refs": [metric_ref, "/seller_conditions/goal"],
                    "current_text_ref": None, "current_text": None, "replacement_text": None,
                    "checks_before_execution": checks, "completion_check": complete,
                    "record_fields": ["확인 날짜", "현재 안내 또는 설정", "확인된 운영 조건", "함께 바뀐 조건"],
                    "follow_up_metric_refs": [metric_ref] if metric["recent"] is not None else []}
            claims = [{"metric_ref": metric_ref, "field": name, "value": metric[name],
                       "unit": "%" if name == "change_percent" else metric["unit"]}
                      for name in ["previous", "recent", "difference", "change_percent"] if metric[name] is not None]
            statement = ("판매분석의 결제 상품 수량과 변화량을 확인했습니다." if report and metric_ref.endswith("paid_quantity") else "비교 기간의 최초 주문 수량과 변화량을 확인했습니다.") if claims else "주문 비교에 필요한 자료가 부족합니다."
            result = {"type": "proposals", "observations": [
                {"observation_id": "o1", "statement": statement, "context_refs": [metric_ref],
                 "evidence_refs": metric["evidence_refs"], "numeric_claims": claims}],
                "hypotheses": [], "proposals": [
                    {"proposal_id": "p1", "action_code": action, "priority": "medium", "title": title, "reason": reason,
                     "context_refs": ["/seller_conditions/goal", "/seller_conditions/additional_weekly_capacity", metric_ref],
                     "evidence_refs": metric["evidence_refs"], "hypothesis_refs": [], "steps": steps,
                     "intended_outcome": outcome, "parameters": {"budget_change_won": None, "price_won": None},
                     "execution_plan": plan}],
                "limitations": ["관측된 변화만으로 특정 대응의 효과나 주문 변화의 원인을 확정하지 않습니다."]}
        return ModelReply(text=json.dumps({"result": result}, ensure_ascii=False))


class OpenAIResponsesModel:
    provider = "openai"

    def __init__(self, model: str, api_key: str, transport=None, max_output_tokens: int = 3000,
                 *, reasoning_effort: str | None = None):
        self.model = model
        self._api_key = api_key
        self.transport = transport
        self.max_output_tokens = max_output_tokens
        self.reasoning_effort = reasoning_effort

    def generate(self, messages: list[dict[str, str]], *, schema: dict | None = None) -> ModelReply:
        if not self._api_key or not self.model:
            raise ProviderError("MODEL_NOT_CONFIGURED")
        request = {"model": self.model, "input": messages, "store": False,
                   "max_output_tokens": self.max_output_tokens,
                   "text": {"format": {"type": "json_schema", "name": "cmo_decision", "strict": True,
                                         "schema": schema or strict_schema()}}}
        if self.reasoning_effort:
            request["reasoning"] = {"effort": self.reasoning_effort}
        try:
            with httpx.Client(transport=self.transport, timeout=60, follow_redirects=False) as client:
                response = client.post("https://api.openai.com/v1/responses", json=request,
                                       headers={"Authorization": "Bearer " + self._api_key})
                if response.status_code >= 400:
                    # Do not persist provider error bodies, request headers, or API keys.
                    raise ProviderError("MODEL_HTTP_" + str(response.status_code))
                data = response.json()
        except httpx.RequestError as exc:
            raise ProviderError("MODEL_NETWORK_ERROR") from exc
        except (ValueError, TypeError) as exc:
            raise ProviderError("MODEL_INVALID_RESPONSE") from exc
        if not isinstance(data, dict):
            raise ProviderError("MODEL_INVALID_RESPONSE")
        raw_usage = data.get("usage") or {}
        details = raw_usage.get("input_tokens_details") or {}
        usage = Usage(input_tokens=raw_usage.get("input_tokens"), output_tokens=raw_usage.get("output_tokens"),
                      cached_input_tokens=details.get("cached_tokens"))
        text = []
        refused = False
        for item in data.get("output", []):
            if item.get("type") != "message":
                continue
            for part in item.get("content", []):
                if part.get("type") == "refusal":
                    refused = True
                if part.get("type") == "output_text":
                    text.append(part["text"])
        if data.get("status") != "completed":
            raise ProviderError("MODEL_INCOMPLETE", usage=usage, raw_text="".join(text) or None, response_id=data.get("id"))
        if refused:
            raise ProviderError("MODEL_REFUSAL", usage=usage, response_id=data.get("id"))
        if not text:
            raise ProviderError("MODEL_EMPTY_OUTPUT", usage=usage, response_id=data.get("id"))
        return ModelReply(text="".join(text), provider_response_id=data.get("id"),
                          usage=usage)


class GeminiGenerateContentModel:
    provider = "gemini"

    def __init__(self, model: str, api_key: str, transport=None, max_output_tokens: int = 4096):
        self.model = model
        self._api_key = api_key
        self.transport = transport
        self.max_output_tokens = max_output_tokens

    def generate(self, messages: list[dict[str, str]], *, schema: dict | None = None) -> ModelReply:
        if not self._api_key or not re.fullmatch(r"[a-zA-Z0-9._-]+", self.model):
            raise ProviderError("MODEL_NOT_CONFIGURED")
        try:
            with httpx.Client(transport=self.transport, timeout=45, follow_redirects=False) as client:
                response = client.post(
                    "https://generativelanguage.googleapis.com/v1beta/models/" + self.model + ":generateContent",
                    json=gemini_request(messages, self.max_output_tokens, schema=schema),
                    headers={"x-goog-api-key": self._api_key})
                if response.status_code >= 400:
                    raise ProviderError("MODEL_HTTP_" + str(response.status_code))
                if len(response.content) > 250000:
                    raise ProviderError("MODEL_INVALID_RESPONSE")
                data = response.json()
        except httpx.TimeoutException as exc:
            raise ProviderError("MODEL_TIMEOUT") from exc
        except httpx.RequestError as exc:
            raise ProviderError("MODEL_NETWORK_ERROR") from exc
        except (ValueError, TypeError) as exc:
            raise ProviderError("MODEL_INVALID_RESPONSE") from exc
        try:
            metadata = data.get("usageMetadata") or {}
            output = metadata.get("candidatesTokenCount")
            if output is not None: output += metadata.get("thoughtsTokenCount", 0)
            usage = Usage(input_tokens=metadata.get("promptTokenCount"), output_tokens=output,
                          cached_input_tokens=metadata.get("cachedContentTokenCount"))
            candidates = data.get("candidates") or []
            candidate = candidates[0] if candidates else {}
            text = "".join(part["text"] for part in candidate.get("content", {}).get("parts", [])
                           if not part.get("thought") and isinstance(part.get("text"), str))
            response_id = data.get("responseId")
            if response_id is not None and not re.fullmatch(r"[a-zA-Z0-9_-]{1,200}", response_id):
                response_id = None
        except (AttributeError, ValueError, TypeError, KeyError, IndexError) as exc:
            raise ProviderError("MODEL_INVALID_RESPONSE") from exc
        if candidate.get("finishReason") == "MAX_TOKENS":
            raise ProviderError("MODEL_INCOMPLETE", usage=usage, raw_text=text[:100000] or None, response_id=response_id)
        if (data.get("promptFeedback") or {}).get("blockReason") or candidate.get("finishReason") in {
            "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"}:
            raise ProviderError("MODEL_REFUSAL", usage=usage, response_id=response_id)
        if candidate.get("finishReason") != "STOP":
            raise ProviderError("MODEL_INCOMPLETE", usage=usage, raw_text=text[:100000] or None, response_id=response_id)
        if not text:
            raise ProviderError("MODEL_EMPTY_OUTPUT", usage=usage, response_id=response_id)
        if len(text) > 100000:
            raise ProviderError("MODEL_INVALID_RESPONSE", usage=usage, response_id=response_id)
        return ModelReply(text=text, usage=usage, provider_response_id=response_id)


def model_from_environment() -> DecisionModel:
    provider = os.getenv("CMO_LLM_PROVIDER", "mock")
    if provider == "mock":
        return MockDecisionModel()
    if provider == "openai":
        return OpenAIResponsesModel(model=os.getenv("CMO_LLM_MODEL") or os.getenv("CMO_OPENAI_MODEL") or OPENAI_MODEL, api_key=os.getenv("OPENAI_API_KEY", ""), reasoning_effort=OPENAI_REASONING_EFFORT)
    if provider == "gemini":
        return GeminiGenerateContentModel(model=os.getenv("CMO_LLM_MODEL", "") or DEFAULT_GEMINI_MODEL,
                                          api_key=os.getenv("GEMINI_API_KEY", ""))
    raise ValueError("unsupported CMO_LLM_PROVIDER; use mock, openai or gemini")
