# 팀원 마케팅 기준과 공유 설정

편집 화면: `/workbench#domain`. 로그인한 팀원이 미리보기 후 변경 이유와 함께 저장한다. 서버는 현재 revision과 비교해 동시에 수정한 오래된 설정을 거절한다. 새 Context에는 정책 버전과 해시가 기록되며 기존 생성·실행 기록은 변경하지 않는다.

## 편집 항목

- 판매 6개, 유입·전환 6개, 광고 10개, 수익성 4개: 총 26개 지표.
- 지표 사용 여부, 표시 이름·단위, 계산 방식, 대상/분자/분모/차감 항목, 배율.
- 장기 비교·기준선 일수, 단기 일수, 집계 기준(최초/잔여, 상품주문/주문번호 중복 제거), 반올림 자릿수.
- 지표별 증감 신호 기준, 최소 이전 값, 순위 가중치. 기존 점검 신호 가중치도 유지.
- 추세: 전체 단기 날짜에 자료가 있고 최소 일수를 충족하면 일별 값에 최소제곱 직선을 적합. `기울기 × (일수−1) / |일평균| × 100`의 절댓값이 유지 범위 이내면 FLAT, 그 밖에는 부호에 따라 UP/DOWN. 매출 예측·인과 효과 판정이 아님.
- 팀원 자료의 운영 질문 8개와 하루 처리 주문량·실제 재고 수량: 표시 문구, 선택지 문구, 사용/필수 여부, 적용 신호, 숫자 범위. 선택지 연결값과 질문 자료형은 고정한다.
- LLM에 제공할 도메인 지침 문구.

계산식은 지원 연산과 원자료 필드/계산 지표를 선택해 구성한다. 임의 코드 실행과 순환 참조를 허용하지 않는다. 계산 지표를 참조하면 그 지표가 활성화되어 있어야 값이 나온다. 단위는 팀원이 계산식과 함께 검토한다.

## 계산 결과

`analysis.marketing.metrics.{metric}`에 장기 previous/recent/difference/change_percent, 단기 `short` 비교, 일평균, 기준선 대비 변화, 추세, 실제 수식, 단위, 근거가 포함된다. 7일/28일 설정에서는 팀원 자료의 `*_last_7d`, `*_prev_7d`, `*_wow_rate`, `*_avg_7d`, `*_avg_28d`, `*_vs_28d_rate`, `*_trend_7d` 별칭도 제공한다. 기간을 바꾸면 오해를 막기 위해 숫자 일수 별칭을 제공하지 않는다.

- 합계 지표: 단기 일평균과 기준선 일평균을 비교.
- 비율 지표: 기간 합계를 분자·분모로 계산한 비율끼리 비교. 일별 비율의 평균을 사용하지 않고, 비율을 일수로 나누지도 않는다.
- 순 방문자·구매자: 동일 기간의 중복 제거 집계만 사용. 일별 순 인원을 더하지 않는다. 일별 자료가 없으면 추세는 미확보. 기간 길이가 다른 7일·28일 순 인원은 기준선 변화율로 비교하지 않는다.
- 기준선은 최근 단기 기간을 포함한다. 독립 대조군이 아니므로 성과의 인과 효과를 의미하지 않는다.
- 분모 0·누락 날짜·필요 자료 미확보: null. 수집이 완료되어 관측한 0만 0.
- 상품별 주문번호 중복 제거는 스토어 전체 주문수와 다르다. 여러 상품에 같은 주문이 포함될 수 있다.
- 취소율은 결제일 코호트를 현재 주문 상태로 확인한 지표. 취소 발생일별 집계가 아님. 반품·환불률은 동일 코호트의 완료 주문과 환불 주문 집계가 있어야 계산한다.
- 수익성 4개는 기본 비활성. 실제 판매 상품 원가 합계·주요 변동비·광고 기여이익이 제공된 경우에만 사용한다. 마진 범위를 금액으로 환산하지 않는다.

기존 `analysis.orders`, `advertising`, `sales_report`에는 각 자료의 기존 비교 기간이 남는다. Cloudflare의 변경 기간·수식은 `analysis.marketing.periods`와 `metrics`에서 확인한다. 고정 판매분석 집계만으로 임의 기간의 날짜별 실적을 재구성하지 않는다.

## 추가 원자료를 받는 규격

