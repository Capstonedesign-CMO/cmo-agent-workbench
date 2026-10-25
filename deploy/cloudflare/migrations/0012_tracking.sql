CREATE TABLE tracking_links (
 link_id TEXT PRIMARY KEY,
 generation_id TEXT NOT NULL UNIQUE REFERENCES content_generations(id),
 store_id TEXT NOT NULL REFERENCES stores(store_id),
 product_id TEXT,
 channel TEXT NOT NULL CHECK(channel IN ('blog','threads','x','daangn')),
 destination_url TEXT NOT NULL,
 created_at TEXT NOT NULL,
 publication_id TEXT UNIQUE REFERENCES publications(publication_id),
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','disabled'))
);
CREATE TABLE tracking_daily (
 link_id TEXT NOT NULL REFERENCES tracking_links(link_id),
 date TEXT NOT NULL,
 requests INTEGER NOT NULL DEFAULT 0,
 qualified_clicks INTEGER NOT NULL DEFAULT 0,
 excluded INTEGER NOT NULL DEFAULT 0,
 unmeasurable INTEGER NOT NULL DEFAULT 0,
 repeats INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(link_id,date)
);
CREATE TABLE tracking_dedup (token TEXT PRIMARY KEY,expires_at TEXT NOT NULL);
CREATE INDEX tracking_dedup_expiry ON tracking_dedup(expires_at);
-- Extend the existing observation contract without changing IDs or relations.
CREATE TABLE channel_observations_next (channel_observation_id TEXT PRIMARY KEY,publication_id TEXT NOT NULL REFERENCES publications(publication_id),metric_code TEXT NOT NULL CHECK(metric_code IN ('views','clicks','reactions')),value TEXT NOT NULL,unit TEXT NOT NULL,window_json TEXT NOT NULL,source TEXT NOT NULL CHECK(source IN ('seller','import','channel_api','tracking_link')),collected_at TEXT NOT NULL,evidence TEXT NOT NULL,idempotency_key TEXT NOT NULL UNIQUE);
INSERT INTO channel_observations_next SELECT * FROM channel_observations;
DROP TABLE channel_observations;
ALTER TABLE channel_observations_next RENAME TO channel_observations;
-- Publication and activation are atomic with the original publication triggers.
CREATE TRIGGER tracking_publication_insert AFTER INSERT ON content_publications
WHEN json_extract(NEW.body,'$.tracking_ref') IS NOT NULL BEGIN
 UPDATE tracking_links SET publication_id=NEW.id,status='active' WHERE link_id=json_extract(NEW.body,'$.tracking_ref') AND generation_id=json_extract(NEW.body,'$.generation_id') AND publication_id IS NULL;
END;
CREATE TRIGGER tracking_publication_link AFTER INSERT ON publications BEGIN
 UPDATE publications SET tracking_ref=(SELECT json_extract(body,'$.tracking_ref') FROM content_publications WHERE id=NEW.publication_id) WHERE publication_id=NEW.publication_id;
END;
CREATE TRIGGER tracking_publication_guard BEFORE INSERT ON content_publications
WHEN json_extract(NEW.body,'$.tracking_ref') IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM tracking_links WHERE link_id=json_extract(NEW.body,'$.tracking_ref') AND generation_id=json_extract(NEW.body,'$.generation_id') AND publication_id IS NULL
) BEGIN SELECT RAISE(ABORT,'tracking link already bound'); END;
