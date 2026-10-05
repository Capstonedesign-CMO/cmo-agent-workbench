"""Evidence-linked, conservative fact candidates. OCR agreement is not a human confirmation."""
import hashlib
import json
import re
from decimal import Decimal
from .material_parser import clean_text


def digest(value):
    return hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True).encode()).hexdigest()[:20]


def norm(text):
    return re.sub(r'\s+', '', clean_text(text)).lower()


def length_mm(value, unit):
    amount = Decimal(value) * {'mm':Decimal(1),'cm':Decimal(10),'m':Decimal(1000)}[unit.lower()]
    text = format(amount, 'f')
    return text.rstrip('0').rstrip('.') if '.' in text else text


def extract_candidates(blocks, ocr_images, policy):
    sources=[]
    for i,b in enumerate(blocks):
        if b.get('type')=='text' and clean_text(b.get('text','')):
            for j,line in enumerate(clean_text(b['text']).splitlines()):
                sources.append({'source_id':f'html:{i}:{j}','kind':'html_text','text':line,'block_index':i,'confidence':None})
    for image in ocr_images:
        for j,line in enumerate(image.get('lines',[])):
            sources.append({'source_id':f"ocr:{image['image_id']}:{j}",'kind':'image_ocr','text':clean_text(line['text']),
                            'image_id':image['image_id'],'confidence':line['confidence'],'box':line.get('box')})
    candidates=[]
    def add(field,value,normalized,src):
        if not str(value).strip():return
        candidates.append({'candidate_id':'cand_'+digest([field,normalized,src['source_id']]),'field':field,
                           'value':value,'normalized':normalized,'evidence_ref':src['source_id'],
                           'source_kind':src['kind'],'confidence':src['confidence']})
    for src in sources:
        text=src['text']
        for f in policy['fields']:
            key=f['key'];kind=f['kind']
            if kind=='keywords':
                for word in f['keywords']:
                    if word in text:add(key,word,f.get('aliases',{}).get(word,word),src)
            elif kind=='dimensions':
                for m in re.finditer(r'(가로|세로|높이|폭|두께|지름|직경|깊이)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(mm|cm|m)(?![A-Za-z])',text,re.I):
                    axis={'폭':'가로','직경':'지름'}.get(m[1],m[1]);add(key,m[0],f'{axis}:{length_mm(m[2],m[3])}mm',src)
                for m in re.finditer(r'(\d+(?:\.\d+)?)\s*(mm|cm)?\s*[xX×*]\s*(\d+(?:\.\d+)?)\s*(?:[xX×*]\s*(\d+(?:\.\d+)?)\s*)?(mm|cm)(?![A-Za-z])',text):
                    unit=m[5];a=length_mm(m[1],m[2] or unit);b=length_mm(m[3],unit);c=('×'+length_mm(m[4],unit)) if m[4] else '';add(key,m[0],f'{a}×{b}{c}mm',src)
                # Keep unitless three-axis text as unresolved evidence; never assume millimetres.
                for m in re.finditer(r'(?<![0-9.])(\d{1,4}(?:\.\d+)?)\s*[xX×*]\s*(\d{1,4}(?:\.\d+)?)\s*[xX×*]\s*(\d{1,4}(?:\.\d+)?)(?![0-9.]|\s*(?:mm|cm))',text):
                    if not re.search(r'(?:mm|cm)',m[0],re.I):add(key,m[0],f'{m[1]}×{m[2]}×{m[3]} (단위 미확인)',src)
            elif kind=='duration' and any(a in text for a in f['anchors']):
                for m in re.finditer(r'(\d+)\s*(?:[~～–-]\s*(\d+))?\s*(영업일|일|주)',text):
                    add(key,m[0],f'{m[1]}{("~"+m[2]) if m[2] else ""}{m[3]}',src)
            elif kind=='lines' and any(a in text for a in f['anchors']):
                if len(text)<=240:add(key,text,norm(text),src)
    return sources,candidates


def build_facts(product, sources, candidates, policy, reviews=None):
    reviews=reviews or {}
    lookup={s['source_id']:s for s in sources}
    fields=[]
    for f in policy['fields']:
        key=f['key'];all_c=[c for c in candidates if c['field']==key]
        by_source={kind:{c['normalized'] for c in all_c if c['source_kind']==kind and
                           (kind!='image_ocr' or c['confidence']>=policy['ocr_min_confidence'])}
                   for kind in ['html_text','image_ocr']}
        h,o=by_source['html_text'],by_source['image_ocr']
        same=sorted(h&o);difference=sorted(h^o)
        status='missing' if not all_c else 'ocr_low_confidence' if not h and not o else \
            'cross_source_match' if h and o and h==o else 'cross_source_difference' if h and o else 'html_only' if h else 'ocr_only'
        selection=reviews.get(key)
        values=[];refs=[]
        if selection and selection['decision']=='confirm':
            picked=[c for c in all_c if c['candidate_id'] in selection['candidate_ids']]
            for c in picked:
                if c['normalized'] not in values:values.append(c['normalized'])
                if c['evidence_ref'] not in refs:refs.append(c['evidence_ref'])
            status='review_confirmed'
        elif selection and selection['decision']=='exclude':status='excluded'
        fields.append({'key':key,'label':f['label'],'comparison_status':status,'html_values':sorted(h),'ocr_values':sorted(o),
                       'matching_values':same,'different_values':difference,'candidates':all_c,
                       'selected_values':values,'evidence_refs':refs,'review_required':bool(all_c) and status not in ['review_confirmed','excluded']})
    origin=product.get('origin_product',{})
    binding=product['binding']
    fixed=[{'key':'product_name','label':'상품명','values':[product.get('name')] if product.get('name') else [],'unit':None,'evidence_refs':['api:name'],'status':'api_observed'},
           {'key':'sale_price','label':'판매가','values':[str(origin['salePrice'])] if origin.get('salePrice') is not None else [],'unit':'KRW','evidence_refs':['api:salePrice'],'status':'api_observed'}]
    reviewed=[{'key':f['key'],'label':f['label'],'values':f['selected_values'],'unit':None,'evidence_refs':f['evidence_refs'],'status':'review_confirmed'} for f in fields if f['comparison_status']=='review_confirmed']
    canonical={'schema_version':'product-facts-0.1.0','policy_version':policy['version'],'policy_digest':digest(policy),
               'product_id':str(binding['originProductNo']),'channel_product_id':str(binding.get('channelProductNo','')),
               'observed_at':product.get('observed_at'),'facts':[f for f in fixed if f['values']]+reviewed,
               'excluded_fields':[f['key'] for f in fields if f['comparison_status']=='excluded'],
               'pending_review_fields':[f['key'] for f in fields if f['review_required']],
               'missing_fields':[f['key'] for f in fields if f['comparison_status']=='missing'],
               'evidence':{'api:name':{'kind':'commerce_api','path':'name'},'api:salePrice':{'kind':'commerce_api','path':'origin_product.salePrice'},
                           **{r:lookup[r] for f in fields for r in f['evidence_refs']}},
               'scope':'상품 사실 자료. 주문·광고 분석 Context와 자동 병합하지 않음'}
    canonical['artifact_id']='facts_'+digest(canonical)
    return fields,canonical
