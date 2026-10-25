# 초기 서비스 ERD와 현재 구현 연결

Cloudflare D1의 0011 마이그레이션은 초기 33개 테이블을 모두 갖추고 기존 운영 보조 테이블을 유지한다. 기존 수집·입력·응답의 body JSON은 생성 당시 사실과 검증을 재현할 원본으로 보존한다. 별도 테이블은 조회·참조·평가를 위한 구조이며, 원본 저장과 같은 트랜잭션의 SQLite 트리거로 갱신한다. 두 데이터 구조를 애플리케이션에서 순서대로 저장하다 일부만 성공하는 상태를 만들지 않는다.

## 연결

- `snapshots → product_snapshots / metric_observations → contexts`
- `tasks → question_sets → question_answers / seller_conditions`
- `runtime_links`: 요청·당시 입력·조건·공통 생성 기록의 외래키 연결
- `generations → proposals → decision_targets → decisions → executions`
- `executions → execution_verifications / performance_reviews → metric_comparisons → cases → context_cases`
- `generations → content_versions → publications → channel_observations`
- `eval_cases → eval_runs → eval_results`: 정답 자료와 실험 결과를 구분

기존 `generations.context_id`와 `decisions.proposal_id` 열은 원래 규격을 유지한다. 전자는 입력 존재 검사 트리거와 runtime_links, 후자는 decision_targets의 전역 제안 외래키로 보강한다. 전역 제안 ID는 `generation_id:local_proposal_id`이다. 서로 다른 생성의 p1은 다르다.

## 관측 기록

`metric_observations`에는 의사결정에 사용하는 이전·최근 기간의 주문·광고 집계값을 저장한다. 집계 기간·단위·수치·자료 상태·근거를 함께 보존하며, 미확보 null과 확인된 0을 구분한다. 동일 관측은 최근 확인 출처만 갱신한다. `snapshot_id`는 처음 확인한 출처, `last_seen_snapshot_id`는 최근 확인한 출처다.

180일 일별 수치와 marketing_source 원천 변수는 기존 collector_products 및 당시 Context의 JSON에 전부 유지한다. 일별 원천·별칭을 여러 테이블에 중복 복사하지 않아 무료 D1 쓰기 한도 안에서 갱신한다. 기간 변화율 등 파생 결과도 당시 Context에 고정되므로, 현재 정책으로 재계산한 값과 구분할 수 있다. 서로 다른 수집본의 기간 집계를 합산하면 안 된다.

## 기능

- `/service/profile`: 가게 공통 소개·말투·피할 표현. 수정 충돌 검사. 새 콘텐츠 입력에 당시 값을 복사.
- `/service/connections`: 최근 수집 상태. API 비밀키는 고정 IP 서버에만 있으며 credential_ref에 키를 복사하지 않는다.
- `/service/records/{table}`: 초기 ERD 테이블의 실제 기록(최대 30건).
- `/service/trace/{context|generation|content}/{id}`: 입력부터 실행·성과 연결 확인.
- `/service/executions/{id}/verify-api`: 제안의 확정 가격·문구와 실행 이후 상품 수집본 대조. revision·스토어·상품·수집 시각 검사. 잘린 원문은 불일치를 확정하지 않음.
- `/service/publications/{id}/observations`: 판매자가 확보한 채널 반응과 기간·누적 기준·출처 등록.
- `/service/publications/{id}/compare`: 같은 게시물의 동일 길이·비중복 기간별 반응 비교. 누적 값 직접 비교 금지. 게시 전후 효과나 매출 기여도를 뜻하지 않음.
- `/service/eval-cases`: 팀이 검수한 수치·필수 조건·질문·허용 및 금지 대응 등록. 입력·데이터셋 버전·학습/평가 분할은 같은 ID로 바꾸지 못함.

콘텐츠 초안은 선택 또는 실행을 뜻하지 않는다. 검증된 문안의 실제 게시 URL과 날짜를 판매자가 제출하면 선택·실행·판매자 확인과 publications를 같은 트랜잭션에서 연결한다. 가게 홍보는 상품 ID가 없는 범위로 보존한다. 크모 실험실은 콘텐츠 실행의 주문 변화를 게시 효과로 표시하지 않고, 별도 게시 반응 비교를 보여준다.

기존 하네스 실험 기록은 eval_cases에 unannotated로 저장된다. 자동 생성 결과는 정답 데이터가 아니다. eval_results는 실험의 코드 검사·LLM 검토·사용량을 기록하며 파인튜닝 D 평가 완료를 뜻하지 않는다. domain_documents의 파일은 team_review_required이며 검토한 정답 사례와 다르다.

## 배포와 검증

먼저 D1을 비공개 로컬 SQL로 백업하고 사본에 마이그레이션을 적용한다. 원래 기록의 ID·body 일치와 PRAGMA foreign_key_check를 확인한 뒤 운영 DB에 적용한다. API → 화면 순서로 배포한다. 수집 서버의 업로드 규격과 API 키는 변경하지 않는다.

로컬 Python SQLite 구현은 기존 개발 저장소를 사용한다. 서비스 ERD 기능은 Cloudflare D1에 구현되며, 워크벤치는 실행 환경에 실제 테이블이 있는지 조회해 표시한다. 테이블 존재가 모든 자동화의 완료를 뜻하지는 않는다. 채널 API 자동 수집·자동 게시, 여러 판매자의 로그인·키 연결 승인·스토어별 접근 제어, 자동 주기 반영 확인은 아직 별도 개발 대상이다.

## 워크벤치의 DB 보기

업무 흐름 보기와 테이블 상세 보기는 `/output/database-schema`의 동일한 조회 결과를 사용한다. 설계 문서는 이름·목적·업무 규칙의 설명만 제공하며 컬럼이나 관계를 추가하지 않는다. 실제 테이블, `runtime_links`·`decision_targets` 등 연결 테이블, 운영 보조 테이블을 모두 표시한다. 영역 선택은 강조만 바꾸며 테이블과 관계를 숨기지 않는다.

관계도와 전체 연결 목록은 `PRAGMA foreign_key_list`를 기준으로 만든다. 같은 제약 ID의 복합 외래키는 컬럼 순서를 유지해 한 관계로 표시한다. 애플리케이션의 Context ID 참조는 점선으로 구분한다. 조회되지 않은 참조 대상은 경고로 표시한다. 선택한 테이블은 보기 전환 후에도 유지되고 실제 컬럼·기본키·외래키·기본값·인덱스·DDL·저장 건수를 확인할 수 있다.
