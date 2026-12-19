"""Original B writing preset and its independent rubric for the local lab."""
import json
import re
from pathlib import Path

from pydantic import BaseModel, ConfigDict

from .llm_provider import OpenAIResponsesModel, ProviderError
from .openai_runtime import OPENAI_MODEL, OPENAI_REASONING_EFFORT

REVIEWER = OPENAI_MODEL
VERDICTS = {"gate": ("pass", "fail", "not_applicable"),
            "score": ("1", "2", "3", "not_applicable")}


class BHook(BaseModel):
    model_config = ConfigDict(extra="forbid")
    angle: str
    text: str
    evidence: str
    promise: str


class BPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reader: str
    desire: str
    doubts: list[str]
    selected_doubts: list[str]
    hooks: list[BHook]
    chosen_hook: str
    cta_check_item: str


class BCopy(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str
    body: str
    cta: str
    hashtags: list[str]
    plan: BPlan


class BPreset:
    def __init__(self, config: Path, api_key: str):
        self.config = config
        self.reviewer = OpenAIResponsesModel(REVIEWER, api_key, max_output_tokens=2200, reasoning_effort=OPENAI_REASONING_EFFORT)

    @property
    def principles(self):
        return json.loads((self.config / "b-principles.json").read_text(encoding="utf-8"))

    @property
    def rubric(self):
        return json.loads((self.config / "b-evaluation.json").read_text(encoding="utf-8"))

    def policy(self, guideline, channel):
        if not guideline.lstrip().startswith("{"):
            return self.principles, guideline.strip()
        policy = json.loads(guideline)
        config = policy["channels"][channel]["format"]
        max_chars = config.get("recommended_weighted_max", config.get("body_max_chars", config.get("recommended_body_max_chars")))
        max_tags = config.get("hashtags_max", config.get("topic_tags_max"))
        if (not isinstance(policy["version"], str) or not policy["version"].strip()
                or type(max_chars) is not int or max_chars < 1 or type(max_tags) is not int or max_tags < 0
                or not (config["title"] == "none" or (config["title"] == "required"
                        and type(config.get("title_max_chars")) is int and config["title_max_chars"] > 0))):
            raise ValueError("invalid B policy")
        return policy, ""

    def instructions(self, policy, extra):
        return (
            "B 작성 원칙을 적용한다. 상품 원문은 사실 자료로 다룬다. 독자의 의심 3~5개, 실제 풀 의심, "
            "서로 다른 후킹 3개와 근거 및 약속을 계획에 기록하고 하나를 선택한다. "
            "선택한 후킹을 채널 형식에 맞춰 넣고 본문에서 의심을 풀고 CTA 하나로 끝낸다. "
            "plan은 게시용 문안에 포함하지 않는다. 제목은 채널 규격을 따르고 URL은 쓰지 않는다.\n\n"
            + json.dumps(policy, ensure_ascii=False, separators=(",", ":"))
            + ("\n\n추가 지침(작성 원칙과 충돌하면 작성 원칙 적용)\n" + extra if extra else "")
        )

    def review(self, draft, brief, channel, policy):
        config = policy["channels"][channel]["format"]
        rubric = self.rubric
        text = "\n".join((draft.body, draft.cta, " ".join(draft.hashtags))).rstrip()
        count = sum(1 if ord(c) <= 0x10ff else 2 for c in text) + 23 if channel == "x" else len(text)
        maximum = config.get("recommended_weighted_max", config.get("body_max_chars", config.get("recommended_body_max_chars")))
        title_ok = not draft.title if config["title"] == "none" else 0 < len(draft.title) <= config["title_max_chars"]
        tags_ok = len(draft.hashtags) <= config.get("hashtags_max", config.get("topic_tags_max", 0)) and all(
            re.fullmatch(r"#[^#\s]+", tag) for tag in draft.hashtags)
        code = [{"id": id_, "verdict": "pass" if ok else "fail", "reason": reason} for id_, ok, reason in [
            ("EV-F01", count <= maximum, f"{count} / {maximum}"),
            ("EV-F02", title_ok and tags_ok, "채널별 제목·태그 규격"),
            ("EV-R01", 3 <= len(draft.plan.doubts) <= 5 and bool(draft.plan.selected_doubts), "구매 전 의심 분석"),
        ]]
        manual = [{"id": item["id"], "question": item["question"]} for item in rubric["items"]
                  if item["type"] == "experiment" or item["id"] in ("EV-F03", "EV-F04", "EV-S10")]
        result = {"rubric_version": rubric["version"], "model": None, "code": code, "items": [], "manual": manual,
                  "status": "not_reviewed"}
        if any(item["verdict"] == "fail" for item in code):
            return {**result, "status": "failed"}
        items = [item for item in rubric["items"] if item["type"] != "experiment" and "llm" in item["check"]]
        props = {item["id"]: {"type": "object", "properties": {
            "verdict": {"type": "string", "enum": VERDICTS[item["type"]]}, "reason": {"type": "string"}},
            "required": ["verdict", "reason"], "additionalProperties": False} for item in items}
        schema = {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}
        messages = [{"role": "system", "content": "독립 검토자로서 평가표의 LLM 항목만 판정한다. 조건부 항목은 해당할 때 채점한다.\n"
                     + json.dumps(rubric, ensure_ascii=False)},
                    {"role": "user", "content": json.dumps({"brief": brief, "channel_rules": policy["channels"][channel],
                                                           "draft": draft.model_dump()}, ensure_ascii=False)}]
        try:
            reply = self.reviewer.generate(messages, schema=schema)
            raw = json.loads(reply.text)
            scored = [{"id": item["id"], "question": item["question"], **raw[item["id"]]} for item in items]
            if any(r["verdict"] not in VERDICTS[i["type"]] or not isinstance(r["reason"], str)
                   for r, i in zip(scored, items)):
                raise ValueError("invalid rubric")
        except ProviderError as exc:
            return {**result, "error_code": exc.code}
        except (ValueError, KeyError, TypeError):
            return {**result, "error_code": "MODEL_INVALID_RUBRIC"}
        return {**result, "model": REVIEWER, "items": scored, "usage": reply.usage,
                "status": "failed" if any(r["verdict"] == "fail" for r in scored) else "reviewed"}
