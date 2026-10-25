CREATE TABLE IF NOT EXISTS product_pattern_jobs (
 id TEXT PRIMARY KEY,
 snapshot_id TEXT NOT NULL,
 product_id TEXT NOT NULL,
 status TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0,
 next_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 error_code TEXT,
 run_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_pattern_jobs_next ON product_pattern_jobs(status,next_at);
CREATE INDEX IF NOT EXISTS idx_pattern_jobs_snapshot ON product_pattern_jobs(snapshot_id,status);
CREATE TABLE IF NOT EXISTS product_seller_state (
 product_id TEXT PRIMARY KEY,
 revision INTEGER NOT NULL,
 body TEXT NOT NULL
);
