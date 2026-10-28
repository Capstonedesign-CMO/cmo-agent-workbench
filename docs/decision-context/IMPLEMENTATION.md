# 확장 판단 입력 구현 인계 — 2026-10-27

## 하나의 현재 기준

- `spec.html`: 19개 영역 전체 설명, 필드, 기간/단위/예외, 액션 담당자 역할.
- `schema.json`: `DecisionInput`에서 생성한 `cmo.decision-context.v2`.
- `example.fixture.json`: 저장소의 합성 demo fixture에서 실제 로직을 실행해 만든 입력 예시. 운영 데이터 확보·성능 결과가 아니다.
- `source-api-reference.json`: NAVER 공식 API 경로·요청 정의 참고.
- `active.json`: 현재 명세 식별자. 과거 output handoff v1은 현행 규격이 아니다.

재생성: `PYTHONDONTWRITEBYTECODE=1 .venv/bin/python scripts/export_decision_input_spec.py`.

## 연결된 범위

1. 주문 응답 보존: 유입, 취소/반품/교환 사유와 상태, 할인 구성, 옵션, 배송 일정, 선물/멤버십.
2. 상품 현재 혜택·배송 설정과 캠페인/그룹 설정, 타기팅.
3. 키워드 목록/성과, 검색어 보고서 3종, 제외 검색어, 키워드 도구, 순위별 입찰 추정.
4. avgRnk/전체 전환/전체 전환액, 기기·요일·시간·지역 분할.
5. 상품 Q&A/고객 문의, 추천·제한 태그, 건별 정산.
6. 상품·기간 연결, 데이터 상태와 출처 → Context.analysis.source_details → pre-Jev DecisionInput.
7. 기존 프롬프트도 확장 자료를 전달한다. JS/Python 모두 문의 지시문·그룹 귀속·현재/과거·정산/리뷰 오해 방지 지침을 적용한다.
8. Cloudflare 수집본 검증·저장·Context 조회·생성 요청이 확장 필드를 유지한다. 과거 Context에 신규 null 필드를 주입해 불변 입력을 변경하지 않는다.
9. 출판용 export ID에 projection 버전을 포함해 동일 원형의 이전 export와 충돌을 방지한다.

## 주요 코드

- `collector/extended.py`: 전체 추가 API 호출, 페이지 처리, 실패 기록, 비동기 보고서/다운로드.
- `collector/capture.py`, `collector/clients.py`, `collector/settings.py`: 주문 보존, 조회 허용 경로, 설정.
- `source_details.py`, `source_enrichment.py`: 상품별 관측 정규화, 19개 수집 상태, 옵션 일치/배송 일정/할인 범위.
- `adapters.py`, `models.py`, `service.py`, `decision_input.py`: 보존 → Context → 단일 판단 입력.
- `api.py`, `collector/api.py`: 판단 입력/스키마 API.
- `prompts.py`, `deploy/cloudflare/core.mjs`: 실제 생성 입력과 해석 제약.
- `collector/publish.py`, `scripts/build_cloudflare.py`: 불변 export, 확장 계약 빌드.
- `scripts/export_teammate_api.py`: 팀원용 비식별 API 파일에도 동일 확장 수집 반영.

위의 패키지 상대경로는 `src/cmo_context/` 기준이다.

## 검증 완료

- Python 관련 회귀 114개 통과: source_details, collector, context, adapters, generations, prompt_references.
- JS 관련 회귀 14개 통과: collector-sync, cmo-strategy.
- 생성된 JS 런타임 validator가 전체 fixture 입력을 수락하고 필수 영역 누락을 거부함.
- 읽기 범위 밖 상품/광고 변경 API는 계속 차단. 추가 POST는 입찰 추정과 보고서 작업 생성뿐.
- 실제 NAVER 계정 호출·배포·유료 모델 호출은 이번 작업에서 하지 않음.

## 운영에서 남은 확인

- 수집기와 워크벤치 동시 배포 후 1일 범위로 각 API 권한·응답·기간·상태를 검증하고 필요한 과거 기간 재수집.
- 헤더 없는 보고서는 열의 공식 순서/버전을 확인해 positional parser를 연결해야 정량 지표에 쓸 수 있다. 현재 전체 행 보존 + 미해석 표시이며 숫자 의미를 추측하지 않는다.
- Prophet 결과는 상품·스냅샷·기간·학습 종료일이 맞는 record를 연결해야 available이 된다. 새 Prophet 학습/자동 결과 등록은 이 변경에 포함되지 않는다.
- 액션 분류 질문/선택지/근거·예외·충돌 정책은 담당자가 이 입력 위에서 정의한다. 데이터가 추가됐다고 새 액션이 자동으로 검증된 것은 아니다.
- 정산 benefitSettleAmount와 행 수로 실제 리뷰 수를 복원할 수 없으며 리뷰 원문 API를 새로 확보했다고 표현하면 안 된다.
