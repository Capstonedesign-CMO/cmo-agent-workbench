"""Export output v1.1 examples in mock mode; never calls a paid model."""
import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from fastapi.testclient import TestClient
from cmo_context.api import create_app
from cmo_context.decision_contract import DecisionLLMResult, GenerationRecord, GenerationRequest
from cmo_context.llm_provider import MockDecisionModel
from cmo_context.prompts import strict_schema

DEST = ROOT / "contracts/output-v1.1"


def write(name, body):
    path = DEST / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(body, ensure_ascii=False, indent=2) + "\n")


for name, model in [("decision-llm.schema.json", DecisionLLMResult),
                    ("generation-request.schema.json", GenerationRequest),
                    ("generation-record.schema.json", GenerationRecord)]:
    write(name, model.model_json_schema())
write("openai-strict.schema.json", strict_schema())

with TemporaryDirectory() as tmp:
    app = create_app(ROOT / "fixtures/demo", ROOT / "config/domain.v1.json", Path(tmp) / "contexts.sqlite3",
                     llm_model=MockDecisionModel())
    with TestClient(app) as client:
        request = {"seller_conditions": {"goal": "납기 유지", "advertising_budget_won": "100000",
                                          "additional_weekly_capacity": 0, "promotion_active": False}}
        context = client.post("/products/1001/context", json=request).json()
        record = client.post("/generations", json={"context_id": context["context_id"]}).json()
        write("examples/context-with-answers.json", context)
        write("examples/generation-request.json", {"context": context})
        write("examples/generation-record.json", record)
        write("examples/decision-llm.json", {"result": record["result"]})
        write("examples/attempts.json", client.get("/generations/" + record["generation_id"] + "/attempts").json())
print("Exported decision v1.1 schemas and mock examples; no paid model calls")
