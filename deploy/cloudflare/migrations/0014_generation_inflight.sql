-- Concurrent requests for the same immutable input share one active model run.
-- Finished runs release this slot; historical rows without a fingerprint are unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS generation_inflight_fingerprint
ON generations(json_extract(body,'$.request_fingerprint'))
WHERE json_extract(body,'$.status')='pending' AND json_extract(body,'$.request_fingerprint') IS NOT NULL;

CREATE INDEX IF NOT EXISTS generation_fingerprint_lookup ON generations(json_extract(body,'$.request_fingerprint'));
