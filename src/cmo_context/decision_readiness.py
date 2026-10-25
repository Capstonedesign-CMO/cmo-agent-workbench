"""Source-bound editing drafts preserve unknown seller conditions."""
import re


def copy_opportunities(document):
    p = document.get("product", {})
    title = (p.get("seo") or {}).get("pageTitle")
    detail = p.get("detail_text") or ""
    uses = list(dict.fromkeys(re.findall(r"첫영성체|유아세례|세례|견진|차량용|탁상용|독서대|수납", p.get("name", ""))))
    missing = [s for s in uses if s in detail and isinstance(title, str) and s not in title]
    if not isinstance(title, str) or not title.strip() or not missing:
        return []
    return [{"source_ref": "/product/seo/pageTitle", "current_text": title,
             "fact_refs": ["/product/name", "/product/detail_text"],
             "finding": "상품명과 상세 원문의 용도가 검색 제목에 빠짐: " + "·".join(missing)}]


def can_draft_copy(document, proposal=None):
    p, c = document.get("product", {}), document.get("seller_conditions", {})
    if p.get("sale_status") != "SALE" or not copy_opportunities(document):
        return False
    if c.get("available_actions") is not None and "detail" not in c["available_actions"]:
        return False
    if proposal is None:
        return True
    plan, params = proposal.get("execution_plan") or {}, proposal.get("parameters") or {}
    return (proposal.get("action_code") == "UPDATE_PRODUCT_DESCRIPTION" and plan.get("mode") == "change"
            and params.get("price_won") is None and params.get("budget_change_won") is None
            and plan.get("current_text_ref") == "/product/seo/pageTitle"
            and plan.get("current_text") == p["seo"]["pageTitle"] and bool(plan.get("replacement_text")))


def hold_checks(result, document, issue):
    if result.get("type") != "hold":
        return
    c = document.get("seller_conditions", {})
    remaining = []
    known = lambda v: v is not None and v != "" and v != "unknown"
    for i, text in enumerate(result.get("required_information", [])):
        unnecessary = ("목표" in text and (known(c.get("goal")) or can_draft_copy(document)))
        unnecessary |= bool(re.search(r"광고비|예산", text) and known(c.get("advertising_budget_won")))
        unnecessary |= bool(re.search(r"납기|제작.*기간", text) and known(c.get("lead_time_days")))
        unnecessary |= bool(re.search(r"집계|주문 건수|구매 비율|변화율", text))
        if unnecessary:
            issue("WEAK_JUSTIFICATION", f"/result/required_information/{i}", "이미 확보한 답변·집계나 목표 미정만으로 전체 제안을 보류하지 않습니다. 원문 편집 초안을 검토하세요.")
        else:
            remaining.append(text)
    if not remaining:
        issue("WEAK_JUSTIFICATION", "/result", "판매자가 답할 미확인 조건이 없는 보류입니다. 구체적 작업·완성 문구·다음 확인 지표로 재작성하세요.")


COPY_DRAFT_GUIDANCE = '판매 목표가 비어 있다는 이유만으로 모든 작업을 hold로 반환하지 않습니다. decision_scope.copy_opportunities가 있으면 가격·혜택·공급·조합을 바꾸지 않는 검색 페이지 제목 편집 초안을 UPDATE_PRODUCT_DESCRIPTION으로 작성할 수 있습니다. 이 경우 policy.actions의 goal 요구는 이 제한된 원문 편집 초안에만 적용되지 않습니다. seller_conditions.goal은 null 그대로 두고 판매자가 매출 확대를 원한다고 만들지 않습니다. 다른 필수 조건과 명시된 수정 불가 답변은 유지합니다. 검색 제목의 부족한 실제 용도·상품 형태를 원문 구절로 지적하고 그 근거에 맞는 완성 문구를 제공합니다. 검색 제목 수정은 옛 제목 끝에 키워드를 나열하는 방식이 아닙니다. 고객이 알아볼 용도와 상품 형태를 앞에 두고 작가·작품의 식별 정보는 유지한 자연스러운 제목으로 바꿉니다. 예전 제목의 추상적인 수식어·어순 자체는 보존할 사실이 아닙니다. 선택 상품의 실제 형태는 상품명과 해당 상품 원문에서 확인한 표현만 사용합니다. 다음 확인 지표에는 현재 확보한 최초 주문 수량과 최초 상품주문 결제금액 경로를 연결합니다. 원문이 충분하면 억지로 고치지 않습니다. 실제 채널 성과·매출·검색 순위 개선은 가설입니다. 기존 행사·증정·옵션·가격을 변경하지 않습니다. 실행 계획에는 정확한 설정 필드와 현재 문자열, 완성된 replacement_text, 적용 완료 기준, 실제 관측 가능한 follow_up_metric_refs를 넣습니다. next check는 적용 당일 제외 전후 일주일을 비교하며 적은 표본은 결론 유보입니다. 미확인 목표·공급량·예산이 특정 작업에만 필요하면 가능한 독립 작업을 먼저 제시합니다. hold는 실행을 막는 미확인 조건이 정말 있을 때만 선택하고 required_information에는 판매자가 실제로 답할 질문을 명시합니다. 선택한 이번 주 작업은 우선 후보입니다. 목표가 미확인이라 그 후보의 필수 조건을 충족하지 못하고 decision_scope.copy_opportunities에 독립적인 원문 편집 기회가 있으면, 위의 제한된 검색 제목 편집 초안을 대신 제시할 수 있습니다. 이 경우 기존 후보와 다른 작업을 고른 실제 원문 근거를 reason에 설명합니다. 다음 확인 지표는 관련성이 높은 최대 세 개만 선택하며, 서로 다른 행동의 지표를 모두 나열하지 않습니다. 원문 편집의 주문 수량·결제금액 지침은 이 원문 편집 행동에만 적용합니다.'
