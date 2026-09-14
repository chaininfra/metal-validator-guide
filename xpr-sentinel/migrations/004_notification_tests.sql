-- XPR Sentinel — synthetic notification-test audit records. Additive + idempotent.
-- Synthetic connectivity tests are NOT detections: they are stored here, separately from
-- `detections` / `notifications`, so they can never enter incident/detection correlation,
-- affect severity metrics, trigger evidence bundles, or be promoted through the lifecycle.
-- Ids are namespaced ('synthtest-…') and disjoint from detection ids ('det:…').
CREATE TABLE IF NOT EXISTS notification_tests (
  id               TEXT PRIMARY KEY,          -- 'synthtest-<ts>-<rand>'
  environment      TEXT NOT NULL,
  generated_at     TIMESTAMPTZ NOT NULL,
  channels         TEXT[] NOT NULL DEFAULT '{}',
  delivery_result  TEXT NOT NULL,             -- delivered | failed | suppressed_* | shadow_local_only
  detail           TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notification_tests_generated_idx ON notification_tests (generated_at DESC);
