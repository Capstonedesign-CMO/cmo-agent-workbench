"""Read source definitions in development, packaged definitions after installation."""
from importlib.resources import files
from pathlib import Path


ASSETS = {
    'marketing.v1.json': 'config/marketing.v1.json',
    '0002_execution_feedback.sql': 'deploy/cloudflare/migrations/0002_execution_feedback.sql',
}


def read_asset(name: str) -> str:
    source = Path(__file__).resolve().parents[2] / ASSETS[name]
    if source.is_file():
        return source.read_text(encoding='utf-8')
    return files('cmo_context').joinpath('data', name).read_text(encoding='utf-8')
