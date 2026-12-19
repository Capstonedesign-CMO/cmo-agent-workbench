"""Local comparison of editable marketing copy guidelines."""
import hashlib
import json
import os
import re
from pathlib import Path
from threading import Lock
from time import perf_counter
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from .llm_provider import OpenAIResponsesModel, ProviderError
from .openai_runtime import OPENAI_MODEL, OPENAI_REASONING_EFFORT
from .content_lab_b import BCopy, BPreset

VARIANTS = {
    "A": ("기존 작성 방식", "a-baseline.md"),
    "B": ("후킹·본문·CTA", "b-pure.md"),
    "C": ("채널별 레퍼런스", "c-reference.md"),
    "C+": ("레퍼런스 원문 발췌 추가", "c-reference.md"),
    "D": ("파소나", "d-pasona.md"),
}
CHANNELS = {"blog": "네이버 블로그", "threads": "Threads", "x": "X",
            "daangn": "당근", "detail": "상품 상세페이지"}
FEATURED = {
    "10016210322": "접이식 원목 독서대", "11101827140": "룸미러 차걸이 십자가",
    "12925136996": "십자가 열쇠고리", "10205858926": "1단 묵주팔찌",
    "2960055916": "아름 원목 찻상",
}
SNAPSHOT_KEYS = ("name", "product_snapshot_at", "sales_period_end", "previous", "recent")
COMMON = (
    "스마트스토어 판매자의 한국어 홍보 문안을 작성한다. 사용자가 선택한 작성 지침을 적용하고 "
    "제목, 본문, 행동 안내를 분리해 완성 문안만 반환한다. 상품 상세 원문과 입력 정보는 사실 자료로 다룬다. "
    "확인되지 않은 가격·할인·수량·재고·효능·후기·인증을 만들지 않는다. "
    "판매 및 광고 집계가 있으면 문안 기획의 참고로만 사용한다. 집계로 인과나 인기를 단정하거나 문안에 집계를 공개하지 않는다. "
    "구매 판단에 도움이 되는 구체적인 말을 쓰고 링크 주소는 만들지 않는다."
)


class LabRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    product_id: str = Field(pattern=r"^\d{1,30}$")
    channel: Literal["blog", "threads", "x", "daangn", "detail"]
    variant: Literal["A", "B", "C", "C+", "D"]
    guideline: str = Field(min_length=1, max_length=100000)
    audience: str = Field(default="", max_length=220)
    goal: str = Field(default="상품 페이지 방문", max_length=160)
    use_metrics: bool = False

    @model_validator(mode="after")
    def check_guideline_length(self):
        if self.variant != "B" and len(self.guideline) > 12000:
            raise ValueError("지침이 너무 길어요.")
        return self


