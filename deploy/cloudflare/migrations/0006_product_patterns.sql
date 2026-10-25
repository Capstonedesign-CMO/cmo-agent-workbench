CREATE TABLE IF NOT EXISTS product_pattern_runs (
 id TEXT PRIMARY KEY, snapshot_id TEXT NOT NULL, product_id TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_product_pattern_snapshot_product ON product_pattern_runs(snapshot_id,product_id);
