"""Authoring draft only: schema + domain catalog, not imported by the live service.

This contract describes an intent with source-bound primitive operations. It
does not contain generated replacement prose or authority to modify a store.
"""
from __future__ import annotations

from datetime import date
import html
import json
from pathlib import Path
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

ROOT=Path(__file__).resolve().parents[1]
VERSION='action-intent.draft.0.1'
OPS=('INSPECT_SOURCE','REMOVE_REDUNDANT_TEXT','INSERT_VERIFIED_FACT','MOVE_VERIFIED_BLOCK','FORMAT_VERIFIED_SPECS','OBSERVE_METRIC')
CHANGE_OPS=set(OPS[1:5])


class Strict(BaseModel):
    model_config=ConfigDict(extra='forbid')


class EvidenceRef(Strict):
    evidence_id: str=Field(min_length=1)
    product_id: str=Field(min_length=1)
    snapshot_id: str=Field(min_length=1)
    context_ref: str=Field(pattern=r'^/(product|analysis|seller_conditions|operation_events)(/.*)?$')
    purpose: str=Field(min_length=1,max_length=300)


class Condition(Strict):
    condition_id: str=Field(min_length=1)
    description: str=Field(min_length=1,max_length=400)
    status: Literal['satisfied','unsatisfied','unknown']
    evaluated_by: Literal['code','model','seller','not_evaluated']
    evidence_refs: list[str]=Field(max_length=8)

    @model_validator(mode='after')
    def satisfied_has_basis(self):
        if self.status=='satisfied' and (not self.evidence_refs or self.evaluated_by=='not_evaluated'):
            raise ValueError('satisfied condition needs an evaluator and evidence')
        return self


class Operation(Strict):
    step_id: str=Field(min_length=1)
    operation: Literal['INSPECT_SOURCE','REMOVE_REDUNDANT_TEXT','INSERT_VERIFIED_FACT','MOVE_VERIFIED_BLOCK','FORMAT_VERIFIED_SPECS','OBSERVE_METRIC']
    target_ref: str=Field(pattern=r'^/(product|analysis)(/.*)?$')
    # Names bind to already collected evidence; no model-written product facts.
    evidence_bindings: dict[str,str]=Field(min_length=1,max_length=8)
    required_condition_ids: list[str]=Field(max_length=8)
    placement: Literal['not_applicable','same_position','before_verified_anchor','after_verified_anchor']
    depends_on: list[str]=Field(max_length=8)
    completion_check: str=Field(min_length=1,max_length=400)


class Followup(Strict):
    kind: Literal['completion','business_metric']
    availability: Literal['available','unavailable']
    context_ref: str|None=None
    check: str=Field(min_length=1,max_length=500)
    days_after_recorded_execution: int|None=Field(default=None,ge=1,le=180)

    @model_validator(mode='after')
    def no_unavailable_metric(self):
        if self.kind=='business_metric' and self.availability=='available' and not self.context_ref:
            raise ValueError('available business metric needs a source reference')
        if self.availability=='unavailable' and self.context_ref is not None:
            raise ValueError('unavailable metric cannot pretend to have a source reference')
        return self


