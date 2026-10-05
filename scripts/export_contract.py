import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from fastapi.testclient import TestClient
from cmo_context.api import app

DEST = ROOT / "docs/examples"
DEST.mkdir(parents=True, exist_ok=True)

with TestClient(app) as client:
    for name, route in [
        ("products.json", "/products"),
        ("context-1001.json", "/products/1001/context"),
        ("context-unavailable-ads.json", "/products/1002/context"),
        ("issues.json", "/issues"),
    ]:
        response = client.get(route)
        response.raise_for_status()
        (DEST / name).write_text(json.dumps(response.json(), ensure_ascii=False, indent=2) + "\n")
    (ROOT / "docs/openapi.json").write_text(json.dumps(app.openapi(), ensure_ascii=False, indent=2) + "\n")
    body = {"seller_conditions": {"goal": "납기를 유지하면서 주문 회복", "advertising_budget_won": "100000",
            "additional_weekly_capacity": 0, "lead_time_days": 14, "promotion_active": False},
            "operation_events": [{"event_id": "event-1", "date": "2026-09-20", "kind": "supply_change",
                                  "description": "판매자 확인: 추가 제작 여력 없음", "source": "seller"}]}
    # Save a request that the output service can use after receiving seller answers.
    (DEST / "context-request.json").write_text(json.dumps(body, ensure_ascii=False, indent=2) + "\n")
    response = client.post("/products/1001/context", json=body)
    response.raise_for_status()
    (DEST / "context-with-conditions.json").write_text(json.dumps(response.json(), ensure_ascii=False, indent=2) + "\n")
print("Exported OpenAPI and response examples")
