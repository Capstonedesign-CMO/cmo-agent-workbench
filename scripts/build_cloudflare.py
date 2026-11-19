"""Build only selected code/assets; raw ZIPs and local records are never published."""
import hashlib
import json
import os
import shutil
import zipfile
from pathlib import Path, PurePosixPath
from build_workbench_assets import build_workbench_assets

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
    build_workbench_assets(public)
    generated=CLOUD/'generated';generated.mkdir(exist_ok=True)
    (CLOUD/'marketing-spec.mjs').write_text('export const SPEC = '+json.dumps(json.loads((ROOT/'config/marketing.v1.json').read_text()),ensure_ascii=False,separators=(',',':'))+';\n')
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
    from cmo_context.models import ContextRequest, Context, Observations
    from cmo_context.decision_contract import DecisionLLMResult, GenerationRequest, ManualValidationRequest
    from cmo_context.material_api import PrepareRequest, ReviewRequest, HTMLRequest
    from cmo_context.cloud_contract import BrowserOCRImage
    from cmo_context.prompts import build_messages, strict_schema, PROMPT_VERSION
    from cmo_context.marketing_knowledge import KNOWLEDGE
    from cmo_context.gemini_contract import gemini_schema, DEFAULT_GEMINI_MODEL
    from cmo_context.output_harness import load_output_policy
    from cmo_context.database_schema import TABLE_INFO
    TABLE_INFO={**TABLE_INFO,**{t['name']:{'label':t['label'],'purpose':t['purpose'],'write_when':t['note'],'write_mode':'Cloudflare D1 · 초기 서비스 ERD 별도 테이블','json_fields':[f['name'] for f in t['fields'] if f['name'].endswith('_json') or f['name']=='body'],'json_source':'docs/service-erd.v1.json'} for t in files['docs/service-erd.v1.json']['tables']},'runtime_links':{'label':'요청·입력·조건·생성 연결','purpose':'기존 원본 ID를 유지하면서 외래키로 흐름 연결','write_when':'Context·생성 저장 시','write_mode':'D1 트랜잭션','json_fields':[]},'decision_targets':{'label':'선택한 제안·문안','purpose':'전역 대응 ID 또는 콘텐츠 버전 중 하나를 선택과 연결','write_when':'판매자 선택·실제 게시 기록 시','write_mode':'D1 트랜잭션','json_fields':[]}}

    class MemoryArchive:
        def __init__(self): self.items={}
        def get(self,key): return self.items.get(key)
        def save(self,context): self.items[context.context_id]=context
    svc=ContextService(FileSnapshotProvider(ROOT/'fixtures/demo'),ROOT/'config/domain.v1.json',MemoryArchive())
    normalized,domain,domain_digest=svc.load()
    output_policy,output_digest=load_output_policy(ROOT/'config/output.v1.json')
    contexts={p.product_id:svc.context(p.product_id,include_series=True).model_dump(mode='json') for p in svc.products().items}
    from cmo_context.marketing_source import source_from_data
    from cmo_context.adapters import normalize
    complete_products=normalize(normalized.raw,50000).products
    marketing_sources={pid:source_from_data(normalized,pid,date.fromisoformat(normalized.raw.manifest['as_of']))|{'product_detail_text':complete_products[pid].detail_text} for pid in contexts}
    as_of=normalized.raw.manifest['as_of']
    write_json(CLOUD/'.cloud-data/marketing-sources.json',marketing_sources)
    observations={pid:svc.observations(pid,date.fromisoformat(as_of)-timedelta(days=365),date.fromisoformat(as_of)-timedelta(days=1)).model_dump(mode='json') for pid in contexts}
    messages=build_messages(svc.context(next(iter(contexts))),output_policy)
    write_json(CLOUD/'.cloud-data/analysis.json',{'contexts':contexts,'marketing_sources':marketing_sources,'as_of':as_of,'domain':domain.model_dump(mode='json'),
        'output_policy':output_policy.model_dump(mode='json'),'output_digest':output_digest,'schema':strict_schema(),
        'gemini_schema':gemini_schema(),'gemini_default_model':DEFAULT_GEMINI_MODEL,
        'prompt_version':PROMPT_VERSION,'system_instructions':messages[0]['content'].split('\n적용 지침:')[0],
        'marketing_knowledge':KNOWLEDGE,
        'table_info':TABLE_INFO})
    for pid,observation in observations.items():write_json(CLOUD/f'.cloud-data/observations-{pid}.json',observation)
    write_json(CLOUD/'.cloud-data/table-info.json',TABLE_INFO)
    write_json(CLOUD/'.cloud-data/service-erd.json',files['docs/service-erd.v1.json'])
    from cmo_context.decision_input import DecisionInput
    schemas={'decisionInput':DecisionInput.model_json_schema(),'collectorContext':Context.model_json_schema(),'collectorObservations':Observations.model_json_schema(),'decision':DecisionLLMResult.model_json_schema(),'generation':GenerationRequest.model_json_schema(),
        'validation':ManualValidationRequest.model_json_schema(),'contextRequest':ContextRequest.model_json_schema(),
        'prepare':PrepareRequest.model_json_schema(),'review':ReviewRequest.model_json_schema(),'html':HTMLRequest.model_json_schema(),
        'ocrImage':BrowserOCRImage.model_json_schema()}
    from cmo_context.lifecycle_contract import DecisionCreate, ExecutionCreate, ExecutionUpdate, VerificationCreate, PerformanceCreate, CaseReview
    schemas.update({name:typ.model_json_schema() for name,typ in [('decisionCreate',DecisionCreate),('executionCreate',ExecutionCreate),('executionUpdate',ExecutionUpdate),('verificationCreate',VerificationCreate),('performanceCreate',PerformanceCreate),('caseReview',CaseReview)]})
    from cmo_context.content_contract import ContentCreate, ContentOutput, ContentVersionCreate, ContentPublication
    schemas.update({name:typ.model_json_schema() for name,typ in [('contentCreate',ContentCreate),('contentOutput',ContentOutput),('contentVersion',ContentVersionCreate),('contentPublication',ContentPublication)]})
    write_json(CLOUD/'.cloud-data/contracts.json',schemas)
    write_json(CLOUD/'.cloud-data/content-schema.json', ContentOutput.model_json_schema())
    content_policy = json.loads((ROOT/'config/content.v1.json').read_text())
    content_policy['style_playbook'] = json.loads((ROOT/'config/content-style.v1.json').read_text())
    write_json(CLOUD/'.cloud-data/content-policy.json', content_policy)
    listing={'source_mode':'cloud_export','source_file':catalog['source_file'],'ocr_engine':'tesseract.js-7-kor-eng-browser-v1','ocr_execution':'browser',
        'items':[{k:p[k] for k in ['product_ref','product_id','name']}|{'detail_image_count':len(p['images'])} for p in catalog['products'].values()]}
    write_json(CLOUD/'.cloud-data/material-products.json',listing)
    for ref,item in catalog['products'].items():write_json(CLOUD/f'.cloud-data/product-{ref}.json',item)
    write_json(CLOUD/'.cloud-data/material-policy.json',files['config/product-facts.v1.json'])
    from cmo_context.material_contract import ProductFactsArtifact
    write_json(CLOUD/'.cloud-data/material-schema.json',ProductFactsArtifact.model_json_schema())
    from cmo_context.mvp_data import mvp_data
    from cmo_context.material_service import ProductMaterialService
    try: bridge=mvp_data(ROOT,svc,ProductMaterialService(ROOT))
    except FileNotFoundError: bridge={"contexts":{},"catalog":{"store_id":"imwood","items":[],"unavailable_reason":"상품 내보내기 ZIP·판매분석 파일 설정 필요"}}
    write_json(CLOUD/'.cloud-data/mvp-catalog.json',bridge['catalog'])
    write_json(CLOUD/'.cloud-data/mvp-contexts.json',bridge['contexts'])
    from cmo_context.api import create_app
    from cmo_context.llm_provider import MockDecisionModel
    app = create_app(llm_model=MockDecisionModel())
    @app.post('/materials/jobs/{job_id}/images', tags=['materials'], status_code=200)
    def browser_image(job_id: str, body: BrowserOCRImage):
        """Cloud-only: submit one browser OCR result; response is the saved material job."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.get('/store/planning', tags=['store planning'])
    def cloud_store_planning():
        """가게 목표·상품 선정·광고 매핑의 현재 버전과 실제 수집 목록."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.post('/store/planning', tags=['store planning'])
    def cloud_store_planning_save(body: dict):
        """settings, expected_revision, author, change_note로 저장. 버전 충돌은 409."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.get('/store/mappings', tags=['store planning'])
    def cloud_store_mappings():
        """수집 서버가 현재 revision과 ad_product_links를 읽는 인증 필요 경로."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.get('/store/product-patterns', tags=['product patterns'])
    def cloud_product_patterns():
        """전체 상품 목록·배치 진행 상태와 비교용 세 상품의 사전 분석."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.get('/store/product-patterns/batch', tags=['product patterns'])
    def cloud_product_batch():
        """현재 수집본의 전체 상품 대기·분석·완료·실패 수. 새벽 수집 후 자동 등록."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.post('/store/product-patterns/batch', tags=['product patterns'])
    def cloud_product_batch_enqueue(body: dict):
        """빈 객체로 현재 전체 상품을 멱등 등록. 이후 분당 한 상품씩 처리."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.get('/store/product-patterns/{product_id}', tags=['product patterns'])
    def cloud_product_pattern(product_id: str):
        """현재 상품의 코드 관측·미확인 이유 후보·분석 상태."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.post('/store/product-patterns/{product_id}/analyze', tags=['product patterns'])
    def cloud_product_analyze(product_id: str, body: dict):
        """개별 분석. retry=true로 실패 재시도. 완료 결과는 동일 버전·입력에서 재사용."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.get('/mvp/products/{product_id}/brief', tags=['product calendar'])
    def cloud_product_brief(product_id: str):
        """사전 분석 기반 선택 질문·판매자 답변·관측/확인 일정/준비일/실행 캘린더."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.post('/mvp/products/{product_id}/brief', tags=['product calendar'])
    def cloud_product_brief_save(product_id: str, body: dict):
        """revision 필수. seller_conditions, pattern_answers [{run_id,hypothesis_index,value:yes/no/unknown}], event {id,date,title,lead_days}, cancel_event_id 선택. 동시 변경은 409. 상세 규격 docs/product-patterns.md."""
        raise NotImplementedError('Schema export only; deployed route is api.mjs')
    @app.get('/mvp/lab', tags=['seller experiments'])
    def cloud_lab(days: int = 7):
        """크모 실험실. 7·14·28일씩 실제 실행 전후 API 관측 비교. 적용 당일 제외. GET은 DB를 변경하지 않음."""
        raise NotImplementedError('Cloudflare only')
    @app.post('/mvp/lab/{execution_id}/review', tags=['seller experiments'])
    def cloud_lab_review(execution_id: str, body: dict):
        """days, snapshot_id, execution_revision, confirmed=true, concurrent_changes, note, idempotency_key. 서버가 지표를 재계산해 반영 확인·관측·사례 저장. 클라이언트 수치 입력은 받지 않음."""
        raise NotImplementedError('Cloudflare only')
    @app.get('/store/customers', tags=['customer purchases'])
    def cloud_customers(product_id: str | None = None):
        """활성 API 수집본의 가명 고객별 구매 이력. 상품 선택 시 해당 상품 기준. 같은 결제 주문은 한 건; 반복 구매는 수집 기간 안의 2회 이상. profiles 최대 100명, 요약은 전체 연결 주문 기준. 이름·원본 고객 번호·연락처 없음."""
        raise NotImplementedError('Cloudflare only')
    @app.post('/collector/snapshots/{snapshot_id}/customers/{batch_index}', tags=['customer purchases'])
    def cloud_customer_upload(snapshot_id: str, batch_index: int, body: dict):
        """수집 서버 전용. 가명 상품주문·주문·고객 연결값과 상품·결제일·최초/잔여 수량·금액. 원본 고객 필드 거부. 전체 상품과 고객 묶음을 수신한 뒤 commit. 상세 규격 docs/customer-purchases.md."""
        raise NotImplementedError('Cloudflare only')
    @app.get('/harness/settings', tags=['harness'])
    def cloud_harness_settings(): raise NotImplementedError('Cloudflare only')
    @app.post('/harness/settings', tags=['harness'])
    def cloud_harness_settings_save(body: dict):
        """settings, expected_revision, author, change_note. 저장 후 새 요청에 적용. 현재 화면의 설정 규격 참조."""
        raise NotImplementedError('Cloudflare only')
    @app.post('/harness/preview', tags=['harness'])
    def cloud_harness_preview(body: dict): raise NotImplementedError('Cloudflare only')
    @app.get('/harness/history', tags=['harness'])
    def cloud_harness_history(): raise NotImplementedError('Cloudflare only')
    @app.post('/harness/test', tags=['harness'])
    def cloud_harness_test(body: dict):
        """Context 또는 context_id, raw_output, 편집 중 settings·expected_revision(선택), run_quality_review. 판매자 실행 기록 없이 검사 이력 저장."""
        raise NotImplementedError('Cloudflare only')
    @app.get('/harness/tests', tags=['harness'])
    def cloud_harness_tests(): raise NotImplementedError('Cloudflare only')
    @app.get('/content/settings', tags=['channel content'])
    def cloud_content_settings(): raise NotImplementedError('Cloudflare only')
    @app.post('/content/settings', tags=['channel content'])
    def cloud_content_settings_save(body: dict):
        """settings, expected_revision, author, change_note. 변경 이후 새 생성에 적용. 기본 수치·링크·근거 검사와 독립 검토 유지."""
        raise NotImplementedError('Cloudflare only')
    @app.get('/content/history', tags=['channel content'])
    def cloud_content_history(): raise NotImplementedError('Cloudflare only')
    @app.post('/content/preview', tags=['channel content'])
    def cloud_content_preview(body: ContentCreate):
        """모델 호출 없이 실제 사실 자료·프롬프트·입력 크기 확인."""
        raise NotImplementedError('Cloudflare only')
    @app.get('/content/generations', tags=['channel content'])
    def cloud_content_list(): raise NotImplementedError('Cloudflare only')
    @app.post('/content/generations', tags=['channel content'])
    def cloud_content_create(body: ContentCreate):
        """상품/가게 홍보. 코드 검사 → 독립 모델 검토 → 제한 재작성. 동일 요청 키 중복 호출 방지. 실패도 저장."""
        raise NotImplementedError('Cloudflare only')
    @app.get('/content/generations/{generation_id}', tags=['channel content'])
    def cloud_content_record(generation_id: str): raise NotImplementedError('Cloudflare only')
    @app.post('/content/generations/{generation_id}/versions', tags=['channel content'])
    def cloud_content_version(generation_id: str, body: ContentVersionCreate):
        """판매자 수정본 재검증. expected_revision으로 동시 수정 방지. 통과한 최신 버전만 게시 기록 가능."""
        raise NotImplementedError('Cloudflare only')
    @app.post('/content/generations/{generation_id}/publications', tags=['channel content'])
    def cloud_content_publication(generation_id: str, body: ContentPublication):
        """실제 게시 URL·시각·검증된 문안 버전 연결. 판매자 확인 기록. 추적 링크가 있는 초안은 게시 기록부터 클릭을 자동 연결하며 자동 게시하지 않음."""
        raise NotImplementedError('Cloudflare only')
    spec = app.openapi()
    spec['info'].update(title='CMO Agent Workbench · Cloudflare',
        description='분석 Context · 모델 호출·출력 검증 · D1 선택·실행·관측 결과·사례 저장 · 상품 전처리. 네이버 API 자료는 고정 IP 수집 서버가 매일 갱신. 가게 목표·상품 선정·광고 연결 기준은 워크벤치에서 버전 관리.')
    for route in ['/products/{product_id}/context']:
        for op in spec['paths'][route].values():
            op['description'] = 'Python으로 미리 집계한 고정 자료에 판매자 조건을 반영. as_of는 현재 배포 스냅샷 날짜만 허용.'
    # Cloud-only service routes; local Python API remains a separate dev store.
    def service_op(method, path, summary, properties=None, required=None, description=''):
        op={'tags':['service data'],'summary':summary,'description':description or 'Cloudflare D1 서비스 ERD 연결 기능. 접속 세션 인증 필요.',
            'x-cloud-only':True,'responses':{'200':{'description':'저장 또는 조회 결과'},'401':{'description':'세션 인증 필요'},'409':{'description':'버전·상태 충돌'},'422':{'description':'요청 또는 근거 불일치'}}}
        parameters=[{'name':part[1:-1],'in':'path','required':True,'schema':{'type':'string'}} for part in path.split('/') if part.startswith('{')]
        if parameters:op['parameters']=parameters
        if properties is not None:op['requestBody']={'required':True,'content':{'application/json':{'schema':{'type':'object','additionalProperties':False,'properties':properties,'required':required or list(properties)}}}}
        spec['paths'].setdefault(path,{})[method]=op
    string={'type':'string'}
    service_op('get','/mvp/weekly-tasks','전체 상품 비교 · 이번 주 작업 최대 세 개',description='활성 API 수집본과 기존 선택·실행·관측 기록을 비교. 같은 유형과 상품을 중복 선정하지 않으며, 실행 전 후보와 다음 확인 지표를 반환. 모델 호출 없음.')
    service_op('post','/mvp/weekly-tasks/{task_id}/context','선택 작업을 고정 Context에 연결',{'seller_conditions':{'type':'object'},'include_past_cases':{'type':'boolean'}},['seller_conditions'],description='최신 수집본과 선택 기록으로 후보를 재검증. 기존 판매자 답변·검토한 실행 사례를 포함하고 analysis.store_planning.weekly_task_request에 선정 이유와 지표를 저장. 이후 /generations 사용.')
    service_op('get','/tracking','등록 게시물별 추적 링크 클릭·일별 집계·다음 확인 날짜',description='알려진 봇·게시 전·30분 구간 반복 제외. 실제 방문자 수·구매 기여도와 구분. 로그인 필요.')
    service_op('post','/tracking/publications/{id}/review','두 기간 클릭 비교→검토 사례→다음 제안 연결',{'note':string,'idempotency_key':string},description='첫 7일·다음 7일이 끝난 게시물만 저장. source=tracking_link로 수동 통계와 분리. 구매 기여도와 인과 효과를 뜻하지 않음.')
    service_op('get','/r/{link_id}','등록된 스마트스토어 링크로 이동',description='이 경로만 공개. 등록된 불투명 링크 ID만 허용하며 URL 입력 리다이렉트 없음. HEAD·봇·게시 전 제외. 원본 IP·UA 미저장. 비밀키 없이도 이동되지만 측정은 보류.')
    service_op('get','/service/profile','가게 공통 소개 조회')
    service_op('post','/service/profile','가게 소개·말투 수정',{'name':string,'store_url':{'type':['string','null']},'brand_profile':{'type':'object','additionalProperties':False,'properties':{k:string for k in ['description','tone','avoid_expressions']}},'expected_updated_at':{'type':['string','null']}})
    service_op('get','/service/connections','수집 연결 상태 조회 · 비밀키 제외')
    service_op('get','/service/records/{table}','서비스 테이블 기록 최대 30건 조회')
    service_op('get','/service/trace/{kind}/{id}','context / generation / content 입력부터 성과까지 조회')
    service_op('post','/service/executions/{id}/verify-api','실행 이후 수집본의 가격·문구 대조',{'snapshot_id':string,'revision':{'type':'integer','minimum':1},'field':{'enum':['price','detail_text']},'idempotency_key':string})
    service_op('get','/service/publications','실제 게시 기록 조회')
    service_op('get','/service/publications/{id}/observations','게시 반응 기록 조회')
    service_op('post','/service/publications/{id}/observations','판매자가 확보한 기간별 채널 반응 등록',{'metric_code':{'enum':['views','clicks','reactions']},'value':{'type':'string','pattern':'^[0-9]{1,18}$'},'start':{'type':'string','format':'date'},'end':{'type':'string','format':'date'},'basis':{'enum':['period','cumulative']},'evidence':string,'idempotency_key':string})
    service_op('post','/service/publications/{id}/compare','동일 게시물의 동일 길이 기간별 반응 비교',{'baseline_id':string,'followup_id':string,'note':string,'idempotency_key':string},description='중복 없는 동일 길이 기간별 관측만 비교. 누적 수치·게시 이전 기간은 허용하지 않으며 매출 기여도나 인과 효과를 뜻하지 않음.')
    service_op('post','/service/eval-cases','팀이 검수한 평가 사례 저장',{'eval_case_id':string,'context_id':string,'dataset_version':string,'split':{'enum':['train','validation','test']},'expected_checks':{'type':'object','additionalProperties':False,'required':['annotation_status','numeric_truth','required_conditions','required_questions','acceptable_actions','forbidden_actions'],'properties':{'annotation_status':{'const':'human_reviewed'},'numeric_truth':{'type':'object','additionalProperties':string},**{k:{'type':'array','items':string} for k in ['required_conditions','required_questions','acceptable_actions','forbidden_actions']}}}},description='고정 Context의 숫자와 대조. 같은 사례 ID의 Context·데이터셋·학습/평가 분할은 변경 불가. 코드 계산 자체의 정답은 팀에서 별도 검수해야 함.')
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
