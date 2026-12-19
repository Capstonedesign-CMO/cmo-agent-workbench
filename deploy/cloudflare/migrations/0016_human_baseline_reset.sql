-- Retain every earlier counter; a reset starts a new measurement epoch.
ALTER TABLE human_baseline_links ADD COLUMN tracking_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE human_baseline_links ADD COLUMN reset_enabled INTEGER NOT NULL DEFAULT 0;
CREATE TABLE human_baseline_period_daily (
 link_id TEXT NOT NULL REFERENCES human_baseline_links(link_id),
 epoch INTEGER NOT NULL CHECK(epoch>=0),
 date TEXT NOT NULL,
 requests INTEGER NOT NULL DEFAULT 0,
 qualified_clicks INTEGER NOT NULL DEFAULT 0,
 excluded INTEGER NOT NULL DEFAULT 0,
 unmeasurable INTEGER NOT NULL DEFAULT 0,
 repeats INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(link_id,epoch,date)
);
CREATE TABLE human_baseline_resets (
 reset_id TEXT PRIMARY KEY,
 link_id TEXT NOT NULL REFERENCES human_baseline_links(link_id),
 from_epoch INTEGER NOT NULL,
 to_epoch INTEGER NOT NULL,
 previous_started_at TEXT NOT NULL,
 reset_at TEXT NOT NULL,
 reason TEXT NOT NULL,
 UNIQUE(link_id,to_epoch)
);