class ActionIntent(Strict):
    schema_version: Literal['action-intent.draft.0.1']=VERSION
    store_id: str=Field(min_length=1)
    product_id: str=Field(min_length=1)
    snapshot_id: str=Field(min_length=1)
    decision: Literal['keep','check','propose_change','defer']
    observed_states: list[Literal['ORDER_CHANGE_OBSERVED','FORECAST_GAP_CANDIDATE','PRODUCT_INFORMATION_REVIEW','SOURCE_INCOMPLETE','SELLER_CONSTRAINT']]=Field(min_length=1,max_length=5)
    reason: str=Field(min_length=1,max_length=1000)
    evidence: list[EvidenceRef]=Field(min_length=1,max_length=12)
    conditions: list[Condition]=Field(max_length=12)
    operations: list[Operation]=Field(max_length=8)
    intended_outcome: str=Field(min_length=1,max_length=500)
    knowledge_refs: list[str]=Field(max_length=8)
    follow_up: list[Followup]=Field(max_length=4)
    delivery_mode: Literal['preview_only']='preview_only'

    @model_validator(mode='after')
    def coherent_intent(self):
        ids=[e.evidence_id for e in self.evidence]
        if len(ids)!=len(set(ids)):
            raise ValueError('duplicate evidence ID')
        if any(e.product_id!=self.product_id or e.snapshot_id!=self.snapshot_id for e in self.evidence):
            raise ValueError('foreign product or snapshot evidence')
        available=set(ids)
        condition_ids=[c.condition_id for c in self.conditions]
        if len(condition_ids)!=len(set(condition_ids)):
            raise ValueError('duplicate condition ID')
        conditions={c.condition_id:c for c in self.conditions}
        if any(not set(c.evidence_refs).issubset(available) for c in self.conditions):
            raise ValueError('unknown condition evidence')
        step_ids=set()
        for op in self.operations:
            if op.step_id in step_ids or not set(op.depends_on).issubset(step_ids):
                raise ValueError('duplicate step or unavailable predecessor')
            if not set(op.evidence_bindings.values()).issubset(available):
                raise ValueError('unknown operation evidence')
            if not set(op.required_condition_ids).issubset(conditions):
                raise ValueError('unknown required condition')
            if op.operation in CHANGE_OPS and not op.target_ref.startswith('/product/'):
                raise ValueError('text change must target product information')
            if op.operation=='OBSERVE_METRIC' and not op.target_ref.startswith('/analysis/'):
                raise ValueError('metric observation must target an analysis metric')
            step_ids.add(op.step_id)
        changes=[op for op in self.operations if op.operation in CHANGE_OPS]
        if self.decision in {'keep','defer'} and self.operations:
            raise ValueError('keep/defer must not carry executable operations')
        if self.decision=='check' and (not self.operations or changes):
            raise ValueError('check needs read-only operations and no text changes')
        if self.decision=='propose_change':
            if not changes:
                raise ValueError('propose_change needs a text operation')
            for op in changes:
                required=[conditions[cid] for cid in op.required_condition_ids]
                if not required or any(c.status!='satisfied' for c in required):
                    raise ValueError('each change needs its own explicitly satisfied conditions')
        if self.decision=='defer' and not any(c.status!='satisfied' for c in self.conditions):
            raise ValueError('defer needs a specific unmet or unknown condition')
        return self


