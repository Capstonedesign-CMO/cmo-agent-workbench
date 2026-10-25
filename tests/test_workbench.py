import json
import shutil
import sqlite3

import pytest

from fastapi.testclient import TestClient

from cmo_context.api import PROJECT_ROOT, create_app
from cmo_context.llm_provider import MockDecisionModel


ANSWERS = {"seller_conditions": {"goal": "납기 유지", "additional_weekly_capacity": 0,
                                  "advertising_budget_won": "100000", "promotion_active": False}}


class CountingModel(MockDecisionModel):
    def __init__(self):
        self.calls = 0

    def generate(self, messages):
        self.calls += 1
        return super().generate(messages)


def test_workbench_assets_are_served(client):
    response = client.get("/workbench")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert "Output Workbench" in response.text
    for asset in ["workbench.css", "workbench.js"]:
        assert client.get("/workbench-assets/" + asset).status_code == 200


def test_preview_and_manual_check_do_not_call_model_or_overwrite_records(workspace):
    data, policy, db = workspace
    model = CountingModel()
    with TestClient(create_app(data, policy, db, llm_model=model)) as client:
        context = client.post("/products/1001/context", json=ANSWERS).json()
        source = {"context_id": context["context_id"]}
        preview = client.post("/output/preview", json=source).json()
        assert preview["context"] == context
        assert context["context_id"] in preview["messages"][1]["content"]
        assert preview["output_schema"]["additionalProperties"] is False
        assert preview["output_policy_digest"]
        assert model.calls == 0
        assert client.get("/generations").json()["items"] == []
        record = client.post("/generations", json=source).json()
        assert model.calls == 1
        attempt = client.get(f'/generations/{record["generation_id"]}/attempts').json()["items"][0]
        good = json.loads(attempt["raw_output"])
        good["result"]["observations"][0]["numeric_claims"][0]["value"] = "999"
        checked = client.post("/output/validate", json={**source, "raw_output": json.dumps(good)}).json()
        assert checked["validation"]["status"] == "failed"
        assert "VALUE_MISMATCH" in [i["code"] for i in checked["validation"]["issues"]]
        assert checked["result"] is None
        assert checked["persisted"] is False
        checked = client.post("/output/validate", json={**source, "raw_output": attempt["raw_output"]}).json()
        assert checked["validation"]["status"] == "passed"
        assert model.calls == 1
        assert client.get(f'/generations/{record["generation_id"]}').json() == record
        assert len(client.get("/generations").json()["items"]) == 1


def test_generation_list_paginates_newest_first(client):
    context = client.post("/products/1001/context", json=ANSWERS).json()
    ids = [client.post("/generations", json={"context_id": context["context_id"]}).json()["generation_id"]
           for _ in range(3)]
    first = client.get("/generations?limit=2").json()
    assert [r["generation_id"] for r in first["items"]] == ids[::-1][:2]
    assert first["next_offset"] == 2
    second = client.get("/generations?limit=2&offset=2").json()
    assert [r["generation_id"] for r in second["items"]] == [ids[0]]
    assert second["next_offset"] is None
    assert client.get("/generations?limit=101").status_code == 422


def test_preview_rejects_context_id_collision_and_missing_context(client):
    context = client.post("/products/1001/context", json=ANSWERS).json()
    context["product"]["price"] = "999"
    assert client.post("/output/preview", json={"context": context}).status_code == 409
    assert client.post("/output/validate", json={"context": context, "raw_output": "{}"}).status_code == 409
    assert client.post("/output/preview", json={"context_id": "missing"}).status_code == 404


def test_attempt_preserves_original_policy_and_schema(workspace, tmp_path):
    data, policy, db = workspace
    output_policy = tmp_path / "output.json"
    shutil.copy(PROJECT_ROOT / "config/output.v1.json", output_policy)
    with TestClient(create_app(data, policy, db, llm_model=MockDecisionModel(),
                              output_policy_path=output_policy)) as client:
        context = client.post("/products/1001/context", json=ANSWERS).json()
        source = {"context_id": context["context_id"]}
        original = client.post("/output/preview", json=source).json()
        record = client.post("/generations", json=source).json()
        updated = json.loads(output_policy.read_text())
        updated["version"] = "test-new-version"
        output_policy.write_text(json.dumps(updated))
        current = client.post("/output/preview", json=source).json()
        attempt = client.get(f'/generations/{record["generation_id"]}/attempts').json()["items"][0]
        assert current["output_policy_digest"] != original["output_policy_digest"]
        assert attempt["output_policy"] == original["output_policy"]
        assert attempt["output_policy_digest"] == original["output_policy_digest"]
        assert attempt["output_schema"] == original["output_schema"]
        assert attempt["prompt_version"] == original["prompt_version"]


