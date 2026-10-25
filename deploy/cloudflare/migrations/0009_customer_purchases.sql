CREATE TABLE IF NOT EXISTS collector_customer_batches (
  snapshot_id TEXT NOT NULL REFERENCES collector_snapshots(id),
  batch_index INTEGER NOT NULL,
  row_count INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY(snapshot_id,batch_index)
);
CREATE TABLE IF NOT EXISTS customer_purchases (
  snapshot_id TEXT NOT NULL REFERENCES collector_snapshots(id),
  line_ref TEXT NOT NULL,
  customer_ref TEXT,
  order_ref TEXT,
  product_id TEXT NOT NULL,
  payment_date TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY(snapshot_id,line_ref)
);
CREATE INDEX IF NOT EXISTS customer_purchases_product ON customer_purchases(snapshot_id,product_id);
CREATE INDEX IF NOT EXISTS customer_purchases_customer ON customer_purchases(snapshot_id,customer_ref);
