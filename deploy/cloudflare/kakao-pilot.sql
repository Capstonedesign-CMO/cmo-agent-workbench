-- Also apply chat-pilot.sql to create the shared seller-confirmed event table.
CREATE TABLE IF NOT EXISTS kakao_pilot_sessions (
 actor_hash TEXT PRIMARY KEY,
 version INTEGER NOT NULL DEFAULT 0,
 body TEXT NOT NULL CHECK(json_valid(body)),
 updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kakao_qa_jobs (
 id TEXT PRIMARY KEY,
 actor_hash TEXT NOT NULL,
 day TEXT NOT NULL,
 created_at TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','done','failed')),
 answer TEXT
);
CREATE INDEX IF NOT EXISTS kakao_qa_actor_time ON kakao_qa_jobs(actor_hash,created_at);
CREATE INDEX IF NOT EXISTS kakao_qa_day ON kakao_qa_jobs(day);

CREATE TABLE IF NOT EXISTS kakao_content_jobs (
 id TEXT PRIMARY KEY,
 actor_hash TEXT NOT NULL,
 product_id TEXT NOT NULL,
 channel TEXT NOT NULL,
 created_at TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('queued','running','done','failed')),
 output TEXT CHECK(output IS NULL OR json_valid(output))
);
CREATE INDEX IF NOT EXISTS kakao_content_actor ON kakao_content_jobs(actor_hash,created_at);

-- Request history and seller-confirmed publication feedback.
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
CREATE TABLE IF NOT EXISTS kakao_seller_feedback (
 id TEXT PRIMARY KEY,
 actor_hash TEXT NOT NULL,
 store_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 audience TEXT NOT NULL CHECK(audience IN ('seller','tester','development')),
 topic TEXT NOT NULL CHECK(topic IN ('decision','content','experience')),
 body TEXT NOT NULL CHECK(json_valid(body))
);
CREATE INDEX IF NOT EXISTS kakao_seller_feedback_date ON kakao_seller_feedback(created_at,actor_hash);
