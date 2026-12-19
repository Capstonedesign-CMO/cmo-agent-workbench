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