def catalog():
    def item(code,label,purpose,when,unless,bindings,checks,outcome,sources,mapping):
        return {'operation':code,'label':label,'purpose':purpose,'apply_when':when,'do_not_apply_when':unless,
                'required_bindings':bindings,'code_checks':checks,'intended_outcome':outcome,
                'knowledge_refs':sources,'current_lab_relation':mapping,
                'domain_rule_status':'draft; seller/domain review pending'}
    return {'version':VERSION,'status':'design_draft_not_runtime_policy',
      'decisions':{'keep':'현재 정보가 충분하고 확인된 변경 필요가 없음. 작업을 억지로 만들지 않음.',
                   'check':'추가로 확인할 위치·자료가 구체적임. 실제 문구는 변경하지 않음.',
                   'propose_change':'확인한 정보 문제와 필요한 근거·조건이 있고 작은 변경안을 작성할 수 있음.',
                   'defer':'필수 근거·작업 가능 조건이 부족함. 충족되지 않은 조건을 명시.'},
      'observed_state_note':'주문 감소·예측 차이는 관측 신호이다. 상세페이지 문제나 매출 감소 원인으로 자동 변환하지 않는다.',
      'operations':[
        item('INSPECT_SOURCE','정보·등록값 확인','수정 전에 모르는 사실을 확인',
             ['확인해야 할 필드나 원문 위치를 특정할 수 있음'],['이미 확인된 사실을 반복 질문하는 경우'],
             ['확인할 등록값 또는 자료 상태'],['상품·수집본 일치','허용된 읽기 대상','점검의 완료 조건'],
             '확인한 사실과 미확인을 구분','DRAFT_PROCESS','기존 CHECK_DELIVERY_NOTICE, REVIEW_AD_SETTINGS와 부분 대응'),
        item('REMOVE_REDUNDANT_TEXT','중복 표현 제거','같은 의미를 불필요하게 반복한 구절 정리',
             ['중복 구절을 정확히 특정','제거해도 상품 정체성·옵션·유효한 조건이 보존'],
             ['유사해 보이지만 서로 다른 정보','상품명 품질 검토 없이 일괄 단축'],
             ['중복 구절','현재 등록값'],['정확한 원문·위치','중요 조건 보존','작업 간 충돌'],
             '상품 정보를 간결하게 정리',['NAVER_GUIDANCE','DRAFT_TEXT_RULE'],'현재 title 조각보다 세분화한 초안'),
        item('INSERT_VERIFIED_FACT','확인된 사실 배치','필요한 상품 사실을 적합한 등록 위치에 배치',
             ['본상품 사실을 원문에서 확인','대상 위치에 해당 정보가 필요하다는 판단 근거 있음'],
             ['배송·효능·혜택을 추정','이미 충분한 정보의 반복 삽입','증정품 특성을 본상품으로 사용'],
             ['본상품 사실','현재 등록값','배치 기준 앵커'],['상품·이벤트 범위','출처 인용','중복·사실 추가 검사'],
             '등록 정보와 확인된 상품 사실의 일치',['NAVER_GUIDANCE','DRAFT_TEXT_RULE'],'title/seo/intro의 사실 조합을 분해한 초안'),
        item('MOVE_VERIFIED_BLOCK','확인된 문단 이동','필요한 구매 정보를 찾기 쉬운 순서로 정리',
             ['옮길 문단과 도착 위치의 정확한 앵커 확보','현재 순서의 문제에 대한 별도 판단 있음'],
             ['HTML 텍스트만으로 실제 첫 화면 배치를 단정','이미지·이벤트 안내 보존을 확인할 수 없음'],
             ['이동할 문단','도착 앵커'],['원문·앵커 고유성','범위 충돌','이미지·조건 보존 확인'],
             '구매 정보 탐색을 돕는다는 가설',['DRAFT_TEXT_RULE'],'현재 intro는 문단 재작성이며 이동 연산과 같지 않음'),
        item('FORMAT_VERIFIED_SPECS','확인된 규격 정리','소재·옵션·크기 정보를 비교 가능한 형식으로 정리',
             ['옵션과 규격을 원문에서 확인','구성 요소·단위·오차 안내를 보존 가능'],
             ['이미 충분한 규격을 이유 없이 다시 작성','부속품 소재와 본상품 소재를 혼합','mm→cm 등을 임의 변환'],
             ['옵션','소재','크기·단위','오차·줄길이 등 유효 조건'],['원문 숫자·단위 보존','옵션별 연결','내용 누락·출처 범위'],
             '상품 구성과 규격의 비교 편의',['DRAFT_TEXT_RULE'],'기존 specs 조각과 연결 가능; 필요성 판단은 별도'),
        item('OBSERVE_METRIC','지표 재확인','수정 없이 다음 관측에서 흐름 확인',
             ['현재 확보한 지표의 범위·기간을 확인','표본이 적거나 변경 근거가 부족'],
             ['미수집 방문·검색 순위를 0으로 채움','광고 클릭을 자연 검색 성과로 사용'],
             ['관측 지표','현재 기준값과 기간'],['지표 경로·수집 가능 여부','관측 일정과 실행 완료 구분'],
             '추가 관측 자료 확보',['DRAFT_PROCESS'],'기존 OBSERVE_ORDERS와 부분 대응')],
      'source_ledger':[
        {'id':'NAVER_GUIDANCE','type':'official_guidance_reference','title':'네이버 쇼핑 검색 SEO 가이드',
         'url':'https://join.shopping.naver.com/misc/download/seo_guide.pdf',
         'local_reference':'src/cmo_context/web/action-lab/seo-checklist.mjs',
         'status':'기존 점검표의 공식 안내 참고. 이번 세부 연산 선택 규칙의 전문가 검토는 미실시.',
         'supports':'상품 정보의 관련성·정확성·불필요한 반복 등 등록 방향',
         'does_not_support':'크모의 임계값·자동 수정 필요성·검색 순위 상승·매출 효과'},
        {'id':'DRAFT_TEXT_RULE','type':'developer_hypothesis','title':'원문 보존·정보 정리 작업의 적용 가설',
         'status':'문헌·실무 검토 및 판매자 기준 답변 작성 필요',
         'supports':'초기 작업 분해와 검증 항목 설계','does_not_support':'이미 최적인 문구를 바꿔야 한다는 주장'},
        {'id':'DRAFT_PROCESS','type':'engineering_policy','title':'근거 부족 시 확인·관찰·보류',
         'status':'프로젝트 설계 정책. 판단 정확도는 평가셋에서 검증해야 함',
         'supports':'모르는 사실을 만들어 변경하지 않는 흐름','does_not_support':'특정 관측 간격의 통계적 유의성'}],
      'runtime_boundary':{'existing_schema':'src/cmo_context/decision_contract.py',
                          'existing_action_codes':'src/cmo_context/output_contract.py',
                          'current_lab':'src/cmo_context/web/action-lab/catalog.mjs',
                          'note':'이 초안은 운영 규격을 교체하거나 현재 연산 구현을 확장하지 않는다.'}}


