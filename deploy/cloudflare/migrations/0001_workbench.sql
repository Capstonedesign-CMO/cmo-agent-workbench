CREATE TABLE IF NOT EXISTS contexts (id TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS generations (id TEXT PRIMARY KEY, context_id TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS generations_context ON generations(context_id);
CREATE TABLE IF NOT EXISTS generation_attempts (
  generation_id TEXT NOT NULL REFERENCES generations(id), attempt INTEGER NOT NULL,
  body TEXT NOT NULL, PRIMARY KEY (generation_id, attempt)
);
CREATE TABLE IF NOT EXISTS material_jobs (
  id TEXT PRIMARY KEY, product_ref TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS material_jobs_product ON material_jobs(product_ref);
CREATE TABLE IF NOT EXISTS product_fact_artifacts (id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES material_jobs(id), body TEXT NOT NULL);
