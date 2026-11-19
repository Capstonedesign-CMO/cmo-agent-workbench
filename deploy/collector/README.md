# NAVER 수집 서버 · 고정 IPv4

현재 워크벤치와 같은 저장소의 별도 서버 실행 방식이다. 네이버 조회 API 수집 → 기존 전처리 → `/products/{id}/context`를 제공한다. VM의 실제 외부 IPv4가 고정돼 있어야 커머스 API의 IP 등록을 유지할 수 있다. Cloudflare Workers의 배포 위치를 고정하는 것만으로 외부 IPv4가 고정되지는 않는다.

## 무료 서버 선택

Oracle Cloud **Always Free에 해당하는 VM**을 우선 사용한다. 국내 홈 리전은 서울을 우선 확인한다. 실제 계정 가입·본인 확인은 계정 소유자가 진행한다. 홈 리전과 무료 자원 가용 여부는 가입 전에 확인한다.

- 콘솔에서 Always Free 대상 표시와 비용 예상치를 확인한 뒤 Ubuntu VM을 만든다. 예: 무료 범위 내 A1의 소형 구성 또는 E2 Micro. 단순히 체험 크레딧으로 무료인 유료 VM을 선택하지 않는다.
- A1 무료 허용량은 현재 공식 문서상 월 1,500 OCPU 시간·9,000 GB 시간이다. 다른 VM을 이미 쓰고 있다면 합산량을 확인한다.
- 공용 서브넷, Internet Gateway와 기본 외부 경로를 설정한다. VM의 private IPv4에 **Reserved Public IPv4**를 연결하고, 무료 한도·공인 IP 비용 표시를 콘솔에서 확인한다. Reserved IP는 VM 삭제 후에도 별도로 관리된다.
- SSH 22번은 필요한 접속 IP로 제한한다. 이 구성은 API 8088번을 인터넷에 공개하지 않는다.
- 무료 자원은 용량 부족으로 생성하지 못할 수 있고, 유휴 VM은 회수될 수 있다. 무료이면서 운영 중단이 절대 없는 조건은 보장할 수 없다. 유료 전환이나 유료 VM 생성은 이 구성에 포함하지 않는다.

