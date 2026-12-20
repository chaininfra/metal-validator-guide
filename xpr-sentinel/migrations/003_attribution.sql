-- XPR Sentinel — trace-based attribution. Additive + idempotent.
-- Adds an attribution JSONB to each detection (initiator, method, confidence, root action,
-- inline path, transfer parties) and an append-only enrichment table for later Hyperion/SHIP
-- attribution enrichment that must NOT mutate the immutable detection record.

ALTER TABLE detections ADD COLUMN IF NOT EXISTS attribution JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Linked, append-only enrichment records. A Hyperion fallback that later resolves attribution
-- the SHIP-less original lacked appends a row here rather than overwriting the detection.
CREATE TABLE IF NOT EXISTS detection_enrichments (
  id            BIGSERIAL PRIMARY KEY,
  detection_id  TEXT NOT NULL,
  source        TEXT NOT NULL,             -- 'ship' | 'hyperion'
  kind          TEXT NOT NULL,             -- 'attribution'
  data          JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS detection_enrichments_detection_idx ON detection_enrichments (detection_id);