def main():
    out=ROOT/'output/action-schema/20261027';out.mkdir(parents=True,exist_ok=True)
    config=ROOT/'config/action-lab';config.mkdir(exist_ok=True)
    cat=catalog()
    # Normalize a single-reference shorthand and check every source binding.
    refs={r['id'] for r in cat['source_ledger']}
    for op in cat['operations']:
        if isinstance(op['knowledge_refs'],str):op['knowledge_refs']=[op['knowledge_refs']]
        assert set(op['knowledge_refs'])<=refs
    assert tuple(op['operation'] for op in cat['operations'])==OPS
    schema=ActionIntent.model_json_schema()
    (config/'action-intent.draft.schema.json').write_text(json.dumps(schema,ensure_ascii=False,indent=2))
    (config/'action-catalog.draft.json').write_text(json.dumps(cat,ensure_ascii=False,indent=2))
    example={'schema_version':VERSION,'store_id':'example-store','product_id':'example-product','snapshot_id':'example-snapshot',
       'decision':'check','observed_states':['SOURCE_INCOMPLETE'],
       'reason':'확보한 자료의 사용 용도와 등록 설명을 대조할 자료가 필요합니다.',
       'evidence':[{'evidence_id':'e1','product_id':'example-product','snapshot_id':'example-snapshot',
                    'context_ref':'/product/seo/metaDescription','purpose':'현재 등록 설명을 확인할 위치'}],
       'conditions':[{'condition_id':'c1','description':'본상품 용도와 모든 판매 옵션 대조',
                      'status':'unknown','evaluated_by':'not_evaluated','evidence_refs':['e1']}],
       'operations':[{'step_id':'s1','operation':'INSPECT_SOURCE','target_ref':'/product/seo/metaDescription',
                      'evidence_bindings':{'registered_value':'e1'},'required_condition_ids':[],
                      'placement':'not_applicable','depends_on':[],
                      'completion_check':'현재 설명과 판매 가능한 옵션의 용도를 확인해 일치 여부를 기록'}],
       'intended_outcome':'변경 필요 여부를 판단할 자료 확보. 매출 효과는 미확정.',
       'knowledge_refs':['DRAFT_PROCESS'],'follow_up':[{'kind':'completion','availability':'available',
                      'context_ref':'/product/seo/metaDescription','check':'등록 설명 대조 결과 기록'}],
       'delivery_mode':'preview_only'}
    ActionIntent.model_validate(example)
    (config/'action-intent.example.json').write_text(json.dumps(example,ensure_ascii=False,indent=2))
    css=re.search(r'<style>(.*?)</style>',(ROOT/'output/forecast-top3/20261027/report.html').read_text(),re.S)[1]
    esc=lambda v:html.escape(str(v))
    operations=''.join(f"<section><span class='eyebrow'>{esc(op['operation'])}</span><h3>{esc(op['label'])}</h3><p>{esc(op['purpose'])}</p><div class='columns'><div><b>적용할 조건</b><ul>{''.join('<li>'+esc(x)+'</li>' for x in op['apply_when'])}</ul></div><div><b>유지·확인·보류할 조건</b><ul>{''.join('<li>'+esc(x)+'</li>' for x in op['do_not_apply_when'])}</ul></div></div><p><b>필수 근거:</b> {esc(' / '.join(op['required_bindings']))}</p><p><b>코드 검사:</b> {esc(' / '.join(op['code_checks']))}</p><p><b>기대 결과:</b> {esc(op['intended_outcome'])}</p><p class='muted'>{esc(op['current_lab_relation'])}</p><small>적용 기준 초안 · 판매자·도메인 검토 필요</small></section>" for op in cat['operations'])
    decisions=''.join(f'<tr><td><b>{k}</b></td><td>{esc(v)}</td></tr>' for k,v in cat['decisions'].items())
    sources=''.join(f"<p><b>{esc(s['id'])} · {esc(s['title'])}</b><br>{esc(s['status'])}<br>사용 범위: {esc(s['supports'])}<br>뒷받침하지 않는 주장: {esc(s['does_not_support'])}</p>" for s in cat['source_ledger'])
    page=f'''<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>크모 · 액션 스키마 초안</title><style>{css}pre{{white-space:pre-wrap;font-size:12px;overflow-wrap:anywhere}}li{{margin:6px 0}}</style><main><header><b class="logo">CMO</b><span>액션 스키마 · 적용 기준 초안</span></header><h1>어떤 작업을 허용할까</h1><p class="lead">선정한 상품에 바로 수정안을 쓰기 전에, 유지·확인·변경 제안·보류를 구분하고 원문에 연결된 작은 작업을 조립하기 위한 계약입니다.</p><div class="note"><b>현재는 설계 초안입니다.</b><br>기존 운영 Action·MVP·스토어는 변경하지 않았습니다. 기존에는 큰 action_code와 실행 계획 형식이 있고, Action Lab에는 네 가지 고정 조각이 있습니다. 이번 초안은 세부 연산과 적용·보류 조건을 정의하며, 아래 여섯 연산이 전부 구현됐다는 뜻은 아닙니다.</div><h2>1. 먼저 결정할 네 가지 상태</h2><table><thead><tr><th>상태</th><th>의미</th></tr></thead><tbody>{decisions}</tbody></table><p>주문 감소·예측 차이는 관측 신호입니다. 그 사실만으로 상세 설명이 문제라고 판단하거나 수정을 선택하지 않습니다.</p><h2>2. 모든 작업에 필요한 공통 정보</h2><table><tbody><tr><th>대상</th><td>스토어·상품·수집본 버전</td></tr><tr><th>관측과 근거</th><td>확인한 상태, Context 경로, 근거 식별자</td></tr><tr><th>판단</th><td>네 상태 중 하나와 이유</td></tr><tr><th>선행 조건</th><td>충족·불충족·미확인, 판단 주체, 근거</td></tr><tr><th>작업 조각</th><td>정의된 연산, 대상 위치, 원문 근거 연결, 작업 순서</td></tr><tr><th>결과 확인</th><td>작업 완료 기준과 관측 지표를 구분. 미수집 지표는 미확보 표시</td></tr><tr><th>지식 근거</th><td>공식 안내·프로젝트 가설·설계 정책을 구분</td></tr></tbody></table><p class="note">이 계약은 작업 의도를 담습니다. 완성 문구는 이후 조립·생성하고, 원문 보존·위치·충돌 검사를 다시 수행해야 합니다. 형식 검사 통과만으로 상품 사실이나 작업의 적절성이 확인되는 것은 아닙니다.</p><h2>3. 첫 작업 단위 여섯 가지</h2>{operations}<h2>4. 코드와 판단 모델의 역할</h2><div class="columns"><section><h3>코드</h3><p>수치 계산·자료 누락·상품/수집본 일치·참조 ID·의존 순서·작업 상태의 기본 일관성. 실제 출처·앵커·충돌은 연결할 하네스에서 검사.</p></section><section><h3>LLM / Jev 비교 후보</h3><p>현재 설명이 이미 충분한지, 중복 표현이 정말 불필요한지, 정보 순서가 구매 판단을 방해하는지처럼 좁은 문맥 판단. 모델은 필수 근거·검사 조건을 변경하지 않음.</p></section></div><h2>5. 근거 자료의 상태</h2>{sources}<p class="note">참고 자료는 각 작업의 적용 조건·예외와 연결해 검토해야 합니다. 아직 외부 문헌·실무 검토가 끝난 마케팅 정답 목록은 아닙니다. 가격·광고비 변경 등은 이번 여섯 연산의 범위에 넣지 않았습니다.</p><h2>6. 형식 예시</h2><p>설명용 가상 식별자를 사용한 확인 작업입니다. 실제 상품의 문제를 판정한 사례가 아닙니다.</p><details><summary>구조화된 확인 작업</summary><pre>{esc(json.dumps(example,ensure_ascii=False,indent=2))}</pre></details><h2>다음에 검증할 것</h2><ol><li>실제 상품에서 유지·확인·변경·보류 기준 사례 작성</li><li>작업별 도메인 근거·적용 조건·예외 검토</li><li>같은 후보와 근거로 규칙·LLM·Jev 판단 비교</li><li>선택한 조각을 실제 변경안으로 조립한 뒤 하네스 검사</li></ol><p class="foot">스키마 형식·일관성 검사와 마케팅 의사결정 평가는 별개입니다. 미확인 조건은 변경 제안으로 통과시키지 않으며, 확인할 작업은 허용합니다.</p></main></html>'''
    (out/'크모_액션스키마_초안.html').write_text(page)
    print(json.dumps({'schema':str(config/'action-intent.draft.schema.json'),'catalog':str(config/'action-catalog.draft.json'),
                      'html':str(out/'크모_액션스키마_초안.html'),'runtime_changed':False},ensure_ascii=False))


if __name__=='__main__':main()
