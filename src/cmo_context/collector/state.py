import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from cmo_context.provider import FileSnapshotProvider, DataError
from .capture import collect
from .clients import CollectorError, NaverClients


class CollectorState:
    def __init__(self, settings):
        self.settings = settings
        settings.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(settings.data_dir, 0o700)
        self.path = settings.data_dir / 'collector.sqlite3'
        with self.db() as db:
            db.execute('CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, body TEXT NOT NULL, active INTEGER NOT NULL)')
            db.execute('CREATE UNIQUE INDEX IF NOT EXISTS one_active_job ON jobs(active) WHERE active=1')
            db.execute('CREATE TABLE IF NOT EXISTS current_capture (singleton INTEGER PRIMARY KEY CHECK(singleton=1), directory TEXT NOT NULL)')
        os.chmod(self.path, 0o600)

    def db(self):
        return sqlite3.connect(self.path, timeout=15)

    def recover(self):
        # Called once at startup; use one uvicorn worker on this VM.
        with self.db() as db:
            for row in db.execute('SELECT id,body FROM jobs WHERE active=1').fetchall():
                job = json.loads(row[1])
                job.update(status='failed', error={'code': 'SERVER_RESTARTED', 'stage': 'collection'})
                db.execute('UPDATE jobs SET active=0,body=? WHERE id=?', (json.dumps(job), row[0]))

    def start(self, start, end):
        job = {'job_id': 'job_' + uuid.uuid4().hex, 'status': 'queued', 'from': start.isoformat(),
               'to': end.isoformat(), 'created_at': datetime.now(timezone.utc).isoformat()}
        try:
            with self.db() as db:
                db.execute('INSERT INTO jobs VALUES (?,?,1)', (job['job_id'], json.dumps(job)))
        except sqlite3.IntegrityError:
            raise CollectorError('COLLECTION_ALREADY_RUNNING', 'collection') from None
        return job

    def get(self, job_id):
        with self.db() as db:
            row = db.execute('SELECT body FROM jobs WHERE id=?', (job_id,)).fetchone()
        return json.loads(row[0]) if row else None

    def run(self, job_id, clients=None):
        job = self.get(job_id)
        job['status'] = 'running'
        with self.db() as db:
            db.execute('UPDATE jobs SET body=? WHERE id=?', (json.dumps(job), job_id))
        clients = clients or NaverClients(self.settings)
        directory = self.settings.data_dir / 'captures' / job_id
        try:
            from datetime import date
            result = collect(self.settings, clients, date.fromisoformat(job['from']), date.fromisoformat(job['to']), directory)
            job.update(status='succeeded', **result)
            with self.db() as db:
                db.execute('INSERT OR REPLACE INTO current_capture VALUES (1,?)', (str(directory.resolve()),))
        except CollectorError as exc:
            job.update(status='failed', error=exc.public())
        except (DataError, ValueError, KeyError, TypeError):
            job.update(status='failed', error={'code': 'CAPTURE_VALIDATION_FAILED', 'stage': 'collection'})
        except Exception:
            # No raw exception text: upstream payloads and secrets must not appear in the job API.
            job.update(status='failed', error={'code': 'COLLECTION_INTERNAL_ERROR', 'stage': 'collection'})
        finally:
            clients.close()
        job['finished_at'] = datetime.now(timezone.utc).isoformat()
        with self.db() as db:
            db.execute('UPDATE jobs SET body=?,active=0 WHERE id=?', (json.dumps(job), job_id))
        return job

    def current(self):
        with self.db() as db:
            row = db.execute('SELECT directory FROM current_capture WHERE singleton=1').fetchone()
        return Path(row[0]) if row else None

    def load(self):
        directory = self.current()
        if directory is None:
            raise DataError('수집된 자료가 없습니다. 먼저 수집을 실행하세요.')
        return FileSnapshotProvider(directory).load()