def test_database_schema_matches_active_tables_and_is_read_only(client):
    schema = client.get("/output/database-schema").json()
    assert schema["engine"] == "SQLite"
    tables = {t["table_id"]: t for d in schema["databases"] for t in d["tables"]}
    assert set(tables) == {"input.contexts", "input.domain_policy_state", "input.domain_policy_versions", "output.generations", "output.generation_attempts", *("output."+t for t in ["decisions","executions","execution_verifications","performance_reviews","cases"])}
    assert all(t["row_count"] == 0 for t in tables.values())
    assert [c["name"] for c in tables["input.contexts"]["columns"]] == ["id", "body"]
    assert "product" in tables["input.contexts"]["json_fields"]
    assert "product" not in [c["name"] for c in tables["input.contexts"]["columns"]]
    assert tables["output.generations"]["foreign_keys"] == []
    assert tables["output.generation_attempts"]["foreign_keys"][0]["target_table"] == "generations"
    assert set((r["parent_table"], r["child_table"], r["kind"]) for r in schema["relationships"]) >= {
        ("input.contexts", "output.generations", "application_reference"),
        ("output.generations", "output.generation_attempts", "foreign_key"),
    }
    context = client.post("/products/1001/context", json=ANSWERS).json()
    client.post("/generations", json={"context_id": context["context_id"]})
    updated = client.get("/output/database-schema").json()
    assert all(t["row_count"] == (1 if t["name"] in {"contexts","generations","generation_attempts"} else 0) for d in updated["databases"] for t in d["tables"])
    again = client.get("/output/database-schema").json()
    assert updated["databases"] == again["databases"]
    assert client.get("/generations").json()["items"][0]["status"] == "completed"


def test_database_schema_reads_configured_files_and_attempt_fk_is_enforced(workspace, tmp_path):
    data, policy, db = workspace
    custom_output = tmp_path / "custom-output.sqlite3"
    app = create_app(data, policy, db, llm_model=MockDecisionModel(), output_db_path=custom_output)
    with TestClient(app) as client:
        schema = client.get("/output/database-schema").json()
        assert schema["databases"][1]["file"] == custom_output.name
        attempts = next(t for t in schema["databases"][1]["tables"] if t["name"]=="generation_attempts")
        assert attempts["name"] == "generation_attempts"
        assert [(c["name"], c["primary_key_order"]) for c in attempts["columns"] if c["primary_key_order"]] == [
            ("generation_id", 1), ("attempt", 2)]
    with app.state.generations.archive.connect() as connection:
        assert connection.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute("INSERT INTO generation_attempts VALUES (?, ?, ?)", ("missing", 1, "{}"))


def test_service_schema_covers_choice_execution_content_and_feedback_without_migration(client):
    before = client.get('/output/database-schema').json()['databases']
    response = client.get('/output/service-schema')
    assert response.status_code == 200
    schema = response.json()
    tables = {t['name']: t for t in schema['tables']}
    assert len(tables) == len(schema['tables']) == 37
    # Blueprint describes Cloudflare service tables; reading it does not migrate local SQLite.
    assert all(t['status'] == 'implemented' for t in tables.values())
    assert {f['name'] for f in tables['proposals']['fields']} >= {'proposal_id', 'generation_id', 'local_proposal_id'}
    assert {f['name'] for f in tables['context_cases']['fields']} >= {'context_id', 'case_id'}
    assert {f['name'] for f in tables['decisions']['fields']} >= {'body', 'proposal_id', 'generation_id'}
    assert {f['name'] for f in tables['executions']['fields']} >= {'decision_id', 'body', 'revision'}
    assert {f['name'] for f in tables['execution_verifications']['fields']} >= {'body', 'execution_id'}
    edges = {(r['parent'], r['child']) for r in schema['relationships']}
    assert edges >= {('proposals', 'decisions'), ('decisions', 'executions'),
                     ('executions', 'execution_verifications'), ('executions', 'performance_reviews'),
                     ('performance_reviews', 'cases'), ('cases', 'context_cases'),
                     ('contexts', 'context_cases'), ('content_versions', 'publications'),
                     ('publications', 'channel_observations')}
    for r in schema['relationships']:
        assert r['parent'] in tables and r['child'] in tables
        # JSON references and composite column lists are explicitly documented logical references.
        for name, column in [(r['parent'], r['parent_column']), (r['child'], r['child_column'])]:
            columns = {f['name'] for f in tables[name]['fields']}
            for part in column.split(','):
                part = part.strip()
                assert part in columns or part.startswith('body.') or r['kind'] == 'planned_reference'
    assert set(next(f for f in schema['focuses'] if f['id'] == 'all')['tables']) == set(tables)
    assert client.get('/output/database-schema').json()['databases'] == before
