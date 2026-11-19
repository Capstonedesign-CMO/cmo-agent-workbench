-- Derived forecasts only. No changes to collected product/order records.
CREATE TABLE IF NOT EXISTS mvp_v2_forecasts (
  snapshot_id TEXT NOT NULL,
  method TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body)),
  PRIMARY KEY(snapshot_id,method)
);
