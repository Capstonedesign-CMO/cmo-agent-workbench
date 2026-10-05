# 원자료 파일 규격

`manifest.json`과 원자료 JSON 파일들을 한 디렉터리에 둡니다. NAVER 응답 본문은 그대로 파일로 받고, 수집 상태·요청 조건은 CMO 메타데이터인 manifest로 분리합니다. 아래 구조는 NAVER 응답에 새 필드를 추가하는 방식이 아닙니다.

목 자료에서 그대로 복사해 수정할 수 있습니다: `fixtures/demo/manifest.json`.

## 기본 메타데이터

| 필드 | 의미 |
|---|---|
| `capture_format_version` | 현재 `1.0.0` |
| `source_mode` | 합성 자료 `mock` / 실제 수집 파일 `capture` |
| `store_id` | 프로젝트 내부 스토어 ID |
| `collected_at` | 이 묶음의 마지막 수집 시각. UTC offset 필수 |
| `as_of` | 분석 기준일. 기본 비교 기간은 직전 완료 날짜까지 |
| `files` | 각 파일의 종류·이름·조회 조건·수집 상태 |
| `ad_product_links` | 검토한 광고 ↔ 원상품 연결과 유효 기간 |
| `past_cases` | 선택 사항. 출력부에서 POST로 전달해도 됨 |

## 지원하는 파일 종류

| `kind` | 응답 본문 | 추가 메타데이터 |
|---|---|---|
| `commerce_products` | 상품 검색 `contents[].originProductNo/channelProducts[]` | `file` |
| `commerce_detail` | 원상품 상세 `originProduct` | `origin_product_id` |
| `commerce_orders` | 조건형 조회 `data.contents[].content.order/productOrder` | `query`, `complete_dates`, `all_pages_collected` |
| `commerce_order_query` | 주문 상세 조회 `data[].order/productOrder` | `collected_at` 권장. 기존 주문의 최신 상태 갱신에 사용 |
| `searchad_ads` | 광고 소재 목록 배열 | `file` |
| `searchad_stats` | 일별 실적 `data[]` 또는 `dailyStatResponse.data[]` | `ad_id`, `time_increment: "1"`, `complete_dates`, `all_rows_collected` |

### 주문 수집 완료 범위

```json
{
  "file": "orders-day1-page1.json",
  "kind": "commerce_orders",
  "collected_at": "2026-10-03T09:00:00+09:00",
  "query": {
    "rangeType": "PAYED_DATETIME",
    "quantityClaimCompatibility": true,
    "from": "2026-10-01T00:00:00+09:00",
    "to": "2026-10-01T23:59:59.999+09:00"
  },
  "all_pages_collected": true,
  "complete_dates": ["2026-10-01"]
}
```

결제일 기준이며 주문·클레임·배송 상태 필터를 걸지 않은 전체 범위여야 합니다. 같은 요청 범위·수집 시점의 페이지들을 하나의 묶음으로 검사합니다. 1페이지부터 마지막 페이지까지 연결되고 마지막 `hasNext`가 false여야 완료 날짜로 인정합니다.

전체 날짜 수집이 확인된 날에 주문이 없으면 0입니다. 완료 여부가 미확인인 날짜는 주문 행이 일부 있어도 완전한 합계를 반환하지 않습니다. `/query`로 특정 주문 몇 건을 조회한 것만으로 전체 주문 날짜가 완전하다고 처리하지 않습니다.

실제 수집에서는 공식 API의 조회 기간·페이지 제한에 맞춰 날짜별로 나누어 호출하고 모든 페이지를 저장하세요. 합성 자료는 집계 테스트를 위해 56일 자료를 한 파일에 모았습니다.

### 광고 수집 범위

단일 `nccAdId`, `timeIncrement=1`, 일별 `dateStart == dateEnd`인 응답을 제공합니다. 여러 ID의 기간 합계 응답을 일별 시계열로 변환하지 않습니다. `complete_dates`와 실제 행·필드가 모두 있어야 해당 값이 계산됩니다. 누락한 광고 행을 자동으로 0으로 채우지 않습니다.

광고와 상품 연결은 별도 검토 자료입니다.

```json
{
  "ad_id": "ncc-ad-id",
  "product_id": "origin-product-id",
  "valid_from": "2026-09-01",
  "valid_to": "2026-09-30",
  "verification": "verified",
  "evidence": "연결을 확인한 자료·절차"
}
```

`verified`인 유효 기간만 상품별 광고 합계에 사용합니다. `current_only`는 지금의 연결만 확인한 상태, `unverified`는 연결 미확인 상태입니다. 상품명만 같은 자료는 자동으로 합치지 않습니다. 같은 광고 소재에 서로 겹치는 검증된 연결 구간은 거부합니다.

## 실제 수집 코드 연결

`SnapshotProvider.load()`가 manifest와 payload들을 가진 `RawSnapshot`을 반환하면 됩니다. 파일 기반 API를 먼저 사용하고, 입력 담당자의 수집 코드가 준비되면 별도 Provider에서 동일한 자료를 제공하도록 교체할 수 있습니다.

핵심 계약은 raw 응답 외에 **어느 범위가 실제로 수집됐는지**를 알려주는 것입니다. 권한 부족, 요청 실패, 누락 날짜를 숨기지 않아야 출력부도 제한을 알고 제안할 수 있습니다.

