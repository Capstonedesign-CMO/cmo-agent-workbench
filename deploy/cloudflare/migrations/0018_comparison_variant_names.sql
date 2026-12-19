-- Preserve stable variant IDs, links, counters and ad history while removing fixed slots.
-- Execute this file as one transaction (D1 query/batch). NO child uses ON DELETE CASCADE.
PRAGMA defer_foreign_keys=ON;
CREATE TABLE ad_comparison_variants_backup AS SELECT * FROM ad_comparison_variants;
CREATE TABLE ad_comparison_variants_next (
 variant_id TEXT PRIMARY KEY,
 comparison_id TEXT NOT NULL REFERENCES ad_comparisons(comparison_id),
 variant TEXT NOT NULL,
 link_id TEXT NOT NULL,
 source_kind TEXT NOT NULL CHECK(source_kind IN ('ai','human')),
 registered_at TEXT NOT NULL,
 display_name TEXT CHECK(display_name IS NULL OR length(display_name) BETWEEN 1 AND 80),
 name_key TEXT,
 name_revision INTEGER NOT NULL DEFAULT 0 CHECK(name_revision>=0),
 UNIQUE(comparison_id,variant),
 UNIQUE(comparison_id,link_id),
 UNIQUE(comparison_id,name_key)
);
INSERT INTO ad_comparison_variants_next(variant_id,comparison_id,variant,link_id,source_kind,registered_at,display_name,name_key)
 SELECT variant_id,comparison_id,variant,link_id,source_kind,registered_at,
 CASE WHEN variant='human' THEN '사람 작성글 Baseline' ELSE variant END,
 CASE WHEN variant='human' THEN '사람 작성글 baseline' ELSE lower(variant) END
 FROM ad_comparison_variants;
DROP TABLE ad_comparison_variants;
ALTER TABLE ad_comparison_variants_next RENAME TO ad_comparison_variants;
CREATE INDEX ad_comparison_link ON ad_comparison_variants(link_id);
CREATE TABLE ad_comparison_variant_names (
 variant_id TEXT NOT NULL REFERENCES ad_comparison_variants(variant_id),
 revision INTEGER NOT NULL,
 display_name TEXT NOT NULL,
 changed_at TEXT NOT NULL,
 PRIMARY KEY(variant_id,revision)
);
INSERT INTO ad_comparison_variant_names(variant_id,revision,display_name,changed_at)
 SELECT variant_id,0,display_name,registered_at FROM ad_comparison_variants;
-- Verify every old identity field in both directions and all foreign keys before commit.
CREATE TABLE ad_comparison_migration_guard(passed INTEGER CHECK(passed=1));
INSERT INTO ad_comparison_migration_guard SELECT CASE WHEN
 NOT EXISTS(SELECT variant_id,comparison_id,variant,link_id,source_kind,registered_at FROM ad_comparison_variants_backup
            EXCEPT SELECT variant_id,comparison_id,variant,link_id,source_kind,registered_at FROM ad_comparison_variants)
 AND NOT EXISTS(SELECT variant_id,comparison_id,variant,link_id,source_kind,registered_at FROM ad_comparison_variants
                EXCEPT SELECT variant_id,comparison_id,variant,link_id,source_kind,registered_at FROM ad_comparison_variants_backup)
 AND NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)
 THEN 1 ELSE 0 END;
DROP TABLE ad_comparison_migration_guard;
DROP TABLE ad_comparison_variants_backup;
-- The guard above checks integrity explicitly before clearing SQLite's deferred DROP bookkeeping.
-- foreign_keys remains enabled; this pragma only affects this migration transaction.
PRAGMA defer_foreign_keys=OFF;
