-- Independent experiment windows never alter publication, baseline or reset history.
CREATE TABLE ad_comparisons (
 comparison_id TEXT PRIMARY KEY,
 store_id TEXT NOT NULL REFERENCES stores(store_id),
 name TEXT NOT NULL,
 product_key TEXT NOT NULL,
 created_at TEXT NOT NULL
);
CREATE TABLE ad_comparison_variants (
 variant_id TEXT PRIMARY KEY,
 comparison_id TEXT NOT NULL REFERENCES ad_comparisons(comparison_id),
 variant TEXT NOT NULL CHECK(variant IN ('A','B','C','C+','D','human')),
 link_id TEXT NOT NULL,
 source_kind TEXT NOT NULL CHECK(source_kind IN ('ai','human')),
 registered_at TEXT NOT NULL,
 UNIQUE(comparison_id,variant),
 UNIQUE(comparison_id,link_id)
);
CREATE INDEX ad_comparison_link ON ad_comparison_variants(link_id);
CREATE TABLE ad_comparison_daily (
 variant_id TEXT NOT NULL REFERENCES ad_comparison_variants(variant_id),
 date TEXT NOT NULL,
 requests INTEGER NOT NULL DEFAULT 0,
 qualified_clicks INTEGER NOT NULL DEFAULT 0,
 excluded INTEGER NOT NULL DEFAULT 0,
 unmeasurable INTEGER NOT NULL DEFAULT 0,
 repeats INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(variant_id,date)
);
CREATE TABLE ad_comparison_ads (
 variant_id TEXT NOT NULL REFERENCES ad_comparison_variants(variant_id),
 date TEXT NOT NULL,
 impressions INTEGER NOT NULL CHECK(impressions>=0),
 ad_link_clicks INTEGER NOT NULL CHECK(ad_link_clicks>=0 AND ad_link_clicks<=impressions),
 revision INTEGER NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(variant_id,date)
);
CREATE TABLE ad_comparison_ad_history (
 variant_id TEXT NOT NULL,
 date TEXT NOT NULL,
 revision INTEGER NOT NULL,
 impressions INTEGER NOT NULL,
 ad_link_clicks INTEGER NOT NULL,
 recorded_at TEXT NOT NULL,
 PRIMARY KEY(variant_id,date,revision),
 FOREIGN KEY(variant_id,date) REFERENCES ad_comparison_ads(variant_id,date)
);
