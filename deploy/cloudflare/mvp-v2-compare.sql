CREATE TABLE IF NOT EXISTS mvp_v2_comparisons (
 cache_key TEXT PRIMARY KEY,
 provider TEXT NOT NULL CHECK(provider IN ('jev','gpt')),
 product_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','completed','failed')),
 result TEXT,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mvp_v2_comparisons_created ON mvp_v2_comparisons(created_at);
