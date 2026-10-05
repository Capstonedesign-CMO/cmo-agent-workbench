"""Local export → OCR → candidate reconciliation → reviewed product-facts artifact."""
import hashlib
import json
import os
import subprocess
import threading
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

from .material_parser import clean_text, parse_detail_html
from .product_facts import extract_candidates, build_facts, digest
from .material_contract import ProductFactsArtifact


def now(): return datetime.now(timezone.utc).isoformat()


def write_json(path, value):
    path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    temp.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')
    os.replace(temp,path)


class NativeVisionOCR:
    engine='apple-vision-accurate-ko-en-tiled-v1'
    def __init__(self, root): self.root=root
    def recognize(self, path):
        binary=self.root/'var/native/vision-ocr'
        if not binary.exists():
            binary.parent.mkdir(parents=True,exist_ok=True)
            cache=self.root/'var/swift-cache';cache.mkdir(parents=True,exist_ok=True)
            subprocess.run(['swiftc','-module-cache-path',str(cache),str(self.root/'scripts/native/vision_ocr.swift'),'-o',str(binary)],
                           capture_output=True,check=True,timeout=120)
        result=subprocess.run([str(binary)],input=json.dumps([str(path)]),text=True,capture_output=True,check=True,timeout=120)
        return json.loads(result.stdout)[0]


