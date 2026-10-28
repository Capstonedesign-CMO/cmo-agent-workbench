"""Export the sole current pre-Jev schema/document directly from runtime DTOs."""
import html
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))

from cmo_context.decision_input import DecisionInput
from cmo_context.source_details import CAPABILITIES, ORDER_DETAIL_KEYS, ORDER_LEVEL_KEYS, CLAIM_KEYS

OUT = ROOT / 'docs/decision-context'


def table(head, rows):
    return '<div class="tw"><table><thead><tr>'+''.join('<th>'+html.escape(x)+'</th>' for x in head)+'</tr></thead><tbody>'+''.join(
        '<tr>'+''.join('<td>'+html.escape(str(x))+'</td>' for x in row)+'</tr>' for row in rows)+'</tbody></table></div>'


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT/'schema.json').write_text(json.dumps(DecisionInput.model_json_schema(), ensure_ascii=False, indent=2)+'\n')
    from cmo_context.provider import FileSnapshotProvider
    from cmo_context.service import ContextService
    class MemoryArchive:
        def __init__(self): self.items = {}
        def get(self, key): return self.items.get(key)
        def save(self, context): self.items[context.context_id] = context
    service = ContextService(FileSnapshotProvider(ROOT/'fixtures/demo'), ROOT/'config/domain.v1.json', MemoryArchive())
    example = service.decision_context('1001')
    (OUT/'example.fixture.json').write_text(example.model_dump_json(indent=2)+'\n')
    names = {
        'order_inflow': ('주문 유입 경로', 'inflowPath / inflowPathAdd', '주문에 기록된 유입. 전체 방문·증분 광고 효과와 구분'),
        'claim_reason_codes': ('클레임 사유·상태', '현재/기존 cancel·return·exchange의 사유 코드·날짜·상태', '클레임 자유 서술·개인정보는 제외. 원인 확정·반품률과 구분'),
        'order_discounts': ('주문 적용 할인', '최초·잔여 즉시할인·상품할인·복수구매·판매자 부담 필드별 금액', '필드 중복 합산 금지. 원주문 할인액은 상품에 임의 배분하지 않음'),
        'ordered_options': ('주문 옵션', 'optionCode / optionManageCode / itemNo / optionPrice / 정제한 productOption', '개인정보를 제거하고 현재 등록 옵션과 일치한 값만 모델에 집계'),
        'shipping': ('배송', '발송 예정일·발송일·수령일·지연 코드·배송 속성', '주문별 관측 일정. 일반 납기 보장·과거 품절로 전환 금지'),
        'gift_and_membership': ('선물·멤버십·결제 기기', 'giftReceivingStatus / isMembershipSubscribed / payLocationType', '멤버십 가입이 재구매 고객·충성 고객을 뜻하지 않음'),
        'product_benefits': ('현재 상품 혜택', 'customerBenefit 전체 등록 설정 및 Product.customer_benefits', '즉시할인·리뷰/구매 적립·복수구매 설정. 실제 적용·지급 기록과 구분'),
        'ad_current_settings': ('현재 광고 설정', '캠페인·그룹·소재의 예산·입찰·타기팅·중지 상태', '현재 스냅샷. 과거 기간 내내 같은 설정이었다고 해석하지 않음'),
        'ad_extended_metrics': ('추가 광고 성과', 'avgRnk / ccnt / convAmt', '광고 평균 순위를 자연 검색 순위로 사용 금지. 전체 전환과 구매 전환 구분'),
        'keyword_performance': ('등록 키워드와 성과', '키워드 목록·입찰 설정 + 키워드 ID별 일별 stats', '그룹 맥락 자료. 한 상품의 고유 기여로 귀속하지 않음'),
        'search_terms': ('실제 광고 검색어', 'EXPKEYWORD / SHOPPINGKEYWORD_DETAIL / SHOPPINGKEYWORD_CONVERSION_DETAIL', '비동기 작업 생성·조회·다운로드. 생성 중·실패·열 정의 미확인 구분'),
        'negative_keywords': ('현재 제외 검색어', '그룹 restricted-keywords + 그룹/소재 타기팅의 제외 설정', '확장 제외와 쇼핑 제외를 구분. 설정 변경은 이 수집기에 없음'),
        'keyword_market_demand': ('키워드 도구', '키워드별 PC/모바일 월간 검색량·클릭률·경쟁 정보', '<10은 검열값. 연간 시즌 추이 또는 상품 수요 예측으로 대체하지 않음'),
        'bid_estimates': ('입찰가 추정', 'PC/MOBILE × 키워드 × 순위 1~5의 API 추정', '조회 조건과 모델 추정치. 실제 적용 입찰·확정 비용·성과 보장과 구분'),
        'ad_segment_performance': ('광고 세분화 성과', 'pcMblTp / dayw / hh24 / regnNo', '각각 별도 분할. 서로 더하지 않음. 실제 지원 조회 기간만 비교'),
        'customer_inquiries': ('상품·고객 문의', '상품 Q&A와 주문 고객 문의를 별도 API로 조회', '연락처·작성자 식별자 제거. 상품 ID·내부 주문 연결 확인 후 해당 상품에 제공'),
        'recommended_tags': ('추천 태그', '현재 키워드별 추천 태그 조회 결과', '전체 태그 목록·순위 개선 보장과 구분'),
        'restricted_tags': ('제한 태그', '입력 태그별 restricted 결과', '미조회 태그는 허용으로 취급하지 않음'),
        'settlement_review_points': ('건별 정산', '정산 유형·날짜·금액·상품 연결 + 리뷰 관련 정산 유형', '합산 혜택 금액이나 행 수로 실제 리뷰 수·리뷰 원문을 만들지 않음'),
    }
    rows = [[k, *names[k], CAPABILITIES[k][0]] for k in CAPABILITIES]
    body = '''<header><div class="brand">CMO</div><h1>판단 입력 명세 v2</h1><p>cmo.decision-context.v2 · 수집 → 보존 → 정규화 → 판단 입력</p>
<p>이 문서가 현재 기준이다. 이전 v1·설명용 JSON은 폐기된 계약이며, 기존 실험의 원본 자료로만 보관한다. 스키마는 실제 DecisionInput 모델에서 생성한다.</p></header>
<section><h2>1 실제 제공 경로</h2><p><b>GET /products/{product_id}/decision-context</b> — 로컬 API와 인증된 수집 서버 API에 연결. 서버 배포·운영 재수집을 마쳐야 운영 화면에 새 자료가 나타난다.</p>
<p><b>GET /input/decision-context-schema</b> — 런타임 DTO와 같은 스키마. 기존 /context에도 product.customer_benefits, product.delivery_info와 analysis.source_details가 포함된다. 기존 제안 생성은 이 Context를 사용한다.</p>
<pre>{
  "schema_version": "cmo.decision-context.v2",
  "fact_pack": { "product": {}, "periods": {}, "analysis": {}, "seller_conditions": {}, "evidence": [] },
  "forecast": { "status": "available 또는 unavailable", "reason": null, "result": null },
  "source_availability": { "19개 데이터 영역": { "status": "...", "reason": "..." } },
  "limitations": []
}</pre><p>위 객체는 구조 설명이며 완전한 예시 입력이 아니다. 필수 필드와 타입의 정확한 기준은 <a href="schema.json">schema.json</a>이다.</p></section>
<section><h2>2 S2 사실 영역</h2><p>fact_pack은 기존 상품별 Context DTO를 사용한다. 상품 이름·상태·가격·재고·상세 텍스트·이미지 URL·옵션·SEO 등록값에 현재 혜택과 배송 설정을 추가한다. 주문의 최초/잔여 수량·금액·기간 비교·주별 흐름·큰 주문 민감도, 상품 연결이 확인된 광고 지표, 판매자 조건과 변경 이력, 자료 상태, 출처를 유지한다.</p>
<p><b>추가 영역의 실제 경로:</b> fact_pack.analysis.source_details.diagnostics.{영역명}. 각 영역은 status·reason과 관측값·범위·출처를 가진다. 최상위 source_availability에는 같은 19개 영역의 상태가 모두 존재한다.</p></section>
<section><h2>3 포함하는 데이터 전체 목록</h2>'''+table(['영역 ID','내용','보존·정제 값','해석 범위','수집 리소스'], rows)+'''</section>
<section><h2>4 자료 상태와 누락 처리</h2>'''+table(['상태·사유','정확한 의미'],[
('available','정의한 현재 범위에서 관측 자료를 확보. 원인 확정·실행 허가·모든 과거 정보 확보를 뜻하지 않음'),
('partial','일부 요청 실패, 제한된 상품 연결·기간·필드, 또는 보고서 열 정의가 아직 불명확. 확보된 자료와 부족한 범위를 함께 기록'),
('unavailable','해당 상품 판단에 사용할 값 없음. 0이나 문제 없음으로 대체하지 않음'),
('not_collected','구버전 파일 또는 아직 재수집하지 않은 자료. 신규 수집기는 설정에 따라 연결된 API를 호출'),
('collection_failed','실제 요청 실패. source_attempts의 HTTP 상태·단계로 권한/지원/요청 문제 확인'),
('report_pending','비동기 보고서가 아직 생성 중. 작업 ID 보존 후 다음 수집에서 기존 작업 재사용·조회'),
('positional_report_schema_required','헤더 없는 TSV 원형은 전부 저장하되 열 의미를 추정하지 않음. 현재는 헤더를 확인한 보고서만 이름으로 매핑'),
('collected_but_not_product_attributed','자료는 받았으나 상품·그룹·주문 연결을 검증하지 못해 해당 상품 값으로 사용하지 않음'),
('searchad_credentials_missing','광고 API 인증 설정 없음. 광고비 0으로 대체하지 않음')])+'''<p>보존 필드가 없는 과거 파일은 새 코드로 다시 읽어도 복원되지 않는다. API가 해당 기간 값을 제공하는 범위에서 재수집해야 한다. 상품·주문·광고 ID는 내부 연결용으로 사용하며 고객 이름·연락처·주소·상세 클레임 서술은 판단 입력으로 보내지 않는다.</p></section>
<section><h2>5 시점 기간 단위</h2><p>상품 상태·혜택·광고 설정은 collected_at의 현재 스냅샷이다. 과거 상태 이력이 없다면 과거에도 동일했다고 가정하지 않는다. 주문은 결제일 코호트의 최신 관측 상태이며 클레임 발생일 통계와 구분한다.</p>
<p>금액·수량·비율의 계산은 Decimal을 사용하고 JSON에서는 소수 문자열로 보존한다. 단, API 설정의 원래 코드·boolean·정수·검열 문자열은 원형 타입을 유지한다. 이 차이는 fact_pack의 기존 DTO·source_details의 source별 구조에 명시돼 있다. 비교 지표의 change_percent는 %이며 0.25와 25를 혼용하지 않는다. 필드별 할인액은 서로 중복될 수 있어 임의 합산하지 않는다. 원주문 할인액은 중복 제거·상품 배분 없이 상품 할인으로 쓰지 않는다.</p>
<p>광고는 상품·기간 연결을 검증한 범위만 사용한다. 그룹 수준 키워드 맥락을 단일 상품 실적으로 확정하지 않고, 기기·요일·시간·지역 분할을 합쳐 중복 집계하지 않는다. avgRnk는 광고 순위이며 자연 검색 순위가 아니다.</p></section>
<section><h2>6 예측 연결</h2><p>forecast.status는 available 또는 unavailable이다. 사용 불가이면 result=null과 사유를 반환한다. 기본 API는 해당 스냅샷에 등록된 예측이 없으면 no_registered_forecast_for_this_snapshot을 반환한다. 새로운 예측을 실행했다고 표시하지 않는다.</p>
<p>연결하는 예측 레코드는 product_id, snapshot_id, model_id, metric=initial_quantity, unit=units, train_end, forecast_start, forecast_end, expected_units, evidence_refs를 반드시 제공한다. 학습 종료일은 대상 시작일보다 이전이고, 대상 종료일은 판단일보다 이전이어야 한다. expected_units는 유한한 0 이상 수이며 정수 반올림하지 않는다.</p>
<p>코드는 같은 스냅샷에서 예측 대상 시작일~종료일의 실제 최초 수량을 별도로 합산한다. 실제 수집일과 필드가 완전할 때만 actual_same_period_units와 actual_minus_expected_units를 계산한다. 14일 예상값과 28일 실제값을 빼지 않는다. 외부 레코드에 적힌 실제 합계를 신뢰해서 복사하지 않는다. 상품·스냅샷·지표·기간·출처가 맞지 않으면 예측만 제외한다.</p>
<p>Prophet을 모든 상품에 강제로 적용하지 않는다. 예측 차이를 통계적 이상·원인·매출 손실·작업 효과로 자동 전환하지 않는다. 이전 검증 오차와 표본의 의미는 해당 예측 기록에서 따로 검토한다.</p></section>
<section><h2>7 액션 담당자의 역할</h2><p>이 입력에는 자유형 작업 생성 질문, Jev 질문·선택지, 모델 답변, 최종 문제 분류, 선택한 액션을 넣지 않는다. 기존 input_harness의 실행 제한은 코드가 계산한 조건이며 모델이 선택한 작업이 아니다.</p>
<p>담당자는 영역별 필수 근거·예외·미확인 상태를 정의하고 문제 분류 질문과 선택지를 작성한다. 그 결과를 현재 설정·운영 조건과 결합해 유지·추가 확인·변경 후보·보류로 연결하는 정책, 작업 단위·선행조건·수정 위치·충돌 검사·평가 기준을 설계한다.</p>
<p>예: 예산·입찰 변경은 현재 설정과 판매자 허용 범위가 있어야 검토한다. 옵션 문의가 반복돼도 해당 옵션 원문과 문의의 상품 연결을 확인한 뒤 변경 후보를 만든다. 주문 감소만으로 상세페이지 결함을 확정하지 않는다.</p></section>
<section><h2>8 구현과 검증 상태</h2><p>전체 수집 경로·원형 보존·정규화·Context·판단 입력 API를 로컬 코드에서 연결했다. 관련 테스트는 별도 검증 기록을 따른다. 실제 운영 계정의 각 API 권한·상품 유형·데이터 제공 기간은 배포와 재수집 후 확인해야 한다. 테스트 fixture의 성공을 운영 실데이터 확보로 표기하지 않는다.</p>
<p>수집기는 상품·광고 설정 변경을 호출하지 않는다. 추가 POST는 입찰 추정과 보고서 작업 생성에만 사용한다. API별 실패·보고서 대기·원형 열 미해석 상태는 숨기지 않는다. 공식 문서에 없는 값이나 리뷰 수를 만들어서 빈칸을 채우지 않는다.</p>
<p><a href="source-api-reference.json">공식 API 경로와 요청 정의 참고</a> · <a href="schema.json">런타임 JSON Schema</a> · <a href="example.fixture.json">전체 입력 예시 — 합성 fixture, 실제 수집 성과 아님</a></p></section>'''
    css='''*{box-sizing:border-box}body{margin:0;background:#f5f5ec;color:#192b20;font:16px/1.8 Pretendard,"Apple SD Gothic Neo",sans-serif}main{max-width:1200px;margin:auto;padding:45px 28px 80px}.brand{font-size:26px;font-weight:900;color:#3974ef}h1{font-size:39px;line-height:1.3;margin:20px 0}h2{font-size:26px;line-height:1.4}section{padding:25px 0;border-top:1px solid #bed0b2}header{padding-bottom:26px}.tw{overflow:auto}table{border-collapse:collapse;width:100%;font-size:14px;min-width:850px}td,th{padding:14px 12px;border-bottom:1px solid #c7d2be;text-align:left;vertical-align:top}th{border-bottom:2px solid #779963}td:first-child{font-weight:700;word-break:break-word;width:17%}pre{padding:22px;background:#e8eedf;overflow:auto;font-size:13px;line-height:1.7}a{color:#2d61cc}@media(max-width:650px){main{padding:25px 16px}h1{font-size:29px}}@media print{body{background:white;font-size:11pt}main{padding:0}table{min-width:0;font-size:9pt}tr{break-inside:avoid}h2{break-after:avoid}pre{white-space:pre-wrap}.tw{overflow:visible}}'''
    (OUT/'spec.html').write_text('<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>크모 판단 입력 명세 v2</title><style>'+css+'</style></head><body><main>'+body+'</main></body></html>')
    references = []
    source_dir = ROOT/'tmp/source-api-docs'
    for name in ['get-comments-contents','get-customer-inquiry-pay-user','get-recommend-tags-product','is-restrict-tags-product','find-settle-by-case-pay-settle']:
        path = source_dir/(name+'.json')
        if path.exists():
            op=json.loads(path.read_text())
            references.append({'source':'https://apicenter.commerce.naver.com/docs/commerce-api/current/'+name,
                               'path':op['path'],'method':op['method'],'parameters':op.get('parameters',[])})
    for name in ['ncc-heroes-ncc','ncc-report','ncc-keywordstool','estimate']:
        path=source_dir/(name+'.json')
        if path.exists():
            spec=json.loads(path.read_text())
            for route,methods in spec['paths'].items():
                if any(k in route for k in ['keywords','/targets','/stats','stat-reports','keywordstool','average-position-bid']):
                    references.append({'source':'https://naver.github.io/searchad-apidoc/assets/json/'+name+'.json',
                                       'path':route,'operations':{method:{'summary':v.get('summary'),'parameters':v.get('parameters',[])}
                                                              for method,v in methods.items() if method in {'get','post'}}})
    if references:
        (OUT/'source-api-reference.json').write_text(json.dumps(references,ensure_ascii=False,indent=2)+'\n')
    (OUT/'active.json').write_text(json.dumps({'schema_version':'cmo.decision-context.v2','spec':'spec.html','schema':'schema.json'},indent=2)+'\n')
    legacy=ROOT/'output/action-design-handoff/spec-v1/spec.html'
    if legacy.exists():
        import os
        target=os.path.relpath(OUT/'spec.html',legacy.parent)
        legacy.write_text('<!doctype html><html lang="ko"><meta charset="utf-8"><title>이전 명세 대체 안내</title><body style="font:18px/1.8 sans-serif;padding:40px"><h1>이전 v1 명세는 대체되었습니다</h1><p>전체 데이터 수집과 실제 런타임 DTO를 반영한 단일 기준은 v2입니다.</p><a href="'+html.escape(target)+'">현재 명세 열기</a></body></html>')
    print(json.dumps({'spec':str(OUT/'spec.html'),'schema':str(OUT/'schema.json'),'capabilities':len(CAPABILITIES)},ensure_ascii=False))


if __name__=='__main__':
    main()
