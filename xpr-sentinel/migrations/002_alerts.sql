-- XPR Sentinel — durable, append-only detection + notification + analyst-label schema.
-- Idempotent (safe to re-run). Additive only; see deploy/DB_RETENTION_AND_ROLLBACK.md
-- for backup, rollback and retention procedure.

-- Every detection decision (delivered OR suppressed) is persisted BEFORE notification
-- routing. Rows are IMMUTABLE: corrections/reclassifications are NEW rows linked via
-- `supersedes`, never UPDATEs. `id` is a source-independent idempotency key so SHIP/Hyperion
-- overlap, reconnects and restarts cannot create duplicate detections.
CREATE TABLE IF NOT EXISTS detections (
  id                     TEXT PRIMARY KEY,           -- source-independent idempotency key
  chain_id               TEXT NOT NULL,
  category               TEXT NOT NULL,              -- 'protocol' | 'scam'
  subject_id             TEXT NOT NULL,              -- incident id or campaign id
  campaign_key           TEXT,                       -- scam campaign grouping key (nullable)
  signal_kind            TEXT NOT NULL,              -- NEW|ESCALATION|UPDATE|PROMOTION|SUPPRESSED
  detected_at            TIMESTAMPTZ NOT NULL,       -- block/first-seen time of the trigger
  block_num              BIGINT,
  trx_id                 TEXT,
  action_ordinal         INTEGER,
  global_sequence        NUMERIC,
  account                TEXT NOT NULL,
  contract               TEXT,
  action                 TEXT,
  token_contract         TEXT,
  token_symbol           TEXT,
  token_precision        INTEGER,
  rule_ids               TEXT[] NOT NULL DEFAULT '{}',
  rule_versions          JSONB NOT NULL DEFAULT '{}'::jsonb,
  severity               TEXT NOT NULL,              -- proposed severity
  classification         TEXT NOT NULL,
  confidence             DOUBLE PRECISION,
  score                  INTEGER NOT NULL DEFAULT 0,
  score_breakdown        JSONB NOT NULL DEFAULT '{}'::jsonb,
  signals                TEXT[] NOT NULL DEFAULT '{}',
  routing_decision       TEXT NOT NULL,              -- delivered|suppressed|deduped|rate_limited|persist_only|kill_switch|failed
  routing_reason         TEXT NOT NULL,              -- reason code
  routing_policy_version TEXT NOT NULL,
  recipient_count        INTEGER,
  event_count            INTEGER,
  dedup_of               TEXT,                       -- canonical detection id if this is an overlap dup
  supersedes             TEXT,                       -- prior detection id this record corrects
  evidence               JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_event           JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS detections_detected_idx ON detections (detected_at DESC);
CREATE INDEX IF NOT EXISTS detections_account_idx  ON detections (account);
CREATE INDEX IF NOT EXISTS detections_subject_idx  ON detections (subject_id);
CREATE INDEX IF NOT EXISTS detections_category_idx ON detections (category, severity);
CREATE INDEX IF NOT EXISTS detections_routing_idx  ON detections (routing_decision);

-- Notification delivery ledger. One row per (detection, channel); idempotent send guard
-- that survives restart/reconnect so a delivered alert is never re-sent. `attempts` and
-- `status` track the delivery lifecycle (operational state, not the immutable decision).
CREATE TABLE IF NOT EXISTS notifications (
  detection_id  TEXT NOT NULL,
  channel       TEXT NOT NULL,               -- 'telegram' | 'webhook' | ...
  status        TEXT NOT NULL,               -- pending|delivered|failed|suppressed
  attempts      INTEGER NOT NULL DEFAULT 0,
  first_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_attempt_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at  TIMESTAMPTZ,
  last_error    TEXT,
  PRIMARY KEY (detection_id, channel)
);
CREATE INDEX IF NOT EXISTS notifications_status_idx ON notifications (status);

-- Analyst feedback labels. Stored SEPARATELY from immutable detections; append-only.
-- A label NEVER mutates a detection and NEVER auto-creates an allowlist.
CREATE TABLE IF NOT EXISTS analyst_labels (
  id            BIGSERIAL PRIMARY KEY,
  detection_id  TEXT NOT NULL,
  label         TEXT NOT NULL,               -- true_positive|false_positive|benign_expected|insufficient_evidence
  reviewer      TEXT NOT NULL,
  reason        TEXT NOT NULL,
  labeled_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS analyst_labels_detection_idx ON analyst_labels (detection_id);