class ProductMaterialService:
    def __init__(self, root, export_path=None, storage_dir=None, ocr=None):
        self.root=Path(root)
        if export_path is None:
            configured=os.getenv('CMO_PRODUCT_EXPORT')
            export_path=Path(configured) if configured else next(self.root.parent.glob('CMO_*.zip'),None)
        self.export_path=Path(export_path) if export_path else None
        self.storage=Path(storage_dir) if storage_dir else self.root/'var/materials'
        self.policy_path=self.root/'config/product-facts.v1.json'
        self.ocr=ocr or NativeVisionOCR(self.root)
        self.pool=ThreadPoolExecutor(max_workers=1,thread_name_prefix='cmo-ocr')
        self.lock=threading.RLock();self.active={};self._catalog=None

    def catalog(self):
        if self._catalog is not None:return self._catalog
        if not self.export_path or not self.export_path.is_file():raise ValueError('아임우드 상품 ZIP이 없습니다. CMO_PRODUCT_EXPORT를 설정하세요.')
        with zipfile.ZipFile(self.export_path) as z:
            names=[n for n in z.namelist() if n.endswith('/products.json') and '__MACOSX' not in n]
            if len(names)!=1:raise ValueError('products.json을 하나만 포함한 상품 ZIP이 필요합니다')
            if z.getinfo(names[0]).file_size>15_000_000:raise ValueError('상품 JSON 크기 제한 초과')
            body=json.loads(z.read(names[0]))
            if body.get('schema')!='cmo_product_export_v1':raise ValueError('지원하지 않는 상품 내보내기 규격')
            self.prefix=str(PurePosixPath(names[0]).parent)+'/'
            self._catalog={p['product_ref']:p for p in body['products']}
        return self._catalog

    def product(self,ref):
        p=self.catalog().get(ref)
        if not p:raise KeyError(ref)
        return p

    def listing(self):
        catalog=self.catalog()
        return {'source_mode':'local_export','source_file':self.export_path.name,'ocr_engine':self.ocr.engine,
                'items':[{'product_ref':ref,'product_id':str(p['binding']['originProductNo']),'name':p['name'],
                          'detail_image_count':len(self.image_records(p))} for ref,p in catalog.items()]}

    def image_records(self,p):
        images=[];seen=set()
        for i,image in enumerate(p.get('images',[])):
            if image.get('role')!='detail' or image.get('source_url') in seen:continue
            seen.add(image.get('source_url'));local=image.get('local_file')
            image_id='img_'+digest([p['product_ref'],image.get('source_url')])
            images.append({'image_id':image_id,'source_url':image.get('source_url'),'local_file':local,
                           'availability':image.get('status'),'role':'detail','index':i})
        return images

    def image_bytes(self,ref,image_id):
        image=next((i for i in self.image_records(self.product(ref)) if i['image_id']==image_id),None)
        if not image or not image['local_file']:raise KeyError(image_id)
        relative=PurePosixPath(image['local_file'])
        if relative.is_absolute() or '..' in relative.parts or relative.parts[0]!='images':raise ValueError('이미지 경로 오류')
        with zipfile.ZipFile(self.export_path) as z:
            name=self.prefix+str(relative);info=z.getinfo(name)
            if info.file_size>32_000_000:raise ValueError('이미지 파일 크기 제한 초과')
            return z.read(name),relative.suffix.lower()

    def detail(self,ref):
        p=self.product(ref);detail=p.get('detail',{})
        # Raw API captures and the team's already-parsed export share the same block projection.
        raw=p.get('origin_product',{}).get('detailContent')
        parsed=parse_detail_html(raw) if raw is not None else {
            'input_mode':'parsed_export','text':clean_text(detail.get('text','')),
            'blocks':[{**b,'text':clean_text(b.get('text',''))} if b.get('type')=='text' else b for b in detail.get('blocks',[])],
            'html_character_count':detail.get('html_character_count'),'source_html_sha256':detail.get('source_html_sha256')}
        return {'product_ref':ref,'product_id':str(p['binding']['originProductNo']),'name':p['name'],
                'observed_at':p.get('observed_at'),'parsed':parsed,
                'images':[{k:v for k,v in i.items() if k!='local_file'}|{'preview_url':f"/materials/products/{ref}/images/{i['image_id']}"} for i in self.image_records(p)],
                'policy':json.loads(self.policy_path.read_text()),'latest_job':self.latest_job(ref)}

    def latest_job(self,ref):
        paths=sorted((self.storage/'jobs').glob('mat_*.json'),key=lambda p:p.stat().st_mtime,reverse=True)
        for path in paths:
            job=json.loads(path.read_text())
            if job['product_ref']==ref:return job['job_id']
        return None

    def job_path(self,jid):
        if not jid.startswith('mat_') or len(jid)!=36 or not all(c in '0123456789abcdef' for c in jid[4:]):raise KeyError(jid)
        return self.storage/'jobs'/f'{jid}.json'

    def job(self,jid):
        path=self.job_path(jid)
        if not path.exists():raise KeyError(jid)
        return json.loads(path.read_text())

    def start(self,ref,image_ids=None):
        self.product(ref)
        detail=self.detail(ref);available={i['image_id'] for i in detail['images']}
        ids=sorted(available) if image_ids is None else list(dict.fromkeys(image_ids))
        if not set(ids)<=available:raise ValueError('해당 상품에 없는 이미지 ID')
        if not ids:raise ValueError('OCR할 상세 이미지를 선택하세요')
        with self.lock:
            current=self.active.get(ref)
            if current:return self.job(current)
            jid='mat_'+uuid.uuid4().hex
            job={'schema_version':'material-job-0.1.0','job_id':jid,'product_ref':ref,'product_id':detail['product_id'],
                 'product_name':detail['name'],'created_at':now(),'updated_at':now(),'status':'queued',
                 'progress':{'total':len(ids),'done':0,'current_image_id':None},'policy':detail['policy'],
                 'parsed':detail['parsed'],'images':[],'sources':[],'fields':[],'reviews':{},'review_events':[],
                 'canonical':None,'error':None,'ocr_engine':self.ocr.engine,
                 'source_product':{'name':self.product(ref).get('name'),'binding':self.product(ref)['binding'],
                                   'origin_product':{'salePrice':self.product(ref).get('origin_product',{}).get('salePrice')},
                                   'observed_at':self.product(ref).get('observed_at')},
                 'coverage':{'selected_image_ids':ids,'total_detail_images':len(available)}}
            write_json(self.job_path(jid),job);self.active[ref]=jid
            self.pool.submit(self.run,jid,ids)
            return job

    def run(self,jid,ids):
        job=self.job(jid);ref=job['product_ref'];catalog={i['image_id']:i for i in self.detail(ref)['images']}
        try:
            job['status']='running'
            for image_id in ids:
                job['progress']['current_image_id']=image_id;job['updated_at']=now();write_json(self.job_path(jid),job)
                item={**catalog[image_id],'lines':[],'status':'failed','cached':False}
                try:
                    blob,suffix=self.image_bytes(ref,image_id);sha=hashlib.sha256(blob).hexdigest()
                    cache=self.storage/'ocr'/f'{sha}_{digest(self.ocr.engine)}.json'
                    if cache.exists():result=json.loads(cache.read_text());item['cached']=True
                    else:
                        image_path=self.storage/'images'/f'{sha}{suffix}';image_path.parent.mkdir(parents=True,exist_ok=True);image_path.write_bytes(blob)
                        result=self.ocr.recognize(image_path)
                        result={k:v for k,v in result.items() if k!='path'}
                        if result['status']=='completed':write_json(cache,result)
                    item.update(result,image_sha256=sha)
                    item['lines']=[{**line,'text':clean_text(line['text'])} for line in item['lines'] if clean_text(line['text'])]
                except Exception as exc:item['error']=type(exc).__name__+': '+str(exc)[:300]
                job['images'].append(item);job['progress']['done']+=1;write_json(self.job_path(jid),job)
            sources,candidates=extract_candidates(job['parsed']['blocks'],job['images'],job['policy'])
            fields,canonical=build_facts(job['source_product'],sources,candidates,job['policy'])
            canonical=self.finalize_artifact(job,canonical)
            status='completed' if all(i['status']=='completed' for i in job['images']) else 'partial' if any(i['status']=='completed' for i in job['images']) else 'failed'
            job.update(sources=sources,fields=fields,canonical=canonical,status=status,updated_at=now())
            if status=='failed':job['error']='상세 이미지 OCR이 모두 실패했습니다. 이미지별 오류를 확인하고 다시 실행하세요.'
            job['progress']['current_image_id']=None
            write_json(self.storage/'artifacts'/f"{canonical['artifact_id']}.json",canonical)
        except Exception as exc:job.update(status='failed',error=type(exc).__name__+': '+str(exc)[:300],updated_at=now())
        finally:
            write_json(self.job_path(jid),job)
            with self.lock:self.active.pop(ref,None)

    def review(self,jid,field,decision,candidate_ids):
        with self.lock:
            job=self.job(jid)
            if job['status'] not in ['completed','partial']:raise ValueError('OCR와 대조가 완료된 뒤 확인하세요')
            row=next((f for f in job['fields'] if f['key']==field),None)
            if not row:raise ValueError('등록되지 않은 상품 정보 항목')
            valid={c['candidate_id'] for c in row['candidates']}
            if decision not in ['confirm','exclude']:raise ValueError('확인 또는 제외를 선택하세요')
            if not set(candidate_ids)<=valid or (decision=='confirm' and not candidate_ids):raise ValueError('확인할 추출 후보를 선택하세요')
            event={'field':field,'decision':decision,'candidate_ids':candidate_ids,'reviewed_at':now(),'review_source':'workbench_manual'}
            job['reviews'][field]=event;job['review_events'].append(event)
            candidates=[c for f in job['fields'] for c in f['candidates']]
            job['fields'],job['canonical']=build_facts(job.get('source_product') or self.product(job['product_ref']),job['sources'],candidates,job['policy'],job['reviews'])
            job['canonical']=self.finalize_artifact(job,job['canonical'])
            job['updated_at']=now()
            write_json(self.job_path(jid),job)
            write_json(self.storage/'artifacts'/f"{job['canonical']['artifact_id']}.json",job['canonical'])
            return job

    def finalize_artifact(self,job,canonical):
        image_lookup={i['image_id']:i for i in job['images']}
        for evidence in canonical['evidence'].values():
            if evidence.get('kind')=='image_ocr' and evidence.get('image_id') in image_lookup:
                image=image_lookup[evidence['image_id']]
                evidence.update(image_url=image.get('source_url'),image_sha256=image.get('image_sha256'),ocr_engine=job['ocr_engine'])
        canonical['source_snapshot_id']='material_source_'+digest([job.get('source_product'),job['parsed'],[(i['image_id'],i.get('image_sha256')) for i in job['images']]])
        canonical['coverage']={**job.get('coverage',{}),'ocr_completed':sum(i['status']=='completed' for i in job['images']),
                               'ocr_failed':sum(i['status']!='completed' for i in job['images']),
                               'ocr_engine':job['ocr_engine'],'comparison_rule':'exact_normalized_values; never proves factual correctness'}
        canonical['artifact_id']='facts_'+digest({k:v for k,v in canonical.items() if k!='artifact_id'})
        return ProductFactsArtifact.model_validate(canonical).model_dump(mode='json')
