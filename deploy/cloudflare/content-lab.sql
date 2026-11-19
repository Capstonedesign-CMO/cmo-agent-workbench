CREATE TABLE IF NOT EXISTS content_lab_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  day TEXT NOT NULL,
  digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','completed','failed')),
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_content_lab_runs_day ON content_lab_runs(day);
CREATE INDEX IF NOT EXISTS idx_content_lab_runs_started ON content_lab_runs(started_at DESC);
