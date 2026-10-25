CREATE TABLE IF NOT EXISTS content_policy_state (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS content_policy_versions (revision INTEGER PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS content_generations (
 id TEXT PRIMARY KEY, store_id TEXT NOT NULL, product_id TEXT,
 context_id TEXT REFERENCES contexts(id), revision INTEGER NOT NULL,
 idempotency_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS content_attempts (
 generation_id TEXT NOT NULL REFERENCES content_generations(id), attempt INTEGER NOT NULL,
 body TEXT NOT NULL, PRIMARY KEY(generation_id,attempt)
);
CREATE TABLE IF NOT EXISTS content_draft_versions (
 id TEXT PRIMARY KEY, generation_id TEXT NOT NULL REFERENCES content_generations(id),
 parent_version_id TEXT REFERENCES content_draft_versions(id),
 idempotency_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS content_publications (
 id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES content_draft_versions(id),
 idempotency_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS content_generations_store ON content_generations(store_id,product_id);
CREATE INDEX IF NOT EXISTS content_draft_generation ON content_draft_versions(generation_id);
