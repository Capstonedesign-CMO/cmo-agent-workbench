-- Human-authored comparison posts are not AI generations or seller executions.
CREATE TABLE IF NOT EXISTS human_baseline_links (
 link_id TEXT PRIMARY KEY CHECK(length(link_id)=32),
 store_id TEXT NOT NULL REFERENCES stores(store_id),
 product_id TEXT NOT NULL,
 channel_product_id TEXT NOT NULL,
 product_name TEXT NOT NULL,
 channel TEXT NOT NULL CHECK(channel IN ('blog','threads','x','daangn')),
 label TEXT NOT NULL,
 destination_url TEXT NOT NULL,
 created_at TEXT NOT NULL,
 measurement_started_at TEXT NOT NULL,
 published_at TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled'))
);
CREATE TABLE IF NOT EXISTS human_baseline_daily (
 link_id TEXT NOT NULL REFERENCES human_baseline_links(link_id),
 date TEXT NOT NULL,
 requests INTEGER NOT NULL DEFAULT 0,
 qualified_clicks INTEGER NOT NULL DEFAULT 0,
 excluded INTEGER NOT NULL DEFAULT 0,
 unmeasurable INTEGER NOT NULL DEFAULT 0,
 repeats INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(link_id,date)
);
CREATE INDEX IF NOT EXISTS human_baseline_store ON human_baseline_links(store_id,created_at);
