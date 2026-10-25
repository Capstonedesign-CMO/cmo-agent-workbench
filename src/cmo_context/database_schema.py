"""Read the active SQLite schema for the local developer workbench."""
import sqlite3
from datetime import datetime, timezone

from .decision_contract import GenerationRecord
from .models import Context


TABLE_INFO = {
    "customer_purchases": {"label":"가명 고객별 구매 이력", "purpose":"수집본·가명 고객·가명 주문·상품·결제일로 기간 내 구매 연결. 이름·원본 고객 번호·연락처 제외", "write_when":"고객 구매 이력 묶음 업로드", "write_mode":"수집본·가명 상품주문 연결값으로 불변 저장", "json_fields":["customer_ref","order_ref","line_ref","product_id","payment_date","initial_quantity","remaining_quantity","initial_payment_amount","remaining_payment_amount","link_status"],"json_source":"Customer purchase projection"},
    "collector_customer_batches": {"label":"고객 구매 이력 전송 묶음", "purpose":"같은 묶음 재전송 검증·전체 수신 후 게시", "write_when":"고객 구매 이력 업로드", "write_mode":"수집본·묶음 번호별 불변 저장", "json_fields":["rows"],"json_source":"Customer purchase upload"},
    "store_planning": {"label":"가게 목표·상품 선정·광고 연결", "purpose":"판매자 확인 목표·상품 역할·선정 기준·기간별 광고 매핑 공유", "write_when":"가게 판단 설정 저장", "write_mode":"revision 비교 후 갱신", "json_fields":["store_id","revision","settings","updated_at","author","change_note"],"json_source":"Store planning settings"},
    "store_planning_versions": {"label":"가게 판단 설정 이력", "purpose":"목표·상품 선정·광고 연결 변경 근거 보관", "write_when":"가게 판단 설정 저장", "write_mode":"revision별 추가 저장", "json_fields":["store_id","revision","settings","updated_at","author","change_note"],"json_source":"Store planning settings"},
    "collector_snapshots": {"label":"실제 API 수집본", "purpose":"수집 기간·시각·예상 상품 목록과 게시 상태", "write_when":"서버 집계 전송 시작·완료", "write_mode":"같은 ID 덮어쓰기 금지 · 전체 업로드 후 게시", "json_fields":["id","snapshot_id","store_id","collected_at","start","end","product_ids"],"json_source":"Collector snapshot manifest"},
    "collector_products": {"label":"수집본별 상품 분석", "purpose":"고객 주문 원자료를 제외한 상품 Context·계산 입력·일별 관측값", "write_when":"수집 서버에서 상품별 업로드", "write_mode":"수집 ID·상품 ID 조합으로 불변 저장", "json_fields":["context","marketing_source","observations"],"json_source":"Collector product export"},
    "collector_active": {"label":"현재 게시된 수집본", "purpose":"모든 상품이 검증된 최신 수집본만 화면에 제공", "write_when":"전체 업로드 검증 후 전환", "write_mode":"스토어별 활성 수집 ID 교체", "json_fields":[],"json_source":"Foreign key"},
    "domain_policy_state": {"label":"현재 도메인 기준","purpose":"공유 편집 화면에서 저장한 현재 기준", "write_when":"도메인 설정 저장", "write_mode":"revision 비교 후 갱신", "json_fields":["revision","policy","policy_digest","created_at","author","change_note"],"json_source":"Domain settings"},
    "domain_policy_versions": {"label":"도메인 기준 변경 이력","purpose":"기준 버전·작성자·변경 이유 보관", "write_when":"도메인 설정 저장", "write_mode":"버전별 추가 저장", "json_fields":["revision","policy","policy_digest","created_at","author","change_note"],"json_source":"Domain settings"},
    "contexts": {
        "label": "입력 Context",
        "purpose": "분석 결과·판매자 조건·근거를 생성 시점의 입력으로 보관",
        "write_when": "상품 Context 준비 또는 외부 Context로 생성 요청",
        "write_mode": "같은 ID의 입력은 덮어쓰지 않음 · INSERT OR IGNORE",
        "json_fields": list(Context.model_fields),
        "json_source": "Context 규격",
    },
    "generations": {
        "label": "생성 결과",
        "purpose": "최종 제안·검증 상태·모델 버전·사용량을 보관",
        "write_when": "모델 호출 전 pending 생성 → 처리 종료 후 상태·결과 갱신",
        "write_mode": "생성 ID별 INSERT → UPDATE",
        "json_fields": list(GenerationRecord.model_fields),
        "json_source": "GenerationRecord 규격",
    },
    "generation_attempts": {
        "label": "호출 시도",
        "purpose": "최초 호출과 재작성마다 프롬프트·원응답·검증을 보관",
        "write_when": "각 호출 직전 pending 저장 → 응답·검증 후 해당 시도 갱신",
        "write_mode": "(generation_id, attempt)별 UPSERT",
        "json_fields": ["status", "messages", "raw_output", "usage", "validation", "latency_ms",
                        "provider_response_id", "error_code", "prompt_version", "output_policy",
                        "output_policy_digest", "output_schema"],
        "json_source": "GenerationService의 시도 저장 규격 · 이전 기록에는 일부 항목이 없을 수 있음",
    },
}

