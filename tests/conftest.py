import json
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from cmo_context.api import PROJECT_ROOT, create_app
from cmo_context.llm_provider import MockDecisionModel


@pytest.fixture
def workspace(tmp_path):
    data = tmp_path / "data"
    shutil.copytree(PROJECT_ROOT / "fixtures/demo", data)
    policy = tmp_path / "domain.json"
    shutil.copy(PROJECT_ROOT / "config/domain.v1.json", policy)
    return data, policy, tmp_path / "contexts.sqlite3"


@pytest.fixture
def client(workspace):
    data, policy, db = workspace
    with TestClient(create_app(data, policy, db, llm_model=MockDecisionModel())) as client:
        yield client


def edit(path: Path, transform):
    body = json.loads(path.read_text())
    transform(body)
    path.write_text(json.dumps(body, ensure_ascii=False))
