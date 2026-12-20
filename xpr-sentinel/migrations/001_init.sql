-- XPR Sentinel schema (PostgreSQL). Idempotent.

CREATE TABLE IF NOT EXISTS seen_actions (
  key   TEXT PRIMARY KEY,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cursor (
  id                     SMALLINT PRIMARY KEY CHECK (id = 1),
  last_global_sequence   NUMERIC NOT NULL,
  last_block_num         BIGINT NOT NULL,
  updated_at             TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS incidents (
  id          TEXT PRIMARY KEY,
  chain_id    TEXT NOT NULL,
  account     TEXT NOT NULL,
  protocol    TEXT NOT NULL,
  severity    TEXT NOT NULL,
  score       INTEGER NOT NULL,
  status      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL,
  doc         JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS incidents_created_idx ON incidents (created_at DESC);
CREATE INDEX IF NOT EXISTS incidents_account_idx ON incidents (account);
CREATE INDEX IF NOT EXISTS incidents_severity_idx ON incidents (severity);

CREATE TABLE IF NOT EXISTS endpoint_health (
  name        TEXT NOT NULL,
  url         TEXT NOT NULL,
  healthy     BOOLEAN NOT NULL,
  chain_id_ok BOOLEAN NOT NULL,
  head_block  BIGINT NOT NULL,
  lib_block   BIGINT NOT NULL,
  latency_ms  INTEGER NOT NULL,
  score       DOUBLE PRECISION NOT NULL,
  last_check  TIMESTAMPTZ NOT NULL,
  last_error  TEXT
);
