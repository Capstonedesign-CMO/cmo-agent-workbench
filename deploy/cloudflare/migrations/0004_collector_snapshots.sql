CREATE TABLE IF NOT EXISTS collector_snapshots (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('uploading','published')),
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS collector_products (
  snapshot_id TEXT NOT NULL REFERENCES collector_snapshots(id),
  product_id TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY(snapshot_id, product_id)
);
CREATE TABLE IF NOT EXISTS collector_active (
  store_id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES collector_snapshots(id)
);
