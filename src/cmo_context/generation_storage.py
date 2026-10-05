import json
import sqlite3
from pathlib import Path

from .decision_contract import GenerationRecord


class GenerationArchive:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS generations (
                    id TEXT PRIMARY KEY,
                    context_id TEXT NOT NULL,
                    body TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS generations_context ON generations(context_id);
                CREATE TABLE IF NOT EXISTS generation_attempts (
                    generation_id TEXT NOT NULL REFERENCES generations(id),
                    attempt INTEGER NOT NULL,
                    body TEXT NOT NULL,
                    PRIMARY KEY (generation_id, attempt)
                );
            """)

    def connect(self):
        db = sqlite3.connect(self.path, timeout=20)
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def create(self, record: GenerationRecord):
        with self.connect() as db:
            db.execute("INSERT INTO generations VALUES (?, ?, ?)",
                       (record.generation_id, record.context_id, record.model_dump_json()))

    def save(self, record: GenerationRecord):
        with self.connect() as db:
            db.execute("UPDATE generations SET body=? WHERE id=?", (record.model_dump_json(), record.generation_id))

    def get(self, generation_id: str) -> GenerationRecord | None:
        with self.connect() as db:
            row = db.execute("SELECT body FROM generations WHERE id=?", (generation_id,)).fetchone()
        return GenerationRecord.model_validate_json(row[0]) if row else None

    def save_attempt(self, generation_id: str, number: int, attempt: dict):
        with self.connect() as db:
            db.execute("INSERT INTO generation_attempts VALUES (?, ?, ?) ON CONFLICT(generation_id, attempt) DO UPDATE SET body=excluded.body",
                       (generation_id, number, json.dumps(attempt, ensure_ascii=False)))

    def recent(self, limit: int, offset: int = 0) -> list[GenerationRecord]:
        with self.connect() as db:
            rows = db.execute("SELECT body FROM generations ORDER BY rowid DESC LIMIT ? OFFSET ?",
                              (limit, offset)).fetchall()
        return [GenerationRecord.model_validate_json(row[0]) for row in rows]

    def attempts(self, generation_id: str) -> list[dict]:
        with self.connect() as db:
            rows = db.execute("SELECT body FROM generation_attempts WHERE generation_id=? ORDER BY attempt", (generation_id,)).fetchall()
        return [json.loads(row[0]) for row in rows]