입력 담당자는 기존 `POST /products/{id}/context`의 `marketing_data`에 일별 또는 확인된 기간 집계를 전달할 수 있다. MVP의 Context API도 같은 규격이다. 워크벤치의 추가 집계 JSON 입력에서도 확인 가능하다.

```json
{
  "marketing_data": {
    "source_ref": "입력 담당자의 상품별 집계 파일·버전",
    "daily": [{
      "date": "2026-10-02",
      "values": {
        "initial_revenue": "100000",
        "remaining_revenue": "90000",
        "initial_quantity": "10",
        "remaining_quantity": "9",
        "product_orders": "5",
        "distinct_orders": "4",
        "canceled_product_orders": "1",
        "completed_product_orders": "4",
        "refunded_product_orders": "1",
        "product_views": "100",
        "product_visits": "80",
        "add_to_cart": "20",
        "ad_spend": "10000",
        "impressions": "1000",
        "clicks": "50",
        "ad_conversions": "3",
        "ad_revenue": "60000",
        "cogs": "30000",
        "variable_costs": "5000",
        "ad_profit": "15000"
      }
    }],
    "periods": [{
      "start": "2026-09-26",
      "end": "2026-10-02",
      "status": "complete",
      "source_ref": "동일 기간 중복 제거 집계",
      "values": {"visitors": "500", "buyers": "25"}
    }]
  }
}
```

예시는 형식 설명용이며 1일 자료만으로 7일 합계를 계산할 수 없다. 전부 수집한 기간의 날짜를 제공하거나, 정확히 일치하는 시작·종료의 complete 기간 집계를 제공한다. 동일 상품과 날짜·유입 범위·전환 집계 기준을 맞춘 자료만 전달한다. 방문자·구매자 식별자는 전달하지 않는다.

선택한 주문 단위에 따라 `canceled_distinct_orders`, `completed_distinct_orders`, `refunded_distinct_orders`도 추가할 수 있다. 추가 제공 자료는 `E_MARKETING_INPUT` 근거로 구분하며 네이버 API 직접 수집 자료로 표시하지 않는다. 질문 답변은 `seller_conditions`로 전달한다.

미리보기의 합성 자료 버튼은 계산 확인 전용이다. 미리보기 자료는 실제 상품 자료나 공유 설정으로 저장하지 않는다. 새 분석·생성에 사용하려면 별도로 실제 Context 요청에 포함해야 한다.

## 지표별 계산 상태

새 Context의 마케팅 지표에는 기존 `status`·수치 필드를 유지하고 `issues`를 추가한다. 단기 비교 `short`에도 같은 구조를 제공한다. 각 항목은 `period`(previous/recent/change_percent), `code`, `source`, `message`로 구성한다.

- `ZERO_DENOMINATOR`: 분모 0으로 계산 불가. 관측한 0과 원자료 누락을 구분한다.
- `ZERO_BASELINE`: 이전 값이 0으로 변화율만 계산 불가. 차이와 원래 값은 유지한다.
- `AD_MAPPING_REQUIRED` / `AD_DATA_UNAVAILABLE`: Context의 광고 자료 상태에 근거한 연결 필요 또는 광고 자료 부족.
- `SOURCE_NOT_CONNECTED`: 현재 API 수집본에 조회·방문·장바구니 자료가 연결되지 않음.
- `PERIOD_AGGREGATION_REQUIRED` / `COHORT_AGGREGATION_REQUIRED`: 중복 제거 인원 집계 또는 동일 주문 집단의 완료·반품 집계 필요.
- `MISSING_DATES`: 일부 날짜 값 누락. 기간의 전체 일수와 누락 일수를 제공한다.
- `COST_INPUT_REQUIRED` / `SOURCE_UNAVAILABLE` / `DISABLED`: 비용 자료 필요, 원자료 미제공, 지표 비활성화.

사유는 지표 이름이 아니라 현재 계산식의 의존 자료를 따라 판단한다. 추가 집계가 제공되면 확보한 자료를 우선하며, 저장된 이전 Context는 변경하지 않는다. 워크벤치에서 새 Context를 준비하면 새 사유가 표시된다. Cloudflare는 수집 서버가 보낸 원자료 집계에서 이 상태를 다시 계산하므로 수집 서버의 다음 배포를 기다릴 필요가 없다.
