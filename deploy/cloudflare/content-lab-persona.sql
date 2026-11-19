CREATE INDEX IF NOT EXISTS idx_content_lab_runs_persona_posts
  ON content_lab_runs (json_extract(body,'$.product_id'), json_extract(body,'$.channel'), started_at DESC)
  WHERE state='completed';

CREATE TABLE IF NOT EXISTS content_lab_persona_tests (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  spec TEXT NOT NULL,
  budget_micro INTEGER NOT NULL,
  accounted_micro INTEGER NOT NULL DEFAULT 0,
  reserved_micro INTEGER NOT NULL DEFAULT 0,
  cursor INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_content_lab_persona_tests_started
  ON content_lab_persona_tests (started_at DESC);

CREATE TABLE IF NOT EXISTS content_lab_persona_batches (
  test_id TEXT NOT NULL REFERENCES content_lab_persona_tests(id),
  first_idx INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (test_id, first_idx)
);
