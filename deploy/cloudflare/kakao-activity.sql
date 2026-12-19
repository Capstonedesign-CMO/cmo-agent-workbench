CREATE TABLE IF NOT EXISTS kakao_pilot_requests (
 id TEXT PRIMARY KEY, actor_hash TEXT NOT NULL, store_id TEXT NOT NULL,
 created_at TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('decision','content')),
 audience TEXT NOT NULL CHECK(audience IN ('seller','tester','development')),
 delivery TEXT NOT NULL DEFAULT 'prepared', body TEXT NOT NULL CHECK(json_valid(body))
);
CREATE INDEX IF NOT EXISTS kakao_requests_date ON kakao_pilot_requests(created_at,actor_hash);
CREATE TABLE IF NOT EXISTS kakao_content_feedback (
 id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE, actor_hash TEXT NOT NULL,
 created_at TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('posted','unused')),
 body TEXT NOT NULL CHECK(json_valid(body))
);
