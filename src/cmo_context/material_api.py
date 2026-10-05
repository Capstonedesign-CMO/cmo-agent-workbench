from typing import Literal
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field
from .material_parser import parse_detail_html
from .material_contract import ProductFactsArtifact

class PrepareRequest(BaseModel):
    image_ids: list[str] | None = Field(default=None,max_length=100)
class ReviewRequest(BaseModel):
    field: str
    decision: Literal['confirm','exclude']
    candidate_ids: list[str] = Field(default_factory=list,max_length=100)
class HTMLRequest(BaseModel):
    html: str = Field(max_length=1_000_000)


def material_router(service):
    router=APIRouter(prefix='/materials',tags=['product-materials'])
    def call(fn,*args):
        try:return fn(*args)
        except KeyError:raise HTTPException(404,detail='상품·이미지·작업 기록을 찾을 수 없음')
        except ValueError as exc:raise HTTPException(422,detail=str(exc))
    @router.get('/schema')
    def schema():return ProductFactsArtifact.model_json_schema()
    @router.get('/products')
    def products():return call(service.listing)
    @router.get('/products/{ref}')
    def detail(ref:str):return call(service.detail,ref)
    @router.get('/products/{ref}/images/{image_id}',include_in_schema=False)
    def image(ref:str,image_id:str):
        blob,suffix=call(service.image_bytes,ref,image_id)
        mime={'.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.gif':'image/gif'}.get(suffix)
        if not mime:raise HTTPException(415,detail='지원하지 않는 이미지 형식')
        return Response(blob,media_type=mime,headers={'Cache-Control':'private, max-age=3600'})
    @router.post('/products/{ref}/prepare',status_code=202)
    def prepare(ref:str,body:PrepareRequest):return call(service.start,ref,body.image_ids)
    @router.get('/jobs/{job_id}')
    def job(job_id:str):return call(service.job,job_id)
    @router.get('/jobs/{job_id}/facts',response_model=ProductFactsArtifact)
    def facts(job_id:str):
        job=call(service.job,job_id)
        if job['canonical'] is None:raise HTTPException(409,detail='아직 상품 정보가 생성되지 않음')
        return job['canonical']
    @router.post('/jobs/{job_id}/review')
    def review(job_id:str,body:ReviewRequest):return call(service.review,job_id,body.field,body.decision,body.candidate_ids)
    @router.post('/parse-html')
    def parse(body:HTMLRequest):return call(parse_detail_html,body.html)
    return router
