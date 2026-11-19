CREATE TABLE IF NOT EXISTS collector_archive (
  snapshot_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('manifest', 'product', 'customers')),
  record_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  body_gzip BLOB NOT NULL,
  PRIMARY KEY(snapshot_id,kind,record_key)
);