공식 조건: [Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm), [공인 IP 관리](https://docs.oracle.com/en-us/iaas/Content/Network/Tasks/managingpublicIPs.htm), [가입 FAQ](https://www.oracle.com/kr/cloud/free/faq/).

## VM 설치

일반 패키지 설치에는 마케팅 지표 정의와 실행 기록 SQL도 함께 포함된다. 소스 실행에서는 저장소의 원본 정의를 사용하고, 설치 후에는 패키지에 포함된 정의를 사용한다. 배포 전에는 wheel을 만든 뒤 `scripts/check_installed_package.py <wheel 경로>`로 저장소 밖의 설치 환경에서 설정 파일 읽기, 수집 서버 health, `init-env` 실행을 확인할 수 있다.

Docker Engine와 Compose 플러그인을 Ubuntu에 설치한다. 설치는 [Docker 공식 문서](https://docs.docker.com/engine/install/ubuntu/)를 따른다. 저장소를 VM에 가져온 뒤 저장소 루트에서 실행한다.

```sh
python3 -m venv .venv
.venv/bin/pip install '.[collector]'
.venv/bin/python -m cmo_context.collector.cli init-env
```

`deploy/collector/.env`가 생성된다. 파일 권한은 600이며 내부 서버 토큰은 자동 생성된다. 파일을 편집해 팀원에게 받은 키를 입력한다. 비밀키는 GitHub·워크벤치 입력·채팅으로 공유하지 않는다. Docker Compose가 `$`를 치환하지 않도록 시크릿의 **작은따옴표를 유지**한다.

```sh
docker compose -f deploy/collector/compose.yaml build
docker compose -f deploy/collector/compose.yaml run --rm collector python -m cmo_context.collector.cli doctor
docker compose -f deploy/collector/compose.yaml run --rm collector python -m cmo_context.collector.cli egress
```

`egress`에서 출력한 **outbound_ipv4**가 Reserved IP와 같은지 확인한다. 그 IP를 커머스 API센터의 허용 IP에 등록하고 `.env`의 `CMO_EXPECTED_IPV4`에도 저장한다. 수집 전에 실제 IP를 확인해 다르면 중단한다. 커머스 토큰 발급과 상품·주문 조회를 모두 같은 서버에서 수행한다.

```sh
docker compose -f deploy/collector/compose.yaml up -d
docker compose -f deploy/collector/compose.yaml ps
```

백그라운드로 실행되고 재시작 후 자동 실행된다. 원자료·Context·수집 기록은 Docker의 `collector-data` 볼륨에 유지된다. `down -v`는 저장 자료를 지우므로 사용하지 않는다. 장기적으로 볼륨 백업과 보존 기간을 정해야 한다. 현재 수집본은 덮어쓰지 않아 디스크 사용량이 누적된다.

## 팀원에게 확인할 사항

| 값 | 설정 변수 | 확인 |
| --- | --- | --- |
| 애플리케이션 ID | `CMO_COMMERCE_CLIENT_ID` | 아임우드 앱인지 |
| 애플리케이션 시크릿 | `CMO_COMMERCE_CLIENT_SECRET` | bcrypt 형식의 시크릿 그대로 |
| API License | `CMO_SEARCHAD_LICENSE` | API 이용 권한이 있는 키 |
| Secret Key | `CMO_SEARCHAD_SECRET` | 발급 문자열 그대로, Base64 디코딩하지 않음 |
| Customer ID | `CMO_SEARCHAD_CUSTOMER_ID` | 해당 광고주 번호, 로그인 ID 아님 |

추가로 **커머스 앱 유형(SELF/SELLER)**, 상품·주문 API 그룹 권한, 허용 IP 변경 권한을 확인한다. 판매자 본인 앱은 SELF를 사용한다. 솔루션 앱의 SELLER 인증이라면 판매자 `account_id`도 필요하다. 키 5개만으로 모든 앱 유형을 연결할 수 있다고 가정하지 않는다.

검색광고 API에도 커머스와 동일한 IP 등록이 필수라고 가정하지 않는다. 검색광고는 별도 키·광고주 권한과 요청 서명으로 연결한다.

## 연결 확인과 수집

초기 접근은 SSH 터널로 한다. 맥에서 VM으로 연결한다.

```sh
ssh -N -L 8088:127.0.0.1:8088 ubuntu@VM_RESERVED_IP
```

맥의 `http://localhost:8088/docs`에서 Swagger를 열고 **Authorize**에 `.env`의 `CMO_API_TOKEN`을 입력한다. 이 내부 접속 토큰은 NAVER 키와 다르다. 터널을 닫아도 VM 서버는 계속 실행된다.

1. `GET /status`: 키 설정 여부·자료 존재 여부 확인. 실제 키는 반환하지 않는다.
2. `POST /connections/check`: 커머스 상품 1건 조회와 검색광고 캠페인 조회로 실제 인증 확인. 아직 주문 API 권한·전체 수집 성공을 보장하는 결과는 아니다.
3. `POST /collections`: `{"start":"2026-08-10","end":"2026-10-05"}`처럼 **한국 시간 기준 어제까지**의 날짜를 지정. 최근/이전 28일 비교에는 최소 56일이 필요하다. 요청 기간의 데이터 제공 여부는 실제 계정/API 응답으로 확인한다.
4. 반환된 `job_id`로 `GET /collections/{job_id}`에서 완료·실패 확인. 동시에 하나만 수집한다.
5. `GET /products` → `POST /products/{product_id}/context`: 기존 출력부가 받는 규격으로 자료 조회. POST에는 기존 `ContextRequest`의 판매자 조건·과거 사례를 전달할 수 있다.
6. `GET /products/{product_id}/observations?from=...&to=...`: 실행 이후 기간의 지표 조회. 실제 실행 ID와 연결하는 업무는 기존 출력부에서 수행한다.

응답 규격은 [수집 서버 OpenAPI](../../docs/naver-collector.openapi.json)에 저장했다. `/products/{id}/context`에는 기존 상품·분석·판매자 조건·근거·입력 하네스의 스키마가 포함되어 있다.

수집 시 상품 목록·상세 HTML, 결제일 기준 주문 전체 페이지, 광고 목록·일별 노출·클릭·비용·구매 전환 자료를 저장한다. 주문에서 구매자 이름·연락처·주소는 저장하지 않는다. 상세 HTML 전처리는 기존 파서를 그대로 사용한다. 이미지 OCR을 이 VM에서 추가 실행하지는 않는다.

커머스 수집이나 전체 자료 검증이 실패하면 이전 정상 수집본을 유지한다. 검색광고 키가 없거나 일부 통계가 실패하면 자료 미확보 상태로 기록한다. 누락을 0이나 정상 성과로 만들지 않는다. API의 광고 지표 `salesAmt`는 **광고비**이고, 광고로 집계된 구매 매출액은 `purchaseConvAmt`다.

삭제된 상품을 포함한 과거 주문이 현재 카탈로그와 연결되지 않으면 수집본 검증이 실패한다. 상품명으로 추정해 연결하지 않는다. 실제 응답에서 발생하면 과거 상품 마스터 보관 등 별도 대응이 필요하다.

## 광고와 상품 연결

`deploy/collector/ad-product-links.json`은 처음에는 빈 배열이다. 네이버의 광고 ID와 커머스 원상품 ID를 **팀원이 확인한 연결**로 작성한다.

```json
[
  {
    "ad_id": "확인한_광고ID",
    "product_id": "확인한_원상품ID",
    "valid_from": "2026-08-10",
    "valid_to": "2026-10-05",
    "verification": "verified",
    "evidence": "광고 대상 상품과 적용 기간을 확인한 기록"
  }
]
```

현재 대상만 확인하고 과거 기간을 확인하지 못했다면 `current_only`를 사용한다. 확인하지 않은 날짜까지 `verified`로 기록하지 않는다. 연결이 없으면 상품별 광고 지표는 미확보로 남고 주문·상품 자료는 사용 가능하다.

## 도메인 담당자의 설정 반영

`.env`에서 다음 두 값을 지정하면 워크벤치에 저장된 활성 도메인 정책을 조회한다.

```text
CMO_WORKBENCH_URL='https://cmo-agent-workbench.jip-search.workers.dev'
CMO_WORKBENCH_PASSWORD='기존 워크벤치 접속 코드'
```

새 Context를 만들 때 최대 60초 캐시 후 갱신한다. 정책 버전과 해시는 Context에 포함되고, 이미 저장한 Context는 변경되지 않는다. 동기화 실패 시 몰래 기본값으로 계산하지 않고 실패로 표시한다. 미설정 상태에서는 `config/domain.v1.json`을 사용한다. 정책의 비교 기간이 수집 기간보다 길면 해당 날짜는 누락으로 표시되므로 필요 기간을 다시 수집해야 한다.

## 배포된 워크벤치 연결 · 2026-10-07

현재 Naver Cloud VM에서 NAVER 자료를 읽고, 정리한 상품 Context·마케팅 계산 입력·일별 관측값을 기존 Cloudflare 워크벤치의 D1으로 보낸다. 브라우저는 D1에 공개된 마지막 정상 수집본을 조회한다. 노트북이나 SSH 터널은 필요 없다. NAVER 키·고객 정보·개별 주문 식별값은 Cloudflare로 보내지 않는다.

워크벤치의 **실제 API** 입력과 MVP 상품 현황에 같은 수집본이 반영된다. 목 상품은 별도 탭으로 유지한다. 상품별 광고 지표는 `ad-product-links.json`의 확인된 연결이 있어야 사용할 수 있다.

VM의 Python 설치 경로에서 실행한다. `run.py`는 `.env`를 셸 확장 없이 읽고 현재 소스를 사용한다.

```bash
cd /root/cmo-context-api
.venv/bin/python deploy/collector/run.py doctor
# 마지막 정상 수집본을 다시 공개
.venv/bin/python deploy/collector/run.py publish
# 전날까지 최소 56일 수집 후 공개. 도메인 비교 기간이 길면 범위를 늘린다.
.venv/bin/python deploy/collector/run.py refresh
```

`.env`의 `CMO_WORKBENCH_URL`, `CMO_WORKBENCH_PASSWORD`, `CMO_DATA_DIR`, `CMO_LINKS_PATH`를 해당 배포 환경에 맞춘다. 수집 서버는 기존 워크벤치 로그인으로 인증한다. 업로드는 `POST /collector/snapshots` → 상품별 업로드 → `POST /collector/snapshots/{id}/commit` 순서다. 예상한 모든 상품이 검증된 경우에만 활성 수집본을 바꾼다. 실패하면 기존 공개 자료가 유지된다. 자료와 도메인 기준을 해시로 고정해 같은 스냅샷을 다른 내용으로 덮어쓰지 않는다.

D1에는 `collector_snapshots`(수집본), `collector_products`(상품별 정리 자료), `collector_active`(현재 공개 수집본)를 사용한다. 기존 생성 Context와 실행 기록은 유지한다. `GET /collector/status`, `GET /collector/products`, `POST /collector/products/{id}/context`는 인증 후 사용한다. 일별 관측은 기존 `/products/{id}/observations`에서 읽는다.

### 매일 갱신

`cmo-refresh.timer`는 **매일 한국 시간 06:30**에 `cmo-refresh.service`를 실행한다. 서버가 꺼져 예정 시간을 놓치면 부팅 후 실행한다. 모델 호출은 하지 않는다. 원자료와 수집본은 누적되므로 보존 기간과 용량을 별도로 관리해야 한다.

```bash
install -m 644 deploy/collector/cmo-refresh.service /etc/systemd/system/
install -m 644 deploy/collector/cmo-refresh.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now cmo-refresh.timer
systemctl list-timers cmo-refresh.timer
# 수동 갱신도 같은 서비스를 사용하면 중복 실행되지 않는다.
systemctl start cmo-refresh.service
journalctl -u cmo-refresh.service -n 30 --no-pager
```

이 방식에서는 같은 데이터 디렉터리를 사용하는 HTTP 수집 API 프로세스를 중지한다. 실행 래퍼는 쓰기 작업을 잠금으로 직렬화하고, 예약 서비스의 `--recover-interrupted`는 재부팅 등으로 중단된 이전 작업을 실패 처리한 후 재수집한다. 수집 서버의 8088 포트를 인터넷에 공개하지 않는다.

### Cloudflare 무료 D1 수집본 보관

운영 DB `cmo-workbench`는 현재 게시본, 그 직전 게시본, 현재 조건을 통과할 수 있는 새 업로드를 유지한다. 별도 D1 `cmo-collector-archive`로 이전하는 작업은 `cmo-collector-archive` Worker가 분당 상품 한 건 또는 고객 구매 배치 한 건씩 실행한다. 대상은 활성 수집본보다 오래됐고 직전 게시본도 아닌 수집본이다. 압축 데이터의 재조회와 SHA-256 및 원본 내용 대조가 모두 성공한 뒤에만 운영 DB의 해당 복사본을 제거한다. 원본 메타데이터와 Context·생성·적용·클릭 기록은 보존하며, 작업 실패나 보관 DB 용량 부족 시 운영 DB 원본을 유지한다.

초기 연결 순서는 보관 DB에 `deploy/cloudflare/collector-archive.sql` 적용 → 내부 API에 `COLLECTOR_ARCHIVE` D1 바인딩 추가 후 배포 → `wrangler.collector-archive.example.jsonc`를 실제 두 D1 식별값으로 복사해 보관 Worker 배포다. 보관 Worker에는 공개 URL이 없다. 기존 Context의 `/harness/source`는 해당 수집본의 운영 자료가 옮겨진 경우 보관 DB에서 같은 자료를 읽는다. 새 수집본의 업로드와 완전성 검사는 지금과 같은 수집 API를 사용하므로 수집 서버 배치를 바꾸지 않아도 된다.

용량 복구 뒤에는 `GET /collector/status`의 `active.end`가 전날까지 갱신되고 예상 상품 수를 포함하는지 확인한다. 수집기는 마지막 정상본을 유지하므로 `active.end`가 늦으면 `journalctl -u cmo-refresh.service`에서 수집·업로드·게시 중 어디까지 끝났는지 확인한다. 보관 Worker의 트리거 실패와 두 D1 용량도 함께 확인한다. R2 구독 또는 Workers Paid 전환은 필요 없다.

완전히 이전한 과거 수집본을 파일로 복구하려면 보관 D1의 `collector_archive` 테이블만 SQL로 내보내고, 격리한 로컬 SQLite에 불러온다. `node scripts/restore_collector_archive.mjs <archive.sqlite> <sync_id> <새 출력 폴더>`로 복구한다. 매니페스트의 상품과 고객 배치 전부를 SHA-256과 대조한 뒤 기존 수집기 내보내기 형식으로 저장한다. 일부 자료만 있는 수집본은 검증에서 실패하며, 이 명령은 운영 수집본을 교체하지 않는다.

## 공식 API 근거와 범위

- [커머스 인증](https://apicenter.commerce.naver.com/docs/auth): bcrypt 서명, OAuth 토큰, `401/GW.AUTHN` 재발급.
- [상품 검색](https://apicenter.commerce.naver.com/docs/commerce-api/current/search-product), [상품 상세](https://apicenter.commerce.naver.com/docs/commerce-api/current/read-origin-product-product).
- [조건형 주문 조회](https://apicenter.commerce.naver.com/docs/commerce-api/current/seller-get-product-orders-with-conditions-pay-order-seller): `PAYED_DATETIME`, `quantityClaimCompatibility`, 전체 페이지 수집.
- [커머스 허용 IP FAQ](https://github.com/commerce-api-naver/commerce-api/discussions/2291): 실제 외부 IPv4 등록.
- [검색광고 API](https://naver.github.io/searchad-apidoc/), [공식 서명 예제](https://github.com/naver/searchad-apidoc/blob/master/python-sample/examples/signaturehelper.py).

제품 정보·주문·광고 성과를 **조회**하는 서버다. 상품 수정·가격 수정·광고 입찰 변경은 허용하지 않는다. 현재는 한 스토어의 자격 증명을 서버 환경변수로 관리하며, 여러 판매자 가입·판매자별 키 암호화 저장은 별도 확장 범위다.

## 검증 상태 · 2026-10-07

- 합성 HTTP 응답으로 인증 서명·토큰 갱신·제한된 재시도·허용 경로·IPv4 확인·전체 페이지 수집·고객 정보 제거·수집 실패 시 기존 자료 유지·Context API·저장을 검증했다. 수집 서버 테스트 14개, 전체 Python 테스트 134개 통과.
- 기존 Cloudflare 테스트 37개 통과. 배포된 워크벤치의 활성 정책 `workbench-r3`를 실제로 조회하고 Python 정책 규격으로 검증했다.
- Docker Compose 설정 검증 완료. 로컬 Docker daemon이 실행 중이지 않아 이미지 빌드와 컨테이너 기동은 아직 검증하지 않았다.
- 고정 IP VM의 커머스 인증·상품 조회·검색광고 캠페인 조회를 확인했다. 2026-08-12~2026-10-06 수집은 510개 파일, 경고 없이 완료했다. 상품 52개를 D1에 공개하고 실제 Context·일별 관측·프롬프트 미리보기를 확인했다.
- 실제 광고·상품 매핑은 아직 비어 있어 상품별 광고 지표는 미확보 상태다. 수집 기간 밖 과거 주문 변경 추적, 증분 수집, 수집 실패 알림 화면은 별도 작업이다.

## 가명 고객 구매 이력

고객 연결은 선택 기능이다. `CMO_CUSTOMER_HMAC_KEY`를 수집 서버에만 설정하면 고객 번호를 가명 처리하고 수량·금액을 상품·결제 주문과 연결한다. 고객 묶음을 모두 게시한 후 활성 수집본을 전환한다. 기존 키와 내부 토큰은 유지하고 고객 비밀키를 매일 변경하지 않는다. 상세 규격·집계 범위·보존 상태는 [고객 구매 이력](../../docs/customer-purchases.md)을 참고한다. 워크벤치의 ‘고객 구매 이력’에서 전체 가게 또는 상품별로 확인한다.

### 수집 기간과 비교 기간 분리

`CMO_HISTORY_DAYS`는 새벽 갱신의 전체 수집 기간입니다(기본 56일, 최대 `CMO_MAX_DAYS`). 아임우드의 장기 구매 사례 점검에는 `CMO_HISTORY_DAYS='180'`을 설정할 수 있습니다. 실제 조회 기간은 이 값과 `2 × comparison_days`, `2 × short_days` 중 가장 긴 값입니다. 최근 비교 기간은 워크벤치의 도메인 기준 그대로 유지합니다.

주문은 결제일 기준 하루씩 페이지 끝까지, 광고 통계는 최대 7일씩 나누어 조회합니다. 조회·전처리·전체 상품/고객 배치 검증 및 업로드가 완료된 수집본만 공개합니다. 실패한 수집본은 기존 공개본을 대체하지 않습니다. 장기 범위의 주문과 고객 연결은 원자료 DB에 저장하고, 모델에는 계산된 지표와 구매 조합·패턴 요약만 보냅니다. 수집 기간이 늘어도 전체 방문수·장바구니 등 미수집 항목을 0으로 채우지 않습니다.

현재 갱신은 전체 기간을 다시 수집하므로 180일로 늘리면 호출 수와 실행 시간이 증가합니다. 소규모 스토어의 첫 장기 수집은 이 방식으로 검증하되, 대규모 운영 확장 시에는 변경 주문 조회·기존 자료 병합 방식으로 전환해야 합니다. 실제 API 조회 범위와 수집 완료 날짜를 검증하기 전에는 장기 수집 완료로 표시하지 않습니다. 광고 소재의 과거 상품 연결 여부가 확인되지 않은 날짜는 연결 미확인으로 남깁니다.

참조: [네이버 주문 조회 사용 지침](https://github.com/commerce-api-naver/commerce-api/discussions/1875), [검색광고 통계 조회 범위](https://github.com/naver/searchad-apidoc/wiki/FAQ-stat).

### 확장 수집과 판단 입력 v2 (2026-10-27 로컬 구현)

단일 기준은 [판단 입력 명세](../../docs/decision-context/spec.html)와 런타임 `DecisionInput`입니다. 이전 handoff v1은 대체되었습니다. 주문 유입·클레임 사유/상태·할인·옵션·배송·선물/멤버십, 현재 혜택과 광고 설정, 키워드 성과·검색어·제외 검색어·키워드 도구·입찰 추정·기기/요일/시간/지역 성과·상품/고객 문의·추천/제한 태그·정산을 19개 영역으로 연결합니다.

`CMO_COLLECT_EXTENDED_SOURCES=true`, `CMO_EXTENDED_AD_STATS=true`가 기본입니다. 추가 조회가 많으므로 첫 운영 검증은 1일 범위로 수행한 뒤 수집 기간을 늘립니다. 확장 API 실패는 manifest의 `source_attempts`와 `collection_warnings`에 남기고 정상 기본 수집을 버리지 않습니다. 광고 확장 통계의 HTTP 400은 기본 5개 필드로 재조회하며 추가 지표를 0으로 만들지 않습니다. 보고서 생성은 최대 `CMO_REPORT_POLL_ATTEMPTS`회(기본 3회), 간격 `CMO_REPORT_POLL_INTERVAL`초(기본 1초)로 확인하고 아직 생성 중이면 pending으로 남깁니다.

수집기 패키지와 워크벤치의 계약 검증기를 함께 갱신해야 합니다. `scripts/build_cloudflare.py` 및 `deploy/cloudflare/build-validators.mjs`가 새 계약을 반영합니다. 이 변경 자체로 서버에 배포하거나 과거 자료를 재수집하지는 않습니다. 과거 주문에서 버린 필드는 저장 파일만 다시 읽어 복원할 수 없습니다. 각 API의 실제 권한·제공 기간·열 형식은 계정에서 별도로 확인해야 합니다.

로컬/수집기 API의 `GET /products/{product_id}/decision-context`는 S2 `fact_pack`, 검증된 기간의 `forecast`, 19개 `source_availability`를 반환합니다. 예측 등록이 없으면 명시적으로 unavailable입니다. `GET /input/decision-context-schema`로 실제 DTO의 스키마를 확인합니다. 문의·정산의 내부 연결 ID는 모델 입력에서 제거합니다. 정산 혜택 금액을 리뷰 수로 환산하지 않습니다. 헤더 없는 검색어 보고서는 원형을 보존하고 열 정의를 확인하기 전에는 지표로 추정하지 않습니다.
