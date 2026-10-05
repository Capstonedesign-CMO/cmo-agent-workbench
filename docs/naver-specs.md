# NAVER 공식 명세 확인 기록

확인일: 2026-10-03. 커머스 문서의 current 버전: 2.90.0 (2026-09-29).

## 확인한 엔드포인트

| 공식 API | 사용 범위 |
|---|---|
| [커머스 상품 검색](https://apicenter.commerce.naver.com/docs/commerce-api/current/search-product) `POST /external/v1/products/search` | 원상품·채널상품 ID, 상품 목록, 가격·상태·이미지 |
| [원상품 조회](https://apicenter.commerce.naver.com/docs/commerce-api/current/read-origin-product-product) `GET /external/v2/products/origin-products/{originProductNo}` | `originProduct.detailContent`, 상세 상품 사실 |
| [조건형 주문 조회](https://apicenter.commerce.naver.com/docs/commerce-api/current/seller-get-product-orders-with-conditions-pay-order-seller) `GET /external/v1/pay-order/seller/product-orders` | 결제일 범위의 현재 주문 상태, 페이지별 수집 |
| [주문 상세 조회](https://apicenter.commerce.naver.com/docs/commerce-api/current/seller-get-product-orders-pay-order-seller) `POST /external/v1/pay-order/seller/product-orders/query` | 특정 상품주문들의 최신 조회 값 |
| [SearchAd 소재](https://naver.github.io/searchad-apidoc/#/tags/Ad) `GET /ncc/ads` | `nccAdId`, 광고 소재 목록 |
| [SearchAd 실적](https://naver.github.io/searchad-apidoc/#/tags/Stat) `GET /stats` | 단일 소재의 일별 노출·클릭·비용·구매 전환 |

검색광고 필드는 공식 문서가 사용하는 [소재 Swagger JSON](https://naver.github.io/searchad-apidoc/assets/json/ncc-heroes-ncc.json)과 [실적 Swagger JSON](https://naver.github.io/searchad-apidoc/assets/json/ncc-report.json)에서 확인했습니다. Swagger에 표현된 `/api` 접두사는 문서 경로 표기입니다. 여기서는 실시간 호출 URL을 구성하지 않고 응답 본문을 처리합니다.

## 필드 대응

| 원자료 필드 | CMO 필드 / 처리 |
|---|---|
| `originProductNo` | `product.product_id` |
| `channelProductNo` | `product.channel_product_ids` |
| `productOrder.productId` | 채널상품 ID. 목록의 채널상품 ID에 연결 |
| `productOrder.originalProductId` | 원상품 ID와 교차 확인 |
| `order.paymentDate` | Asia/Seoul 날짜로 변환한 주문 집계 날짜 |
| `productOrder.productOrderId` | 내부 중복 제거. LLM용 응답에서 제외 |
| `initialQuantity` / `remainQuantity` | 최초 / 최신 잔여 주문 수량 |
| `initialPaymentAmount` / `remainPaymentAmount` | 최초 / 최신 잔여 상품주문 결제금액 |
| `originProduct.detailContent` | HTML의 텍스트와 이미지 URL 추출. 스크립트·스타일 제외 |
| `impCnt` | `impressions` |
| `clkCnt` | `clicks` |
| `salesAmt` | `cost`. 공식 정의: 광고비 합계, VAT 포함 |
| `purchaseCcnt` | `purchase_conversions` |
| `purchaseConvAmt` | `purchase_revenue`. 광고로 집계된 구매 전환금액 |
| `cycleBaseTm` | 광고 자료 제공 기준 시각 `available_at`. 조회한 시각과 별도 |

`ccnt`는 전체 전환 수이므로 구매 전환율 계산에 대신 쓰지 않습니다. `purchaseCcnt`가 없으면 구매 전환율을 계산하지 않습니다. 쇼핑 광고의 제목·본문·상품 연결은 광고 유형과 `ad` 내부 형식에 따라 달라지므로 이 프로젝트에서는 공통 필드만으로 연결을 단정하지 않습니다.

## 명세로 확인한 구조와 실제 계정 확인의 구분

목자료는 확인한 응답 envelope·필드에 맞춰 작성했습니다. 실제 계정에서 해당 필드가 모두 반환되는지, 어떤 광고가 어떤 상품에 연결되는지, 제공 가능한 기간은 실제 수집 자료로 확인해야 합니다. 알 수 없는 원자료 필드는 무시하고, 필수 식별값·숫자 형식·서로 충돌하는 자료는 오류로 반환합니다.

현재 지표 정의·조건 기준은 공식 API 기능이 아니라 CMO의 도메인 설정입니다. 성과 평가로 확정될 규칙을 API 제공 기능처럼 표시하지 않습니다.
