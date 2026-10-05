import sqlite3
from pathlib import Path

from .models import Context


class ContextArchive:
    """Persist the exact context that the output developer used; never overwrite an ID."""

    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        with sqlite3.connect(path) as db:
            db.execute("CREATE TABLE IF NOT EXISTS contexts (id TEXT PRIMARY KEY, body TEXT NOT NULL)")

    def save(self, context: Context) -> None:
        with sqlite3.connect(self.path) as db:
            db.execute("INSERT OR IGNORE INTO contexts VALUES (?, ?)",
                       (context.context_id, context.model_dump_json()))

    def get(self, context_id: str) -> Context | None:
        with sqlite3.connect(self.path) as db:
            row = db.execute("SELECT body FROM contexts WHERE id = ?", (context_id,)).fetchone()
        return Context.model_validate_json(row[0]) if row else None