for _name, _label, _purpose, _when, _fields in [
    ('decisions','판매자 선택','제안별 수락·거절과 선택 이유','검증 통과한 제안 선택',['generation_id','context_id','proposal','choice','reason','product_id','store_id']),
    ('executions','실제 실행','선택과 실제 실행을 구분하고 변경 내용·날짜 보관','수락 후 실행 전 생성 → 실제 실행 기록',['decision_id','context_id','state','executed_at','change_description','concurrent_changes','revision']),
    ('execution_verifications','반영 확인','판매자 확인 근거를 기록. API 자동 확인 미연결','실제 실행 후 판매자 확인',['execution_id','method','result','evidence','created_at']),
    ('performance_reviews','실행 전후 관측','동일 일수의 지표와 코드 계산 결과. 수동 관측값·출처 구분','실행 후 관측 계획 또는 관측값 저장',['execution_id','status','source','before_start','before_end','after_start','after_end','metrics','comparison','evidence','concurrent_changes','outcome_type']),
    ('cases','재사용 실행 사례','확인된 실행과 검토한 관측 결과를 다음 Context에 제공','판매자가 관측 결과 검토',['performance_review_id','execution_id','review_note','case','product_id','store_id']),
]:
    TABLE_INFO[_name]={'label':_label,'purpose':_purpose,'write_when':_when,'write_mode':'실행 상태만 revision으로 갱신; 선택·확인·관측·사례는 추가 저장','json_fields':_fields,'json_source':'seller-feedback 규격 · 실제 값은 body에 저장'}


for _name, _label, _purpose, _fields in [
    ('content_policy_state','현재 콘텐츠 지침','채널별 길이·말투·생성 및 독립 검토 기준 공유',['revision','settings','author','change_note']),
    ('content_policy_versions','콘텐츠 지침 이력','기준 변경과 작성자·이유 보관',['revision','settings','author','change_note']),
    ('content_generations','홍보 생성 기록','상품·가게 사실과 홍보 목적·정책·최종 문안 및 실패 기록',['input','policy','prompt_version','provider','model','status','revision','current_version_id']),
    ('content_attempts','홍보 호출·검토 시도','최초 생성·재작성 프롬프트와 원응답·코드 검사·독립 검토·토큰 보관',['messages','raw_output','prompt_budget','validation','review','usage','latency_ms']),
    ('content_draft_versions','홍보 문안 버전','모델 초안과 판매자 수정본을 각각 검증·보관',['generation_id','parent_version_id','author_type','output','validation','review']),
    ('content_publications','홍보 게시 확인','검증 문안 버전과 실제 게시 URL·시각 연결. 판매자 확인이며 자동 게시 아님',['version_id','generation_id','posted_at','url','confirmation']),
]:
    TABLE_INFO[_name]={'label':_label,'purpose':_purpose,'write_when':'홍보 생성·수정·게시 기록 또는 정책 저장','write_mode':'생성·현재 정책만 버전 비교 갱신; 나머지는 추가 저장','json_fields':_fields,'json_source':'콘텐츠 전용 API · Cloudflare D1'}



def quoted(identifier):
    return '"' + identifier.replace('"', '""') + '"'


def inspect_database(path, database_id):
    # mode=ro prevents inspection from creating or changing a database.
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        db.row_factory = sqlite3.Row
        tables = []
        rows = db.execute("SELECT name, sql FROM sqlite_master WHERE type='table' "
                          "AND name NOT LIKE 'sqlite_%' ORDER BY name").fetchall()
        for row in rows:
            name = row["name"]
            columns = [{"name": c["name"], "type": c["type"], "not_null": bool(c["notnull"]),
                        "primary_key_order": c["pk"], "default": c["dflt_value"]}
                       for c in db.execute(f"PRAGMA table_info({quoted(name)})")]
            foreign_keys = [{"id": f["id"], "sequence": f["seq"], "column": f["from"],
                             "target_table": f["table"], "target_column": f["to"],
                             "on_update": f["on_update"], "on_delete": f["on_delete"]}
                            for f in db.execute(f"PRAGMA foreign_key_list({quoted(name)})")]
            indexes = []
            for idx in db.execute(f"PRAGMA index_list({quoted(name)})"):
                indexes.append({"name": idx["name"], "unique": bool(idx["unique"]), "origin": idx["origin"],
                                "columns": [i["name"] for i in db.execute(f"PRAGMA index_info({quoted(idx['name'])})")]})
            count = db.execute(f"SELECT COUNT(*) FROM {quoted(name)}").fetchone()[0]
            tables.append({"table_id": f"{database_id}.{name}", "name": name, "database_id": database_id,
                           "columns": columns, "foreign_keys": foreign_keys, "indexes": indexes,
                           "ddl": row["sql"], "row_count": count, **TABLE_INFO.get(name, {})})
    return {"id": database_id, "file": path.name, "tables": tables}


def database_schema(context_archive, generation_archive):
    databases = [inspect_database(context_archive.path, "input"),
                 inspect_database(generation_archive.path, "output")]
    table_ids = {t["table_id"] for d in databases for t in d["tables"]}
    relationships = []
    if {"input.contexts", "output.generations"}.issubset(table_ids):
        relationships.append({"parent_table": "input.contexts", "parent_column": "id",
                              "child_table": "output.generations", "child_column": "context_id",
                              "kind": "application_reference", "cardinality": "1 : N",
                              "note": "Context ID로 애플리케이션에서 연결 · DB 외래키 미선언"})
    for d in databases:
        for table in d["tables"]:
            for fk in table["foreign_keys"]:
                relationships.append({"parent_table": f"{d['id']}.{fk['target_table']}",
                                      "parent_column": fk["target_column"], "child_table": table["table_id"],
                                      "child_column": fk["column"], "kind": "foreign_key", "cardinality": "1 : N",
                                      "note": "DB 외래키 선언 · 출력 저장 연결에서 foreign_keys=ON"})
    return {"inspected_at": datetime.now(timezone.utc).isoformat(), "engine": "SQLite",
            "databases": databases, "relationships": relationships}
