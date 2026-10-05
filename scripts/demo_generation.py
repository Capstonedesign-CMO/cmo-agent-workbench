"""Run the mock Context -> decision -> harness -> DB flow without credentials."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from fastapi.testclient import TestClient
from cmo_context.api import create_app
from cmo_context.llm_provider import MockDecisionModel

app = create_app(llm_model=MockDecisionModel())
with TestClient(app) as client:
    context_response = client.post("/products/1001/context", json={"seller_conditions": {
        "goal": "납기 유지", "advertising_budget_won": "100000",
        "additional_weekly_capacity": 0, "promotion_active": False}})
    context_response.raise_for_status()
    context = context_response.json()
    response = client.post("/generations", json={"context_id": context["context_id"]})
    response.raise_for_status()
    record = response.json()
    saved = client.get("/generations/" + record["generation_id"])
    saved.raise_for_status()
    assert saved.json() == record
    print(json.dumps(record, ensure_ascii=False, indent=2))
