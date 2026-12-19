# 검증과 재현

[프로젝트 소개](../README.md) · [설계](architecture.md) · [개발 과정](development-process.md)

## 1. 자동 검증

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[dev,collector]'
npm ci --prefix deploy/cloudflare

.venv/bin/python scripts/build_catalog_v05.py
.venv/bin/python scripts/build_cloudflare.py
node deploy/cloudflare/build-validators.mjs

.venv/bin/python -m pytest -q
npm test --prefix deploy/cloudflare
node scripts/prepare_demo_workbench.mjs
```

Node.js 22.16 이상과 Python 3.11 이상을 사용한다. Prophet 선택 의존성이 없는 환경에서는 실제 학습 검사 1개를 건너뛴다. 기본 테스트에는 실제 스토어 키·운영 DB·유료 모델 호출이 필요하지 않다.

| 검증 영역 | 확인하는 것 | 테스트 위치 |
|---|---|---|
| 정제·지표 | 상품 연결, 취소·중복, 기간, 분모, 자료 가용성 | [Python tests](../tests/) |
| 추천 | Case, 조건 게이트, 후보 계약, 상품·근거·허용 ID | [Worker tests](../deploy/cloudflare/tests/) |
| 콘텐츠 | 출처·인용·숫자·링크·길이·검토·저장 | [content.test.mjs](../deploy/cloudflare/tests/content.test.mjs) |
| 카카오 | 요청·대화 상태·콜백·중복·일정·판매자 기록 | [kakao-pilot.test.mjs](../deploy/cloudflare/tests/kakao-pilot.test.mjs) |
| 순환 구조 | 합성 실행 → 관측 → 명시적 검토 → 다음 Context | [action-feedback.test.mjs](../deploy/cloudflare/tests/action-feedback.test.mjs) |
| 평가 벡터 | 미평가/0, 관문 실패, 동일 조건 비교, 저장 조회 | [content-evaluation-vector.test.mjs](../deploy/cloudflare/tests/content-evaluation-vector.test.mjs) |
| 공개 시연 | 허용 경로·요청 제한·내부 인증·영상 Range | [showcase.test.mjs](../deploy/cloudflare/tests/showcase.test.mjs) |
| 데이터 구조 | 전체 마이그레이션의 실제 테이블·컬럼·관계 조회 | [api.test.mjs](../deploy/cloudflare/tests/api.test.mjs) |

GitHub Actions의 [CI](../.github/workflows/ci.yml)는 같은 설치·빌드·테스트·데모 준비 절차를 실행한다. 운영 배포와 모델 호출은 수행하지 않는다. workflow 파일의 존재와 원격 CI 실행 성공은 구분한다.

### 제출 정리본의 로컬 실행 결과

| 실행 | 결과 |
|---|---|
| Python | 290 통과, Prophet 선택 의존성 검사 1개 건너뜀 |
| JavaScript | 546 통과 |
| 카탈로그·Worker·validator 빌드 | 통과 |
| 관리 화면 원본·생성 모듈 동기화 | 통과 |
| 합성 데이터 데모 준비 | 5개 상품으로 통과 |
| 문서 | 이미지 6개와 Mermaid 도표 14개 렌더링, 로컬 파일 링크 확인 |

커밋 후보 파일만 추출한 사본에서 Python 3.13.1·Node.js 22.23.1로 실행했다. 설치된 의존성을 재사용했으며, GitHub Actions의 Ubuntu·Python 3.11 실행 결과는 push 후 확인해야 한다. FastAPI/Starlette deprecation 경고 1건이 있다.

## 2. 무엇이 자동 테스트로 확인되지 않는가?

합성 테스트는 소프트웨어 계약과 예외 처리, 저장·조회·계산의 정확성을 검증한다. 판매자가 실행한 행동의 매출 효과, 모든 채널에서의 광고 성과, 가게별 추천 적합성을 자동으로 증명하지 않는다. 실제 사용·사람 선호·광고는 별도 검증이다.

| 질문 | 검증 수단 |
|---|---|
| 계산과 조건 처리가 일관적인가? | 합성 회귀·계약 테스트 |
| 문장이 검증된 상품 사실을 지키는가? | 코드 검사·모델 검토·지정 오류 재검사 |
| 반복 개선할 때 어떤 지침이 나은가? | 같은 상품·채널·독자의 가상 비교 |
| 실제 사람이 어떤 글을 고르는가? | 방식 명칭을 가린 선호 평가 |
| 광고 클릭 비용이 마케터와 가까운가? | 동일 상품 Meta 광고의 CPC 비교 |
| 판매자가 반영한 뒤 지표가 바뀌는가? | 실제 적용 기록과 같은 기간 관측 |

## 3. 코드·자료 버전

- Case와 Action은 별도 버전이며 입력·후보·선택 결과를 구분한다.
- 생성 당시 Context와 원본 응답은 보존하고 현재 정책으로 과거 결과를 덮어쓰지 않는다.
- 단순 관측 비교, 가상 독자 의향, 사람 선호, CPC를 같은 성능 수치로 합치지 않는다.
- 로컬 평가 벡터는 미평가를 통과로 채우지 않고 값과 관측 마스크를 함께 반환한다.
- 원시 실험 파일을 쓰는 `scripts/replay_content_vectors.mjs`는 로컬 결과 보관본이 필요하다. 기본 clone의 자동 테스트에는 필요하지 않다.

## 4. 공개 자료와 운영 자료

| 저장소에 포함 | 로컬·운영 환경에서 관리 |
|---|---|
| 소스·설정 예시·입출력 스키마 | 실제 키·인증 토큰·서버별 설정 |
| 합성 fixtures·자동 테스트 | 고객·주문·광고 수집 원본·운영 DB |
| 설계·개발 과정·집계 설명 | 모델 원응답·원시 실험 기록 |
| 선별한 실제 사용 화면·시연 자산 | 전체 발표 산출물·편집 중 캡처·개인 메모 |

화면 자료는 [자료 안내](assets/readme/README.md)에 출처를 적었다. 자동 검사에서 비밀키가 발견되지 않았다는 사실은 모든 이미지·영상과 향후 추가 파일의 개인정보 부재를 보증하지 않는다. 새 파일을 제출할 때 공유 범위를 다시 확인한다.
