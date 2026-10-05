"""Build only selected code/assets; raw ZIPs and local records are never published."""
import hashlib
import json
import os
import shutil
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
CLOUD = ROOT / 'deploy/cloudflare'


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')


def build():
    public = CLOUD / 'public'
    if public.exists(): shutil.rmtree(public)
    assets = public / 'workbench-assets'
    shutil.copytree(ROOT / 'src/cmo_context/web', assets)
    shutil.copy2(assets / 'index.html', public / 'index.html')
    (assets / 'index.html').unlink()
    generated=CLOUD/'generated';generated.mkdir(exist_ok=True)
    files = {str(p.relative_to(ROOT)): json.loads(p.read_text()) for directory in ['config','fixtures/demo']
             for p in (ROOT / directory).glob('*.json')}
    files['docs/service-erd.v1.json'] = json.loads((ROOT / 'docs/service-erd.v1.json').read_text())
    catalog = {'source_file':None, 'products':{}}
    source = os.getenv('CMO_PRODUCT_EXPORT')
    archive = Path(source) if source else next(ROOT.parent.glob('CMO_*.zip'), None)
    if archive:
        import sys
        sys.path.insert(0, str(ROOT / 'src'))
        from cmo_context.material_parser import clean_text, parse_detail_html
        from cmo_context.product_facts import digest
        with zipfile.ZipFile(archive) as z:
            names = [n for n in z.namelist() if n.endswith('/products.json') and '__MACOSX' not in n]
            if len(names) != 1: raise ValueError('products.json 하나가 필요합니다')
            prefix = str(PurePosixPath(names[0]).parent) + '/'
            if z.getinfo(names[0]).file_size > 15_000_000: raise ValueError('상품 JSON 크기 제한 초과')
            data = json.loads(z.read(names[0]));catalog['source_file'] = archive.name
            if data.get('schema') != 'cmo_product_export_v1': raise ValueError('상품 내보내기 규격 오류')
            for p in data['products']:
                ref=p['product_ref'];images=[];seen=set()
                for item in p.get('images',[]):
                    if item.get('role')!='detail' or item.get('source_url') in seen:continue
                    seen.add(item.get('source_url'));local=item.get('local_file')
                    if not local:continue
                    relative=PurePosixPath(local)
                    if relative.is_absolute() or '..' in relative.parts or relative.parts[0]!='images':raise ValueError('이미지 경로 오류')
                    entry=z.getinfo(prefix+str(relative))
                    if entry.file_size>25*1024*1024:raise ValueError('Cloudflare 이미지 크기 제한 초과')
                    blob=z.read(entry.filename);sha=hashlib.sha256(blob).hexdigest();suffix=relative.suffix.lower()
                    if suffix not in {'.jpg','.jpeg','.png','.gif','.webp'}:raise ValueError('지원하지 않는 이미지 형식')
                    target=public/'material-images'/f'{sha}{suffix}';target.parent.mkdir(parents=True,exist_ok=True)
                    if not target.exists():target.write_bytes(blob)
                    iid='img_'+digest([ref,item.get('source_url')])
                    images.append({'image_id':iid,'source_url':item.get('source_url'),'image_sha256':sha,
                        'preview_url':f'/material-images/{sha}{suffix}','role':'detail','availability':item.get('status')})
                detail=p.get('detail',{});raw=p.get('origin_product',{}).get('detailContent')
                parsed=parse_detail_html(raw) if raw is not None else {'input_mode':'parsed_export','text':clean_text(detail.get('text','')),
                    'blocks':[{**b,'text':clean_text(b.get('text',''))} if b.get('type')=='text' else b for b in detail.get('blocks',[])],
                    'html_character_count':detail.get('html_character_count'),'source_html_sha256':detail.get('source_html_sha256')}
                product={'name':p['name'],'binding':p['binding'],'origin_product':{'salePrice':p.get('origin_product',{}).get('salePrice')},'observed_at':p.get('observed_at')}
                catalog['products'][ref]={'product_ref':ref,'product_id':str(p['binding']['originProductNo']),'name':p['name'],
                    'observed_at':p.get('observed_at'),'parsed':parsed,'images':images,'source_product':product}
    import sys
    from datetime import date, timedelta
    sys.path.insert(0,str(ROOT/'src'))
    from cmo_context.service import ContextService
    from cmo_context.provider import FileSnapshotProvider
    from cmo_context.models import ContextRequest
    from cmo_context.decision_contract import DecisionLLMResult, GenerationRequest, ManualValidationRequest
    from cmo_context.material_api import PrepareRequest, ReviewRequest, HTMLRequest
    from cmo_context.cloud_contract import BrowserOCRImage
    from cmo_context.prompts import build_messages, strict_schema, PROMPT_VERSION
    from cmo_context.gemini_contract import gemini_schema, DEFAULT_GEMINI_MODEL
    from cmo_context.output_harness import load_output_policy
    from cmo_context.database_schema import TABLE_INFO
    class MemoryArchive:
        def __init__(self): self.items={}
        def get(self,key): return self.items.get(key)
        def save(self,context): self.items[context.context_id]=context
    svc=ContextService(FileSnapshotProvider(ROOT/'fixtures/demo'),ROOT/'config/domain.v1.json',MemoryArchive())
    normalized,domain,domain_digest=svc.load()
    output_policy,output_digest=load_output_policy(ROOT/'config/output.v1.json')
    contexts={p.product_id:svc.context(p.product_id,include_series=True).model_dump(mode='json') for p in svc.products().items}
    as_of=normalized.raw.manifest['as_of']
    observations={pid:svc.observations(pid,date.fromisoformat(as_of)-timedelta(days=365),date.fromisoformat(as_of)-timedelta(days=1)).model_dump(mode='json') for pid in contexts}
    messages=build_messages(svc.context(next(iter(contexts))),output_policy)
    write_json(CLOUD/'.cloud-data/analysis.json',{'contexts':contexts,'as_of':as_of,'domain':domain.model_dump(mode='json'),
        'output_policy':output_policy.model_dump(mode='json'),'output_digest':output_digest,'schema':strict_schema(),
        'gemini_schema':gemini_schema(),'gemini_default_model':DEFAULT_GEMINI_MODEL,
        'prompt_version':PROMPT_VERSION,'system_instructions':messages[0]['content'].split('\n적용 지침:')[0],
        'table_info':TABLE_INFO})
    for pid,observation in observations.items():write_json(CLOUD/f'.cloud-data/observations-{pid}.json',observation)
    write_json(CLOUD/'.cloud-data/service-erd.json',files['docs/service-erd.v1.json'])
    schemas={'decision':DecisionLLMResult.model_json_schema(),'generation':GenerationRequest.model_json_schema(),
        'validation':ManualValidationRequest.model_json_schema(),'contextRequest':ContextRequest.model_json_schema(),
        'prepare':PrepareRequest.model_json_schema(),'review':ReviewRequest.model_json_schema(),'html':HTMLRequest.model_json_schema(),
        'ocrImage':BrowserOCRImage.model_json_schema()}
    write_json(CLOUD/'.cloud-data/contracts.json',schemas)
    listing={'source_mode':'cloud_export','source_file':catalog['source_file'],'ocr_engine':'tesseract.js-7-kor-eng-browser-v1','ocr_execution':'browser',
        'items':[{k:p[k] for k in ['product_ref','product_id','name']}|{'detail_image_count':len(p['images'])} for p in catalog['products'].values()]}
    write_json(CLOUD/'.cloud-data/material-products.json',listing)
    for ref,item in catalog['products'].items():write_json(CLOUD/f'.cloud-data/product-{ref}.json',item)
    write_json(CLOUD/'.cloud-data/material-policy.json',files['config/product-facts.v1.json'])
    from cmo_context.material_contract import ProductFactsArtifact
    write_json(CLOUD/'.cloud-data/material-schema.json',ProductFactsArtifact.model_json_schema())
    from cmo_context.api import create_app
    from cmo_context.llm_provider import MockDecisionModel
    app = create_app(llm_model=MockDecisionModel())
    @app.post('/materials/jobs/{job_id}/images', tags=['materials'], status_code=200)
    def browser_image(job_id: str, body: BrowserOCRImage):
        """Cloud-only: submit one browser OCR result; response is the saved material job."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    spec = app.openapi()
    spec['info'].update(title='CMO Agent Workbench · Cloudflare',
        description='고정 목 분석 자료 · 목 응답 생성 · D1 저장 · 브라우저 OCR. 네이버 실시간 조회 및 외부 LLM 호출 없음.')
    for route in ['/products/{product_id}/context']:
        for op in spec['paths'][route].values():
            op['description'] = 'Python으로 미리 집계한 고정 자료에 판매자 조건을 반영. as_of는 현재 배포 스냅샷 날짜만 허용.'
    write_json(CLOUD/'.cloud-data/openapi.json', spec)
    for key in ['runtime.json']:
        path=CLOUD/'.cloud-data'/key
        if path.exists():path.unlink()

    npm=CLOUD/'node_modules';vendor=public/'ocr-assets';vendor.mkdir()
    shutil.copy2(npm/'tesseract.js/dist/tesseract.min.js',vendor/'tesseract.min.js')
    shutil.copy2(npm/'tesseract.js/dist/worker.min.js',vendor/'worker.min.js')
    core=vendor/'core';core.mkdir()
    for path in (npm/'tesseract.js-core').glob('tesseract-core*'):
        if path.suffix in {'.js','.wasm'}:shutil.copy2(path,core/path.name)
    lang=vendor/'lang';lang.mkdir()
    for language in ['kor','eng']:
        shutil.copy2(npm/f'@tesseract.js-data/{language}/4.0.0_best_int/{language}.traineddata.gz',lang/f'{language}.traineddata.gz')
    for dependency in ['tesseract.js','tesseract.js-core']:
        source_license=next(p for p in [npm/dependency/'LICENSE',npm/dependency/'LICENSE.md'] if p.exists())
        shutil.copy2(source_license, vendor/(dependency+'-LICENSE'))
    paths=list(public.rglob('*'));real=[p for p in paths if p.is_file()]
    if len(real)>20000 or any(p.stat().st_size>25*1024*1024 for p in real):raise ValueError('Cloudflare 무료 정적 파일 제한 초과')
    print(json.dumps({'assets':len(real),'bytes':sum(p.stat().st_size for p in real),'products':len(catalog['products'])}))


if __name__ == '__main__':build()
