"""Read the active SQLite schema for the local developer workbench."""
import sqlite3
from datetime import datetime, timezone

from .decision_contract import GenerationRecord
from .models import Context


TABLE_INFO = {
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
