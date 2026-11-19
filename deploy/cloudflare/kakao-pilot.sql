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
