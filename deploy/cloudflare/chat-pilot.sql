CREATE TABLE IF NOT EXISTS cmo_chat_events (
 id TEXT PRIMARY KEY,
 store_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 request_hash TEXT NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body))
);
CREATE INDEX IF NOT EXISTS cmo_chat_events_store_time ON cmo_chat_events(store_id,created_at);
