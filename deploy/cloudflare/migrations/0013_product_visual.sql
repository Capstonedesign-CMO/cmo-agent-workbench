CREATE TABLE IF NOT EXISTS product_visual_runs (
 id TEXT PRIMARY KEY,
 store_id TEXT NOT NULL DEFAULT 'imwood',
 product_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('running','completed','failed')),
 body TEXT NOT NULL CHECK(json_valid(body)),
 FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,product_id)
);
CREATE INDEX IF NOT EXISTS product_visual_product ON product_visual_runs(product_id,status);