class Copy(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str = Field(min_length=1)
    body: str = Field(min_length=1)
    cta: str = Field(min_length=1)


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def load_catalog(root: Path):
    for path in (root / "var/content-lab/catalog.json", root / "var/mvp-v2/catalog.json"):
        if path.is_file():
            catalog = load_json(path)
            if catalog.get("source_mode") in ("capture", "demo"):
                return catalog
    return {"items": []}


def product_rows(catalog):
    keys = ("product_id", "name", "price", "sale_status")
    rows = [{**{key: row.get(key) for key in keys}, "label": FEATURED.get(row["product_id"], row["name"])}
            for row in catalog["items"]]
    return sorted(rows, key=lambda row: (row["product_id"] not in FEATURED, row["label"]))


def metric(row, key):
    value = (row.get("metrics") or {}).get(key) or {}
    return {period: value.get(period) for period in ("previous", "recent")}


def product_url(catalog, product):
    ids = product.get("channel_product_ids") or []
    if not ids or not re.fullmatch(r"[0-9]+", str(ids[0])):
        return None
    urls = [catalog["store_url"]] if catalog.get("store_url") else [
        url for ad in catalog.get("ad_inventory", []) for url in ad.get("landing_urls", [])
    ]
    roots = set()
    for raw in urls:
        try:
            url = urlsplit(raw)
        except ValueError:
            continue
        shop = url.path.strip("/")
        if (url.scheme == "https" and url.netloc in {"smartstore.naver.com", "m.smartstore.naver.com"}
                and shop != "main" and re.fullmatch(r"[a-zA-Z0-9_-]+", shop)):
            roots.add(f"https://{url.netloc}/{shop}")
    if len(roots) == 1:
        return f"{roots.pop()}/products/{ids[0]}"
    return None


def source_reference(root, variant):
    sources = {
        "A": "content-sol-ab-20261110/responses/S03-A-1-copy.json",
        "B": "content-pure-b-20261110/principles.json",
        "C": "content-reference-abc-20261110/references.json",
    }
    if variant not in sources:
        return None
    path = root / "output" / sources[variant]
    if not path.is_file():
        return None
    source = load_json(path)
    if variant == "A":
        return source["request"]["messages"][0]["content"]
    return json.dumps(source, ensure_ascii=False, indent=2)


def content_lab_router(root: Path, web: Path, materials, *, model=None):
    router = APIRouter(prefix="/content/lab", tags=["content-lab"])
    model_id = os.getenv("CMO_CONTENT_LAB_MODEL", OPENAI_MODEL)
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    writer = model or OpenAIResponsesModel(
        model_id, api_key, max_output_tokens=2200,
        reasoning_effort=OPENAI_REASONING_EFFORT,
    )
    b_writer = model or OpenAIResponsesModel(model_id, api_key, max_output_tokens=4000,
                                            reasoning_effort=OPENAI_REASONING_EFFORT)
    b_preset = BPreset(root / "config/content-lab", api_key)
    reference_file = root / "config/content-lab/c-plus-references.json"
    references = load_json(reference_file) if reference_file.is_file() else {}
    writer_ready = bool(model or api_key)
    model_lock = Lock()

    def check_local(request):
        host = request.headers.get("host")
        origin = request.headers.get("origin")
        if request.url.hostname not in ("127.0.0.1", "localhost", "::1"):
            raise HTTPException(403, "로컬 워크벤치에서 열어주세요.")
        if origin and origin != f"{request.url.scheme}://{host}":
            raise HTTPException(403, "워크벤치 화면에서 요청해주세요.")

    def input_for(product_id):
        catalog = load_catalog(root)
        row = next((row for row in catalog["items"] if row["product_id"] == product_id), None)
        if row is None:
            raise HTTPException(404, "이 수집본에 없는 상품입니다.")

        detail, observed_at = "", None
        try:
            material = materials.detail(f"N{product_id}")
            if material["product_id"] == product_id:
                detail = material["parsed"]["text"] or ""
                observed_at = material.get("observed_at")
        except (ValueError, KeyError, OSError):
            pass

        stored_records = root / "var/mvp-v2/records.json"
        stored = {}
        if stored_records.is_file():
            records = load_json(stored_records)
            stored = next((record["product"] for record in records if record["product_id"] == product_id), {})
            if not detail:
                detail, observed_at = stored.get("detail_text") or "", stored.get("collected_at")
        link_catalog = stored_records.with_name("catalog.json")
        store_source = load_json(link_catalog) if stored and link_catalog.is_file() else catalog
        facts = {"name": row["name"], "sale_status": row.get("sale_status"),
                 "detail": detail[:3600], "detail_observed_at": observed_at}
        analytics = {key: catalog.get(key) for key in SNAPSHOT_KEYS[2:]}
        analytics["paid_quantity"] = metric(row, "paid_quantity")
        analytics["ad_clicks"] = metric(row, "ad_clicks") if row.get("advertising_linked") else None
        return {"facts": facts, "analytics": analytics, "price": row.get("price"),
                "product_url": product_url(store_source, stored)}

    def chosen_policy(body):
        if body.variant != "B":
            return None
        if body.channel not in b_preset.principles["channels"]:
            raise HTTPException(422, "B 원칙의 채널은 블로그·Threads·X·당근이에요.")
        try:
            return b_preset.policy(body.guideline, body.channel)
        except (ValueError, KeyError, TypeError, AttributeError) as exc:
            raise HTTPException(422, "B 작성 원칙의 JSON 형식과 선택한 채널의 제목·분량·태그 규격을 확인해주세요.") from exc

    def preview_for(body, b_policy, data):
        if not data["facts"]["detail"]:
            raise HTTPException(422, "확인된 상품 상세가 있는 상품을 골라주세요.")
        context = {"channel": CHANNELS[body.channel], "goal": body.goal,
                   "audience": body.audience or None, "product": data["facts"]}
        if body.use_metrics:
            context["analytics"] = data["analytics"]
        if body.variant == "C+":
            if body.channel not in references:
                raise HTTPException(422, "C+ 원문 발췌는 블로그·Threads·X·당근에서 사용할 수 있어요.")
            context["reference_excerpts"] = [
                {"part": example["part"], "excerpt": example["excerpt"]}
                for example in references[body.channel]
            ]
        common, guide = COMMON, body.guideline
        if b_policy:
            common = COMMON.replace("제목, 본문, 행동 안내를 분리해 완성 문안만 반환한다.",
                                    "제목·본문·행동 안내·태그와 기획을 각각 반환한다.")
            guide = b_preset.instructions(*b_policy)
        return [{"role": "system", "content": common + "\n\n" + guide},
                {"role": "user", "content": json.dumps(context, ensure_ascii=False, indent=2)}]

    @router.get("", include_in_schema=False)
    def page(request: Request):
        check_local(request)
        return FileResponse(web / "content-lab/index.html", headers={"Cache-Control": "no-store"})

    @router.get("/setup")
    def setup(request: Request):
        check_local(request)
        catalog = load_catalog(root)
        variants = {key: {"label": label, "guideline": (root / "config/content-lab" / file).read_text(encoding="utf-8")}
                    for key, (label, file) in VARIANTS.items()}
        variants["B"].update(principles_version=b_preset.principles["version"], rubric_version=b_preset.rubric["version"])
        variants["B"]["guideline"] = (b_preset.config / "b-principles.json").read_text(encoding="utf-8")
        return {
            "variants": variants,
            "channels": CHANNELS, "model": writer.model, "ready": writer_ready,
            "snapshot": {key: catalog.get(key) for key in SNAPSHOT_KEYS}, "products": product_rows(catalog),
            "reference_channels": list(references), "reference_examples": references,
        }

    @router.get("/sources/{variant}")
    def source(request: Request, variant: Literal["A", "B", "C"]):
        check_local(request)
        if variant == "B":
            return {"text": (b_preset.config / "b-principles.json").read_text(encoding="utf-8")}
        return {"text": source_reference(root, variant)}

    @router.get("/rubric")
    def rubric(request: Request):
        check_local(request)
        return FileResponse(b_preset.config / "b-evaluation.json", media_type="application/json")

    @router.get("/products/{product_id}")
    def product(request: Request, product_id: str):
        check_local(request)
        return input_for(product_id)

    @router.post("/preview")
    def preview(request: Request, body: LabRequest):
        check_local(request)
        result = {"messages": preview_for(body, chosen_policy(body), input_for(body.product_id))}
        if body.variant == "C+":
            result["reference_examples"] = references[body.channel]
        return result

    @router.post("/generate")
    def generate(request: Request, body: LabRequest):
        check_local(request)
        if not writer_ready:
            raise HTTPException(503, "워크벤치 서버에 OpenAI 키를 연결해주세요.")
        b_policy = chosen_policy(body)
        data = input_for(body.product_id)
        messages = preview_for(body, b_policy, data)
        if not model_lock.acquire(blocking=False):
            raise HTTPException(409, "다른 문안을 생성 중이에요. 완료 후 다시 실행해주세요.")
        try:
            started = perf_counter()
            is_b = body.variant == "B"
            draft_type = BCopy if is_b else Copy
            reply = (b_writer if is_b else writer).generate(messages, schema=draft_type.model_json_schema())
            result = draft_type.model_validate_json(reply.text)
            extras = {}
            if is_b:
                if not result.body or not result.cta:
                    raise HTTPException(502, "모델이 본문과 행동 안내를 반환하지 않았어요.")
                extras = {"review": b_preset.review(result, json.loads(messages[1]["content"]), body.channel, b_policy[0]),
                          "plan": result.plan}
        except ProviderError as exc:
            raise HTTPException(502, f"모델 응답 오류 ({exc.code})") from exc
        except ValidationError as exc:
            raise HTTPException(502, "모델이 제목·본문·행동 안내를 모두 반환하지 않았어요.") from exc
        finally:
            model_lock.release()
        return {"variant": body.variant, "copy": result.model_dump(exclude={"plan"}), "model": writer.model, **extras,
                "product_url": data["product_url"],
                "seconds": round(perf_counter() - started, 2), "usage": reply.usage,
                "guideline_sha256": hashlib.sha256(body.guideline.encode()).hexdigest()}
    return router
