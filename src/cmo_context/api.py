import json
import os
from datetime import date
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .models import Context, ContextRequest, Issues, Observations, ProductList
from .provider import DataError, FileSnapshotProvider, ProductNotFound
from .service import ContextService
from .storage import ContextArchive
from .decision_contract import GenerationRecord, GenerationRequest, ManualValidationRequest
from .generation_service import GenerationService
from .generation_storage import GenerationArchive
from .llm_provider import DecisionModel, model_from_environment
from .gemini_contract import gemini_schema
from .output_harness import check_output, load_output_policy
from .product_identity import revalidate_stored_identity
from .prompts import PROMPT_VERSION, build_messages, strict_schema
from .database_schema import database_schema
from .material_service import ProductMaterialService
from .material_api import material_router
from .lifecycle import LifecycleArchive, lifecycle_router
from .mvp_data import mvp_router
from .domain_settings import DomainSettingsArchive, domain_router
from .content_lab import content_lab_router

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def create_app(data_dir: Path | None = None, policy_path: Path | None = None,
               db_path: Path | None = None, *, llm_model: DecisionModel | None = None,
               output_db_path: Path | None = None, output_policy_path: Path | None = None,
               material_service: ProductMaterialService | None = None) -> FastAPI:
    service = ContextService(
        FileSnapshotProvider(data_dir or Path(os.getenv("CMO_DATA_DIR", PROJECT_ROOT / "fixtures/demo"))),
        policy_path or Path(os.getenv("CMO_POLICY_FILE", PROJECT_ROOT / "config/domain.v1.json")),
        ContextArchive(db_path or Path(os.getenv("CMO_DB_PATH", PROJECT_ROOT / "var/contexts.sqlite3"))),
    )
    app = FastAPI(title="CMO Context API", version="0.1.0",
                  description="상품·주문·광고 원자료를 LLM 입력 직전의 컨텍스트로 변환. 기본 데이터: 합성 목 원자료.")
    app.state.service = service
    generations = GenerationService(
        llm_model or model_from_environment(),
        GenerationArchive(output_db_path or (db_path.with_name("generations.sqlite3") if db_path else
                                            Path(os.getenv("CMO_OUTPUT_DB_PATH", PROJECT_ROOT / "var/generations.sqlite3")))),
        output_policy_path or PROJECT_ROOT / "config/output.v1.json",
    )
    app.state.generations = generations
    feedback = LifecycleArchive(generations.archive, service.archive)
    app.state.feedback = feedback
    app.include_router(lifecycle_router(feedback))
    materials = material_service or ProductMaterialService(PROJECT_ROOT)
    app.state.materials = materials
    domain_settings = DomainSettingsArchive(service.archive.path, service.policy_path)
    service.policy_loader = domain_settings.load
    app.state.domain_settings = domain_settings
    app.include_router(domain_router(service,domain_settings,PROJECT_ROOT,materials))
    app.include_router(material_router(materials))
    app.include_router(mvp_router(PROJECT_ROOT, service, materials, feedback))
    web_dir = Path(__file__).parent / "web"
    app.include_router(content_lab_router(PROJECT_ROOT, web_dir, materials))
    app.mount("/workbench-assets", StaticFiles(directory=web_dir), name="workbench-assets")
    app.add_middleware(CORSMiddleware,
                       allow_origins=os.getenv("CMO_CORS_ORIGINS", "http://localhost:3011,http://localhost:3012").split(","),
                       allow_methods=["GET", "POST"], allow_headers=["Content-Type"])

    @app.exception_handler(DataError)
    async def data_error_handler(request: Request, exc: DataError):
        return JSONResponse(status_code=422, content={"error": {"code": "INVALID_SOURCE_DATA", "message": str(exc)}})

    @app.exception_handler(ProductNotFound)
    async def missing_handler(request: Request, exc: ProductNotFound):
        return JSONResponse(status_code=404, content={"error": {"code": "PRODUCT_NOT_FOUND", "message": "상품을 찾을 수 없음"}})

    @app.get("/health", tags=["status"])
    def health():
        data, policy, _ = service.load()
        return {"status": "ok", "source_mode": data.raw.manifest["source_mode"],
                "snapshot_id": data.raw.snapshot_id, "policy_version": policy.version,
                "llm_provider": generations.model.provider, "llm_model": generations.model.model}

    @app.get("/products", response_model=ProductList, tags=["input"])
    def products():
        return service.products()

    @app.get("/issues", response_model=Issues, tags=["input"])
    def issues(limit: int = Query(default=3, ge=1, le=100)):
        return service.issues(limit)

    @app.get("/products/{product_id}/context", response_model=Context, tags=["input"])
    def context(product_id: str, as_of: date | None = None, include_series: bool = False):
        return service.context(product_id, as_of, include_series=include_series)

    @app.post("/products/{product_id}/context", response_model=Context, tags=["input"])
    def context_with_answers(product_id: str, body: ContextRequest, as_of: date | None = None, include_series: bool = False):
        return service.context(product_id, as_of, body, include_series)

    @app.get('/products/{product_id}/decision-context', tags=['input'])
    def decision_context(product_id: str, as_of: date | None = None):
        return service.decision_context(product_id, as_of)

    @app.get('/input/decision-context-schema', tags=['input'])
    def decision_context_schema():
        from .decision_input import DecisionInput
        return DecisionInput.model_json_schema()

    @app.get("/contexts/{context_id}", response_model=Context, tags=["archive"])
    def archived_context(context_id: str):
        saved = service.archive.get(context_id)
        if saved is None:
            raise HTTPException(404, detail="저장된 컨텍스트 없음")
        return saved

    @app.get("/products/{product_id}/observations", response_model=Observations, tags=["input"])
    def observations(product_id: str, start: date = Query(alias="from"), end: date = Query(alias="to")):
        return service.observations(product_id, start, end)

    def resolve_context(body: GenerationRequest):
        context = body.context if body.context is not None else service.archive.get(body.context_id)
        if context is None:
            raise HTTPException(404, detail="Context를 먼저 생성하거나 context 본문을 전달하세요")
        existing = service.archive.get(context.context_id)
        if existing and existing.model_dump(exclude={"created_at"}) != context.model_dump(exclude={"created_at"}):
            raise HTTPException(409, detail="같은 Context ID에 서로 다른 자료가 전달됨")
        return context

    @app.get("/workbench", include_in_schema=False)
    def workbench(request: Request):
        headers = {"Cache-Control": "no-store"}
        if request.url.hostname in ("127.0.0.1", "localhost", "::1"):
            html = (web_dir / "index.html").read_text(encoding="utf-8")
            lab_link = '<a href="/content/lab" class="nav-mvp-link">홍보 지침 실험</a>'
            return HTMLResponse(html.replace("<!-- local-content-lab -->", lab_link), headers=headers)
        return FileResponse(web_dir / "index.html", headers=headers)

    @app.get('/mvp', include_in_schema=False)
    def mvp():
        return FileResponse(web_dir / 'mvp/index.html', headers={'Cache-Control':'no-store'})

    @app.post("/output/preview", tags=["output-debug"])
    def output_preview(body: GenerationRequest):
        context = resolve_context(body)
        policy, digest = load_output_policy(generations.policy_path)
        return {"context_id": context.context_id, "context": context.model_dump(mode="json"),
                "provider": generations.model.provider, "model": generations.model.model,
                "prompt_version": PROMPT_VERSION, "messages": build_messages(context, policy),
                "output_policy": policy.model_dump(mode="json"), "output_policy_digest": digest,
                "output_schema": gemini_schema() if generations.model.provider == "gemini" else strict_schema(),
                "validation_schema": strict_schema()}

    @app.get("/output/service-schema", tags=["output-debug"])
    def output_service_schema():
        """Versioned service design; does not create or modify SQL tables."""
        return json.loads((PROJECT_ROOT / "docs/service-erd.v1.json").read_text(encoding="utf-8"))

    @app.get("/output/database-schema", tags=["output-debug"])
    def output_database_schema():
        return database_schema(service.archive, generations.archive)

    @app.post("/output/validate", tags=["output-debug"])
    def manual_validation(body: ManualValidationRequest):
        context = resolve_context(body)
        policy, digest = load_output_policy(generations.policy_path)
        result, validation = check_output(body.raw_output, context, policy)
        return {"context_id": context.context_id, "output_policy_version": policy.version,
                "output_policy_digest": digest, "validation": validation.model_dump(mode="json"),
                "result": result.result.model_dump(mode="json") if validation.status == "passed" else None,
                "persisted": False}

    @app.post("/generations", response_model=GenerationRecord, tags=["output"])
    def generate(body: GenerationRequest):
        context = resolve_context(body)
        if body.context is not None:
            service.archive.save(context)
        try:
            return generations.generate(context)
        except ValueError:
            raise HTTPException(422, detail="출력 정책 또는 입력 자료 크기를 확인하세요")

    def identity_view(record):
        context = service.archive.get(record.context_id)
        return revalidate_stored_identity(record.model_dump(mode="json"), context.model_dump(mode="json") if context else {})

    @app.get("/generations", tags=["output"])
    def recent_generations(limit: int = Query(default=20, ge=1, le=100), offset: int = Query(default=0, ge=0)):
        records = generations.archive.recent(limit + 1, offset)
        return {"items": [identity_view(r) for r in records[:limit]],
                "next_offset": offset + limit if len(records) > limit else None}

    @app.get("/generations/{generation_id}", response_model=GenerationRecord, tags=["output"])
    def generation(generation_id: str):
        record = generations.archive.get(generation_id)
        if record is None:
            raise HTTPException(404, detail="생성 기록 없음")
        return identity_view(record)

    @app.get("/generations/{generation_id}/attempts", tags=["output-debug"])
    def generation_attempts(generation_id: str):
        if generations.archive.get(generation_id) is None:
            raise HTTPException(404, detail="생성 기록 없음")
        return {"generation_id": generation_id, "items": generations.archive.attempts(generation_id)}

    return app


app = create_app()
