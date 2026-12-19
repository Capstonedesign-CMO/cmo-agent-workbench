-- Install on WORKBENCH_RUNS. Keep screenshots and PDFs in private object storage.
CREATE TABLE IF NOT EXISTS action_proposals (
 id TEXT PRIMARY KEY, store_id TEXT NOT NULL, product_id TEXT NOT NULL,
 source_key TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(store_id, source_key)
);
CREATE INDEX IF NOT EXISTS action_proposals_store ON action_proposals(store_id, updated_at);
CREATE TABLE IF NOT EXISTS action_proposal_versions (
 proposal_id TEXT NOT NULL REFERENCES action_proposals(id), store_id TEXT NOT NULL,
 revision INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(proposal_id, revision)
);
CREATE TABLE IF NOT EXISTS action_proposal_budget (
 store_id TEXT NOT NULL, day TEXT NOT NULL, operation TEXT NOT NULL,
 used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(store_id, day, operation)
);
