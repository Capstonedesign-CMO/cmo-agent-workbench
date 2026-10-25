"""Check a built wheel outside the checkout, using the current environment's dependencies."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from zipfile import ZipFile


def main():
    wheel = Path(sys.argv[1]).resolve()
    with ZipFile(wheel) as archive:
        for name in ('marketing.v1.json', '0002_execution_feedback.sql'):
            assert 'cmo_context/data/' + name in archive.namelist(), name
    with tempfile.TemporaryDirectory(prefix='cmo-installed-check-') as directory:
        root = Path(directory)
        target = root / 'site-packages'
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--no-deps', '--no-cache-dir',
                        '--target', str(target), str(wheel)], check=True)
        env = {k: v for k, v in os.environ.items() if not k.startswith('CMO_')}
        env['PYTHONPATH'] = str(target)
        code = """
import json
from pathlib import Path
from fastapi.testclient import TestClient
from cmo_context.marketing import SPEC
from cmo_context.runtime_assets import read_asset
from cmo_context.collector.api import create_app
from cmo_context.collector.settings import Settings
assert SPEC['defaults']['schema_version'] == 1
assert 'CREATE TABLE' in read_asset('0002_execution_feedback.sql')
settings = Settings(api_token='installed-check-' * 3, data_dir=Path('data'))
with TestClient(create_app(settings)) as client:
    assert client.get('/health').json() == {'status': 'ok'}
print('Installed package: definitions and collector health OK')
"""
        subprocess.run([sys.executable, '-c', code], cwd=root, env=env, check=True)
        template = root / 'deploy' / 'collector' / '.env.example'
        template.parent.mkdir(parents=True)
        template.write_text("CMO_API_TOKEN=''\n")
        subprocess.run([sys.executable, '-m', 'cmo_context.collector.cli', 'init-env'],
                       cwd=root, env=env, check=True)
        assert (template.parent / '.env').exists()
        assert (template.parent / '.env').stat().st_mode & 0o777 == 0o600
        print('Installed package: init-env OK')


if __name__ == '__main__':
    main()
