"""Shared OpenAI defaults for the Python and Worker runtimes."""
import json
from pathlib import Path

_runtime = json.loads((Path(__file__).resolve().parents[2] / "config/openai-runtime.v1.json").read_text())
OPENAI_MODEL = _runtime["model"]
OPENAI_REASONING_EFFORT = _runtime["reasoning_effort"]
