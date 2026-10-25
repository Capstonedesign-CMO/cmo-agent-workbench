"""Team adaptations of published cases, separate from numeric domain policy."""
from copy import deepcopy


KNOWLEDGE = {
    "version": "onepoint-decision-0.2.0",
    "document": "docs/onepoint-marketing-knowledge.md",
    "scope": "공개 사례를 참고해 팀이 정리한 조건부 판단 지침",
    "usage": (
        "성공사례의 성과·기간·금액을 현재 상품의 사실이나 예상 효과로 사용하지 않습니다. "
        "계산·출력 정책과 확인된 판매자 조건을 우선합니다. 아래 지침은 새 필드·행동 코드를 "
        "만드는 근거가 아니며 현재 출력 규격 안에서 적용합니다."
    ),
    "cards": [
        {
            "id": "K02",
            "title": "측정 상태부터 확인",
            "applies_when": "always",
            "instruction": "상품·광고 연결, 비교 기간, 누락·분모 영을 확인합니다. 미연결과 관측된 영을 구분하고, 광고 클릭을 전체 방문으로 취급하지 않습니다. 측정할 수 없는 단계의 문제를 확정하지 않습니다.",
            "source_urls": [
                "https://1point.kr/blog/best-practices/jerrybag/"
            ]
        },
        {
            "id": "K03",
            "title": "가게 목표와 상품 역할로 우선순위 선택",
            "applies_when": "always",
            "instruction": "analysis.store_planning이 있으면 가게 전체 합계와 선택 상품의 실적을 구분해 읽습니다. 판매자가 지정한 목표·주력 상품·상품 역할을 참고하되 이번 요청의 명시된 목표를 우선합니다. 적은 주문의 감소율이나 단체 주문 하나를 가게 성장 단계·상품 실패로 일반화하지 않습니다. 시즌·주문 제작·단체 주문 여부는 확인된 조건만 사용합니다.",
            "source_urls": [
                "https://1point.kr/blog/best-practices/banaco/"
            ]
        },
        {
            "id": "K05",
            "title": "관측 가능한 고객 여정에서 가설 선택",
            "applies_when": "always",
            "instruction": "노출·광고 클릭·상품 방문·구매는 범위가 다른 자료입니다. 실제 확보한 단계에서만 문제 후보를 검토합니다. 주문이 적다는 사실만으로 유입 부족이나 구매 전환 문제를 확정하지 않습니다. 광고와 상품의 연결이 없으면 상품별 광고 효율을 설명하거나 다른 상품의 광고 실적을 전용하지 않습니다.",
            "source_urls": [
                "https://1point.kr/blog/best-practices/forcell/"
            ]
        },
        {
            "id": "K10",
            "title": "작은 실행 가설과 관측 계획",
            "applies_when": "always",
            "instruction": "자료가 적을 때 확정적 최적화보다 확인된 상품 사실·판매자 목표에서 실행 가능한 작은 변경 가설을 제시합니다. 확보한 자료로 기준안·변경 내용·완료 확인·관측할 지표를 구분하고 실제 지표 경로만 follow_up_metric_refs에 사용합니다. 클릭 반응 개선을 구매·이익 증가로 간주하지 않습니다. 짧은 기간·드문 구매로 성공이나 실패를 조기 확정하지 않습니다.",
            "source_urls": [
                "https://1point.kr/blog/best-practices/jerrybag/"
            ]
        },
        {
            "id": "K01", "title": "목표에 맞는 선택과 후보 비교", "applies_when": "always",
            "instruction": "판매자의 명시된 목표와 금지·허용 조건으로 후보를 비교합니다. 변경, 유지, 확인·보류 중 관련 있는 선택을 검토하고, 선택한 제안의 reason에 이 상품·목표에서 그 행동을 우선한 이유와 다른 접근을 미룬 이유를 간결히 설명합니다. 모든 후보를 출력하거나 제안 개수를 채우지는 않습니다. 목표가 없거나 충돌하여 선택할 수 없으면 hold.required_information에 판단을 바꿀 미확인 정보만 남깁니다. 질문 단계는 호출 전에 처리되므로 새 questions 응답을 만들지 않습니다.",
            "source_urls": ["https://1point.kr/blog/best-practices/apeak/", "https://1point.kr/blog/best-practices/hucord/"],
        },
        {
            "id": "K04", "title": "예산 유지·점검·재배분 비교", "applies_when": "advertising",
            "instruction": "광고 증액을 기본 해법으로 삼지 않습니다. 현재 예산 유지, 설정 확인, 같은 예산 안의 이동, 증액·감액 중 확보한 자료로 판단할 수 있는 후보를 비교합니다. 집행 비용은 설정 예산과 다르고 추가 사용 가능액도 현재 예산이 아닙니다. 현재 예산·기간 단위·대상별 설정과 근거가 없으면 임의의 증감 금액이나 이동 대상을 만들지 말고 parameters를 null로 두는 확인 작업을 선택합니다. 이전 평균 효율이 추가 예산에서도 유지된다고 가정하지 않습니다.",
            "source_urls": ["https://1point.kr/blog/best-practices/bosalpim/", "https://1point.kr/blog/best-practices/homremium/"],
        },
        {
            "id": "K07", "title": "확인된 사실로 구체적 수정안 작성", "applies_when": "detail_text",
            "instruction": "상품 설명 수정이 목표와 연결되면 확보한 원문에서 실제 수정 대상을 고르고 execution_plan에 수정 위치·원문·완성된 교체 문구·완료 기준을 남깁니다. 핵심 용도를 이해하기 쉽게 설명하되 기능·혜택·납기·구매 제한을 추가하거나 원문의 의미를 강화하지 않습니다. 효과 추정은 hypotheses로 분리합니다. OCR이나 리뷰의 주장만으로 상품 사실·효능을 확정하지 않습니다. 원문이나 필요한 사실이 없으면 수정안을 꾸미지 말고 확인 작업 또는 hold를 선택합니다.",
            "source_urls": ["https://1point.kr/blog/best-practices/comfortlab/", "https://1point.kr/blog/best-practices/skinlabkorea/"],
        },
        {
            "id": "K09", "title": "기존 자료와 실행 부담 고려", "applies_when": "product_material",
            "instruction": "새 촬영·영상 제작이나 새 채널 운영을 기본 과제로 삼지 않습니다. 입력에 있는 설명·사진·확인된 사용 장면을 활용하는 대응부터 검토하고 새 제작이 필요한 후보와 작업 부담을 비교합니다. 이미지 URL만으로 사진 내용을 보았거나 기존 광고 성과가 좋다고 가정하지 않습니다. 외부·고객 소재는 사용 권한을 확인한 경우에만 재사용합니다. 작업 시간·비용·성과를 추정 수치로 만들지 않고 판매자가 확인할 항목과 실제 실행 기록을 남깁니다.",
            "source_urls": ["https://1point.kr/blog/best-practices/banaco/", "https://1point.kr/blog/best-practices/cozy-kids/"],
        },
        {
            "id": "K13", "title": "과거 실행을 현재 조건과 비교", "applies_when": "past_cases",
            "instruction": "관련 과거 실행이 있으면 해당 action과 당시 목표·조건·관측 결과·동시 변경을 현재 조건과 비교해 제안의 reason에 명시합니다. 과거 사례를 읽기만 하고 이유에서 생략하지 않습니다. 과거 실패·개선 하나를 항상 실패·성공하는 법칙으로 취급하지 않습니다. 실행 기록이 없으면 경험을 꾸며내지 않습니다. 이번 실행도 실제 변경과 완료 확인, 관측할 실제 지표를 구분해 기록하며 지표 개선을 제안의 인과 효과로 확정하지 않습니다.",
            "source_urls": ["https://1point.kr/blog/best-practices/bosalpim/", "https://1point.kr/blog/best-practices/mj-groupby/"],
        },
        {
            "id": "K14", "title": "운영 제약과 실행 가능성", "applies_when": "always",
            "instruction": "제작·재고·납기·예산·허용 행동과 충돌하는 성장 대응은 제외합니다. 납기 유지가 목표이고 추가 공급이 불가능하면 유입 확대보다 현재 안내·운영 일치나 유지·확인을 우선 검토합니다. 수익성 판단에는 실제 원가·변동비가 필요하며 마진 수준만으로 이익액을 계산하지 않습니다. 선택한 작업의 사전 확인·실행 순서·완료 기준·기록 항목을 구체화하되 정보 확보 작업과 실제 변경을 구분합니다. 다른 상품의 여력·실적이 없으면 그 상품으로 이전하라고 확정하지 않습니다.",
            "source_urls": ["https://1point.kr/blog/best-practices/banaco/", "https://1point.kr/blog/best-practices/freedom/"],
        },
    ],
}


def select_knowledge(document: dict, catalog: dict | None = None) -> dict:
    """Select guidance without calculating, changing Context, or fetching sources."""
    catalog = KNOWLEDGE if catalog is None else catalog
    product = document.get("product") or {}
    conditions = document.get("seller_conditions") or {}
    advertising = (document.get("analysis") or {}).get("advertising") or {}
    has_text = bool((product.get("detail_text") or "").strip())
    triggers = {
        "always": True,
        "advertising": advertising.get("status") in {"complete", "partial"}
        or conditions.get("advertising_budget_won") is not None,
        "detail_text": has_text,
        "product_material": has_text or bool(product.get("detail_image_urls"))
        or bool(product.get("representative_image_url")),
        "past_cases": bool(document.get("past_cases")),
    }
    result = {key: deepcopy(value) for key, value in catalog.items() if key != "cards"}
    result["cards"] = [deepcopy(card) for card in catalog.get("cards", [])
                       if triggers.get(card["applies_when"], False)]
    return result
