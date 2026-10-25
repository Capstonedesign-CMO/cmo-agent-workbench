CREATE TABLE IF NOT EXISTS decisions (
 id TEXT PRIMARY KEY, generation_id TEXT NOT NULL REFERENCES generations(id),
 proposal_id TEXT NOT NULL, product_id TEXT NOT NULL, store_id TEXT NOT NULL,
 idempotency_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS decisions_product ON decisions(store_id,product_id);
CREATE TABLE IF NOT EXISTS executions (
 id TEXT PRIMARY KEY, decision_id TEXT NOT NULL REFERENCES decisions(id),
 product_id TEXT NOT NULL, store_id TEXT NOT NULL, revision INTEGER NOT NULL,
 idempotency_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS executions_product ON executions(store_id,product_id);
CREATE TABLE IF NOT EXISTS execution_verifications (
 id TEXT PRIMARY KEY, execution_id TEXT NOT NULL REFERENCES executions(id),
 idempotency_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS performance_reviews (
 id TEXT PRIMARY KEY, execution_id TEXT NOT NULL REFERENCES executions(id),
 idempotency_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cases (
 id TEXT PRIMARY KEY, performance_review_id TEXT NOT NULL UNIQUE REFERENCES performance_reviews(id),
 execution_id TEXT NOT NULL REFERENCES executions(id), product_id TEXT NOT NULL,
 store_id TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cases_product ON cases(store_id,product_id);
