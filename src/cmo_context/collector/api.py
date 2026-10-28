import hmac
from contextlib import asynccontextmanager
from datetime import date, datetime
from typing import Annotated
from fastapi import BackgroundTasks, Depends, FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict
from cmo_context.adapters import KST
from cmo_context.models import ContextRequest, Context, ProductList, Issues, Observations
from cmo_context.provider import DataError, ProductNotFound
from cmo_context.service import ContextService
from cmo_context.storage import ContextArchive
from .settings import Settings
from .state import CollectorState
from .clients import NaverClients, CollectorError
from .policy import PolicySource


class CollectionRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    start: date
    end: date


def create_app(settings=None, clients_factory=None):
    settings = settings or Settings.from_env()
    if len(settings.api_token.get_secret_value()) < 32:
        raise RuntimeError('CMO_API_TOKEN must have at least 32 characters; run collector CLI init-env')
    state = CollectorState(settings)
    factory = clients_factory or (lambda: NaverClients(settings))
    service = ContextService(state, settings.policy_path, ContextArchive(settings.data_dir / 'contexts.sqlite3'))
    service.policy_loader = PolicySource(settings)
    @asynccontextmanager
    async def lifespan(app):
        state.recover()
        yield
    app = FastAPI(title='CMO NAVER Collector', version='1.0.0', lifespan=lifespan,
                  description='고정 IPv4 VM에서 조회용 NAVER API를 수집하고 CMO Context를 제공합니다.',
                  docs_url='/docs', redoc_url=None)
    app.state.collector = state
    app.state.context_service = service
    bearer = HTTPBearer(auto_error=False)
    def authorized(credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]):
        if not credentials or credentials.scheme.lower() != 'bearer' or not hmac.compare_digest(
                credentials.credentials.encode(), settings.api_token.get_secret_value().encode()):
            raise HTTPException(401, '수집 서버 접속 토큰을 확인하세요.', headers={'WWW-Authenticate': 'Bearer'})
    protected = [Depends(authorized)]
    @app.exception_handler(CollectorError)
    async def collector_error(request, exc):
        return JSONResponse(status_code=409 if exc.code == 'COLLECTION_ALREADY_RUNNING' else 503, content={'detail': exc.public()})
    @app.exception_handler(DataError)
    async def data_error(request, exc):
        return JSONResponse(status_code=422, content={'detail': str(exc)})
    @app.exception_handler(ProductNotFound)
    async def not_found(request, exc):
        return JSONResponse(status_code=404, content={'detail': '상품을 찾을 수 없습니다.'})
    @app.get('/health')
    def health():
        return {'status': 'ok'}
    @app.get('/status', dependencies=protected)
    def status():
        return {'store_id': settings.store_id, 'sources': {name: {'configured': not settings.missing(name),
                'missing_variables': settings.missing(name)} for name in ('commerce', 'searchad')},
                'capture_ready': state.current() is not None, 'expected_ipv4': settings.expected_ipv4 or None,
                'policy_source': 'workbench' if settings.workbench_url else 'local', 'read_only': True}
    @app.post('/connections/check', dependencies=protected)
    def connections():
        clients, results = factory(), {}
        try:
            if settings.expected_ipv4:
                results['outbound_ipv4'] = clients.outbound_ipv4()
            for source in ('commerce', 'searchad'):
                if settings.missing(source):
                    results[source] = {'status': 'not_configured', 'missing_variables': settings.missing(source)}
                    continue
                try:
                    if source == 'commerce':
                        clients.commerce('POST', '/v1/products/search', json={'page': 1, 'size': 1})
                    else:
                        clients.searchad('/ncc/campaigns', {'recordSize': 1, 'selector': 'NEXT'})
                    results[source] = {'status': 'connected'}
                except CollectorError as exc:
                    results[source] = {'status': 'failed', **exc.public()}
            return results
        finally:
            clients.close()
    @app.post('/collections', status_code=202, dependencies=protected)
    def collections(body: CollectionRequest, background: BackgroundTasks):
        if settings.missing('commerce'):
            raise HTTPException(409, {'code': 'COMMERCE_CREDENTIALS_MISSING', 'variables': settings.missing('commerce')})
        if body.end >= datetime.now(KST).date() or body.start > body.end or (body.end - body.start).days + 1 > settings.max_days:
            raise HTTPException(422, f'어제까지의 완료된 날짜만 지정하세요. 최대 {settings.max_days}일입니다.')
        job = state.start(body.start, body.end)
        background.add_task(state.run, job['job_id'], factory())
        return job
    @app.get('/collections/{job_id}', dependencies=protected)
    def collection(job_id: str):
        row = state.get(job_id)
        if row is None:
            raise HTTPException(404, '수집 기록이 없습니다.')
        return row
    @app.get('/products', dependencies=protected)
    def products() -> ProductList:
        return service.products()
    @app.get('/issues', dependencies=protected)
    def issues(limit: int = Query(3, ge=1, le=100)) -> Issues:
        return service.issues(limit)
    @app.get('/products/{product_id}/context', dependencies=protected)
    def context(product_id: str, as_of: date | None = None, include_series: bool = False) -> Context:
        return service.context(product_id, as_of=as_of, include_series=include_series)
    @app.post('/products/{product_id}/context', dependencies=protected)
    def context_with_conditions(product_id: str, body: ContextRequest, as_of: date | None = None, include_series: bool = False) -> Context:
        return service.context(product_id, as_of=as_of, request=body, include_series=include_series)
    @app.get('/products/{product_id}/decision-context', dependencies=protected)
    def decision_context(product_id: str, as_of: date | None = None):
        return service.decision_context(product_id, as_of)
    @app.get('/input/decision-context-schema', dependencies=protected)
    def decision_context_schema():
        from cmo_context.decision_input import DecisionInput
        return DecisionInput.model_json_schema()
    @app.get('/products/{product_id}/observations', dependencies=protected)
    def observations(product_id: str, start: Annotated[date, Query(alias='from')], end: Annotated[date, Query(alias='to')]) -> Observations:
        if start > end or (end - start).days + 1 > settings.max_days:
            raise HTTPException(422, '관측 기간을 확인하세요.')
        return service.observations(product_id, start, end)
    @app.get('/contexts/{context_id}', dependencies=protected)
    def archived(context_id: str) -> Context:
        context = service.archive.get(context_id)
        if context is None:
            raise HTTPException(404, '입력 자료가 없습니다.')
        return context
    return app
