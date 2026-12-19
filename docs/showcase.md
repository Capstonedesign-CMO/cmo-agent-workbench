# 크모 발표 시연 사이트

- 진입 주소: https://cmo-showcase.jip-search.workers.dev/
- 사용설명 영상: https://cmo-showcase.jip-search.workers.dev/guide/
- 별도 Worker: `cmo-showcase` / `deploy/cloudflare/wrangler.showcase.jsonc`
- 첫 화면부터 상품 현황과 추천 작업을 표시하며 접속 코드를 요구하지 않는다.
- 화면과 외부 주소에서 MVP·워크벤치 표기를 제거했다. 기존 화면 및 배포는 수정하지 않았다.
- 데이터와 추천 엔진은 기존 내부 서비스에 연결한다. 독립된 진입 화면·배포이며, 데이터베이스나 추천 엔진을 복제한 서비스는 아니다.

## 공개 범위

2026-12-10 사용자가 실제 상품명·사진·가격·주문 수량·결제금액·광고비·추천 작업을 코드 없이 제공하는 범위를 명시적으로 승인했다.

허용 경로는 홈·정적 파일·`/api/overview`·`/api/compare`뿐이다. 관리자, 워크벤치, 챗봇 기록, 상품 수정 API는 연결하지 않는다. 내부 인증 키는 Worker secret에만 보관한다. 검색 엔진 색인은 차단한다.

비교 요청은 현재 상위 상품과 Jev/GPT만 허용한다. 기존 추천 서비스의 동일 입력 캐시와 일별 최대 30회 예약 제한을 사용하며, 스토어 상품을 직접 변경하지 않는다.

## 수정·검증·배포

시연 전용 정적 파일: `deploy/cloudflare/showcase-public/`. 기존 화면과 별도 사본이므로 여기에 한 수정은 워크벤치에 영향을 주지 않는다.

```sh
cd deploy/cloudflare
node --test tests/showcase.test.mjs
wrangler deploy --config wrangler.showcase.jsonc
```

`MVP_V2_SERVICE_KEY`는 기존 내부 서비스와 동일한 키를 별도 Worker secret으로 설정한다. 키 파일을 정적 파일 디렉터리에 복사하거나 저장소에 추가하지 않는다.

발표 전 홈·새로 읽기·상품 선택·추천 결과 로딩을 확인한다. 수집 데이터가 갱신되면 표시 지표와 비교 결과도 달라질 수 있다.

사용설명 페이지는 사장님용 최종 수정본을 1.5배속으로 만든 2분27초 영상을 재생한다. PDF에서는 로컬 `file://` 대신 이 HTTPS 페이지로 연결한다. `/guide/` 아래 명시된 정적 파일만 공개하고, 미디어의 Range 요청을 정적 자산에 전달해 재생·탐색을 지원한다. 추천 API·인증·데이터 범위는 기존과 같다.
