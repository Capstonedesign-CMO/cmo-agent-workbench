# 카카오톡 스킬 규격 MVP

## 범위

카카오톡 채널용 Skill v2.0 서버와 같은 응답 JSON을 그리는 로컬 미리보기다. 카카오 클라이언트 검수는 개발 채널과 운영 테스트 계정에서 한다. `/chat-mvp` 웹 UI와 구분해 `/kakao-mvp`로 제공한다.

카드 종류는 `simpleText`, `listCard`, `textCard`, 상품·작업 이미지는 `basicCard`, 외부 이동은 `webLink`를 사용한다. 판매자 모드는 내비게이션 버튼을 카드 안에 배치한다. 출력 1~3개, 세로 카드 버튼 최대 3개, 텍스트 카드 제목·설명 합계 400자 이내 등 응답 제한을 검사한다.

## 실행

```sh
node scripts/preview_chat_mvp.mjs
```

`http://127.0.0.1:8801/kakao-mvp`에서 확인한다. [README의 개발 준비](../README.md#팀-개발-시작)로 만든 합성 자료나 저장 수집본의 Top3·코드 후보를 사용한다. 미리보기 대화 상태는 `var/chat-pilot/kakao-session.json`, 피드백은 `events.json`에 저장한다.

## 아임우드 판매자 파일럿

```sh
CMO_KAKAO_OWNER_MVP=1 CMO_CHAT_PORT=8813 node scripts/preview_chat_mvp.mjs
```

`http://127.0.0.1:8813/kakao-mvp`에서 판매자 화면을 연다. 추천·피드백의 기본 기록 경로는 `var/chat-owner-preview`다. **오늘의 제안**은 기존 Top3를 보여주고, 상품을 고르면 작업 후보를 최대 네 가지 제시한다. 상품 사진, 추천 이유, 작업 순서, 관리자센터 링크를 제공한다. 그림이 있는 작업은 단계별 안내를 함께 보여준다. 저장본이 오래됐거나 적용 조건을 확인하지 못했으면 확인용 카드로 보여준다.

- **확인했어요**는 확인 내용 한 줄을 남긴다. **적용했어요**는 실제 변경과 적용일을 기록한다. **이번엔 안 할게요**는 건너뛴 이유를 남기거나 이유 없이 저장한다.
- 각 작업에서 적용 전에 확인할 지표를 안내한다. **기록·결과**에서는 적용 당일을 제외한 전후 각 7일의 상품 주문 수량을 보여준다. 광고 작업은 상품 연결과 수집 범위가 양쪽에서 확인될 때 광고비·클릭·구매를 비교한다. 소재 개선은 광고 클릭률도 본다. 제외검색어의 검색어별 성과와 상품명의 자연검색 순위는 관리자센터 등에서 직접 확인하며 상품 합계는 참고로 표시한다.
- **홍보글 만들기**에서 상품과 채널을 고르고 **홍보글 작성**을 누르면 완성본을 같은 대화로 받는다. 긴 초안은 **다음 부분**으로 이어진다. 판매자용 작성·검토 API는 정제한 상품명·가격·상세 정보와 채널 지침을 사용하며, 확인된 스마트스토어 주소로 글마다 추적 링크를 발급한다.
- 로컬 미리보기의 홍보 문안과 게시 기록은 별도 인메모리 SQLite에 저장되며 서버를 다시 시작하면 초기화된다. 모델 호출을 대신하는 테스트 문안과 테스트 링크는 실제 홍보에 사용하지 않는다. 게시 기록과 클릭 결과를 보는 워크벤치는 기존 로그인으로 보호된다.
- 로컬 `/kakao/preview/pilot-results`의 `served`는 스냅샷·상품·Action별 발급 카드 수다. `responded / served`는 기록을 남긴 카드 비중이고 `applied / apply_eligible`은 적용 가능한 카드 중 실제 적용을 기록한 비중이다. 같은 카드를 다시 열어도 분모에 추가하지 않는다. `observed / applied`는 전후 자료가 갖춰진 적용 건의 비중이다. 전후 차이는 실제 관측값이며 인과 효과는 별도 비교가 필요하다.
- 판매자 채널 연결 시 `KAKAO_OWNER_MVP=1`을 설정하고 판매자 권한을 확인한다. `DB`는 수집본 조회에 사용한다. `PILOT_DB`는 별도 기록 저장소로 연결하고 `chat-pilot.sql`, `kakao-pilot.sql`을 적용한다. 개발 채널과 로컬 미리보기의 기록은 판매자 평가에 합산하지 않는다.

## 카카오에서 구현할 대화

1. 시작/웰컴 → 오늘의 제안 바로가기.
2. `listCard`에서 상품 선택 → 목록에서 Action 후보 최대 4개 선택.
3. `textCard`에서 근거·작업 순서 확인, 관리자센터 첫 화면 이동.
4. 적용/보류/의견 버튼 → 이유·내용을 텍스트로 입력.
5. 적용일은 오늘/어제 버튼 또는 YYYY-MM-DD 입력. 재확인일은 3/7/14일 뒤 버튼 또는 날짜 입력.
6. 최종 내용·날짜를 보여준 뒤 `확인하고 저장`을 눌렀을 때만 기록.
7. 진행 중/결과 확인 메뉴에서 재조회. 확인일·새 수집본·상품 자료가 충족돼야 결과 비교.
8. 홍보글은 상품 → 채널 → 작성 요청 → 대기 안내 → 완성본 자동 전달 순서로 표시한다.

스킬은 사전 계산한 추천을 조회하고 피드백을 기록한다. 홍보글은 Cloudflare Queue에서 작성한 뒤 해당 요청의 Callback URL로 전송한다. 같은 버튼 재전송과 큐 재전달은 작업 ID로 중복 생성을 막는다. 정기 선발송은 별도 Event API 연결이 필요하다.

### 초안 자동 전달

- 관리자센터에서 스킬이 연결된 폴백 블록의 더보기 → Callback 설정을 켜고 대기 메시지를 입력한 뒤 봇을 배포한다.
- 서버는 유효한 카카오 Callback URL이 있는 작성 요청에 `useCallback=true`를 반환한다. 큐에는 작업 ID와 일회성 전달 URL을 넣고, 완성되면 한 번 전송한다.
- Callback URL은 5분간 유효하다. 서버는 봇 ID와 HTTPS 카카오 호스트, 유효 시간을 검사하며 URL을 DB나 로그에 저장하지 않는다.
- 관리자센터 봇테스트의 Callback 토큰은 전달에 사용할 수 있어야 하는 운영 토큰과 다르다. 자동 수신 검수는 카카오톡 운영 테스트 계정에서 진행한다.
- 작성은 `gpt-5-mini`, 사실·채널 적합성 검토는 `gpt-6.1-sol`을 사용한다. 로컬 미리보기는 mock 문안을 즉시 표시한다.

### 새 환경 DB 초기화

`deploy/cloudflare`에서 예시 설정을 복사하고 각자 사용할 DB·서비스 이름을 채운 뒤 실행한다.

```sh
cp wrangler.kakao-pilot.example.jsonc wrangler.kakao-pilot.jsonc
node node_modules/wrangler/bin/wrangler.js d1 execute PILOT_DB --local --config wrangler.kakao-pilot.jsonc --file chat-pilot.sql
node node_modules/wrangler/bin/wrangler.js d1 execute PILOT_DB --local --config wrangler.kakao-pilot.jsonc --file kakao-pilot.sql
```

운영 배포 시에는 대상 DB를 확인하고 `--local`을 `--remote`로 바꾼다. 수집 DB의 기존 마이그레이션과 `mvp-v2-forecast.sql`도 적용해야 추천을 읽을 수 있다. 큐·서비스 바인딩·Secrets는 아래 연결 순서에 따라 설정한다.

## 채널·봇이 생기면 연결할 순서

### 개발 채널에서 연결만 확인

전용 Worker에 `KAKAO_CONNECTION_CHECK=1`, `KAKAO_BOT_ID`, `KAKAO_SKILL_TOKEN`을 설정한다. 이 테스트는 DB 연결 없이 지정한 봇 ID와 인증 헤더를 확인하고 `크모 스킬 연결이 확인됐어요.`만 응답한다.

챗봇 관리자센터의 스킬 URL과 Test URL에 같은 HTTPS 주소를 등록하고, 헤더값과 테스트 헤더값에 `X-CMO-Kakao-Token`을 각각 넣는다. `연결 확인` 테스트 블록을 스킬 데이터 응답으로 저장하고 개발 채널에서 호출한다. 판매자 파일럿으로 전환할 때는 `KAKAO_CONNECTION_CHECK`를 제거하고 판매자 해시와 DB를 연결한다.

### 판매자 파일럿 연결

1. 카카오톡 채널과 챗봇 관리자센터의 봇을 만들고 개발 채널을 연결한다.
2. `wrangler.kakao-pilot.example.jsonc`를 환경별 설정으로 복사한다. 실제 DB 식별자·토큰은 커밋하지 않는다.
3. 기록용 `PILOT_DB`에 `chat-pilot.sql`, `kakao-pilot.sql`을 적용한다. 운영 전용 `cmo-kakao-content` 큐를 만들고 동일 Worker를 생산자와 소비자로 연결한다. `CONTENT_API` 서비스 바인딩은 비공개 워크벤치 API Worker를 지정한다. GPT 근거 선택과 홍보글 작성에는 그 Worker의 기존 OpenAI·추적 설정을 재사용한다.
   카카오에서 요청한 홍보 초안의 사실·채널 적합성 검토는 OpenAI의 `gpt-6.1-sol`을 사용한다. 검토 입력에는 작성한 초안과 확인된 상품 정보가 들어간다.
4. Worker Secrets에 `KAKAO_SKILL_TOKEN`(충분히 긴 난수), `KAKAO_BOT_ID`, `KAKAO_PILOT_USER_HASH`를 등록한다. 마지막 값은 허용할 한 판매자의 `SHA256(botId + '\n' + botUserKey)`다. 임의 이용자에게 스토어 자료를 보여주지 않는다.
5. 운영 Worker의 HTTPS `/kakao/skill`을 스킬 URL에 등록한다. 운영 URL과 개발 Test URL의 사용자 정의 헤더에는 각 Worker에 등록한 `X-CMO-Kakao-Token`을 넣는다.
6. 웰컴·오늘의 제안·진행 중·결과 확인·홍보글 준비 블록을 만들고 공통 스킬 응답을 사용한다. 상품명·작업명·이유·날짜 등 동적인 메시지가 같은 서버로 가도록 폴백 블록에도 공통 스킬을 연결한다. 개발 채널에서 동적 버튼·바로가기의 `clientExtra` 전달을 검수한다.
7. 운영 채널에서 아임우드 사장님이 **판매자 연결 확인**을 입력한다. 이미 알고 있는 사장님 연락 경로에서 코드를 받아 해당 값을 `KAKAO_PILOT_USER_HASH` Secret에 저장한다. 운영 계정 등록 전에는 가게 자료 조회나 모델 호출이 일어나지 않는다. 코드만 입력해도 권한이 생기지는 않는다.
8. 실제 카카오 클라이언트에서 카드·버튼·자유 입력·저장·재시도를 확인하고 봇을 배포한다.

운영 채팅 화면을 미리 점검할 팀 계정은 **테스트 연결 확인**을 입력하고 받은 코드로 `KAKAO_PILOT_TEST_USER_HASH`에 등록할 수 있다. 테스트 계정의 작업·적용 기록은 별도의 스토어 기록 범위를 사용한다.

웹 게이트웨이는 일반 브라우저 세션을 요구하므로 카카오의 스킬 요청을 기존 로그인 페이지로 보내지 않는다. 전용 Worker가 스킬 헤더·봇 ID·판매자 바인딩을 검사한다. 한 판매자 파일럿용이며 다중 스토어 권한 관리와 별도다.

### 개발 채널 의사결정·GPT 시험

- 개발 Worker는 `KAKAO_DEV_PILOT=1`과 개발 전용 `DEV_DB`만 사용한다. 운영 `DB`가 함께 설정되면 요청을 거절한다. `chat-pilot.sql`과 `kakao-pilot.sql`을 개발 DB에 적용한다.
- 개발 스킬의 **Test URL**과 테스트 헤더에 개발 Worker의 HTTPS 주소 및 `X-CMO-Kakao-Token`을 설정한다. 개발용 웰컴과 폴백 블록에서 같은 스킬 데이터 응답을 사용한다. 운영 배포 전에 별도 운영 스킬 URL과 판매자 바인딩을 준비한다.
- 추천은 합성 상품·주문·광고로 기존 의사결정 엔진을 돌린다. 실제 적용·보류 버튼 흐름은 개발 DB에 저장되며 개발 사용자별 기록을 표시한다.
- 개발 Worker에 `KAKAO_DEV_OWNER_MVP=1`, `KAKAO_DEV_CONTENT_SAMPLE=1`과 별도 개발 큐를 지정한다. 개발용 GPT로 가상 상품 문안을 작성하고 채팅 안에서 확인한다. 개발용 문안에는 실제 상품 추적 주소가 없다.
- 일반 질문에는 GPT가 관련 근거 ID를 고른다. 숫자와 문구는 서버에 저장된 근거로 응답한다. 먼저 접수한 뒤 **답변 확인**으로 읽는다. 운영 수집본 대신 합성 자료를 사용하며, 문의에는 테스트 내용만 입력한다.
- `OPENAI_API_KEY`는 개발 Worker의 Secret으로 설정한다. 하루 호출 횟수 제한은 없다. 같은 사용자·스냅샷·상품 선택·질문은 이전 답변을 재사용한다. GPT는 사용자당 1건, 개발 채널 전체에서 동시에 최대 3건을 처리한다.
- 인사와 주문·광고 수치 조회는 즉시 응답한다. 복합 질문에는 상품별로 묶은 근거를 보내며 요청 본문을 16 KiB 이내로 제한한다. 모델은 근거 번호만 고르고 출력은 300토큰까지 허용한다. 실패 시 사용자가 질문을 다시 보낼 수 있다.

## 기록·동시성

작성 중 대화는 판매자별 서버 세션에 저장하며 20분 뒤 만료한다. 최종 확인 토큰으로 중복 저장을 막고, 같은 스킬 버튼 재전송에는 이미 처리한 응답을 사용한다. D1 batch 안에서 세션 버전 조건과 이벤트 저장·버전 증가를 함께 처리해 동시 요청이 이전 상태를 덮어쓰지 않게 한다. 실 스토어 변경은 없다.

## 운영 전 추가 확인

- 스킬 응답 5초 제한: 로컬 실행 시간과 실제 배포 환경의 DB·네트워크 지연을 각각 확인.
- 정기 갱신: 수집 → 예측 계산 → 추천 저장 → 조회 시각·자료 종료일 표시.
- 먼저 보내는 알림: Event API의 비즈 인증 채널·앱 연결, 채널 친구 관계, 메시지 설정·발송 비용 및 발송 성공 조회를 별도 검토.
- 실제 카카오 UI와 미리보기의 글자 줄바꿈·버튼 표시 차이 확인.
- 판매자 웹 접근과 가게 데이터 최신 상태 확인. 실제 게시로 클릭 집계 및 추천 작업의 후속 지표 검증.

## 공식 근거

- [카카오 스킬 요청·응답 JSON](https://kakaobusiness.gitbook.io/main/tool/chatbot/skill_guide/answer_json_format): 스킬 v2.0, 카드·버튼·clientExtra·바로가기 규격.
- [스킬 만들기](https://kakaobusiness.gitbook.io/main/tool/chatbot/skill_guide/make_skill): POST JSON, 공중망 서버, 사용자 정의 헤더, 5초 이내 응답.
- [콜백 개발 가이드](https://kakaobusiness.gitbook.io/main/tool/chatbot/skill_guide/ai_chatbot_callback_guide): 블록 Callback 활성화, 일회성 응답 전달과 5분 유효 시간.
- [Event API](https://kakaobusiness.gitbook.io/main/tool/chatbot/main_notions/event-api): 정기 선발송을 일반 챗봇 응답과 분리할 근거.
