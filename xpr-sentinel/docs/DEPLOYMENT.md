# Deployment

## Requirements
- Node.js 20+ (built & tested on Node 26). PostgreSQL 16 for production.
- Docker + Docker Compose for the containerized stack.

## Local (no secrets, memory store)
```bash
npm install
npm run typecheck && npm run lint && npm test
npm run dev        # API on :8080, in-memory store
```

## Docker Compose (production default: PostgreSQL)
```bash
export POSTGRES_PASSWORD=change_me_local_only     # or use an .env file
docker compose up -d --build
docker compose ps
curl -s localhost:8080/health/ready
```
Services:
- `postgres` (16-alpine) — **internal only** (`expose: 5432`, never published to the host),
  named volume `pgdata`, healthcheck, cpu/memory limits.
- `migrate` — runs `dist/store/migrate.js` once (applies `migrations/001_init.sql`) then exits.
- `sentinel` — non-root user, `HEALTHCHECK` on `/health/live`, publishes `:8080`, evidence on a
  named volume, `stop_grace_period` for graceful shutdown, cpu/memory limits, `restart: unless-stopped`.

Do **not** publish PostgreSQL. Keep `:8080` behind your own auth/ingress if exposed beyond localhost.

## Configuration & secrets
- Non-secret config: `config/default.json` (mount/override or set `XPR_CONFIG`).
- Secrets via env only (never in config files or images): `.env.example` lists them
  (`XPR_WEBHOOK_URL`, `XPR_SLACK_WEBHOOK_URL`, `XPR_TELEGRAM_*`, `XPR_PAGERDUTY_ROUTING_KEY`,
  `XPR_GSB_KEY`, `XPR_VT_KEY`, `XPR_POSTGRES_URL`). Secrets are redacted from logs and alerts.

## Migrations
```bash
XPR_POSTGRES_URL=postgres://sentinel:pass@host:5432/sentinel npm run migrate
```
Idempotent; safe to re-run. The service refuses to start on PostgreSQL if the schema is missing.

## Restart safety
The resumable cursor (last global_sequence + block) and the dedup set are persisted, so a
restart resumes without duplicate incidents. `SIGINT`/`SIGTERM` trigger graceful shutdown
(persist cursor, close API + DB).

## Kubernetes / Helm-ready
`k8s/` contains a Deployment, Service, and ConfigMap plus a Secret template. Set resource
requests/limits, run the migration as an init container or Job, and keep PostgreSQL private.
See `k8s/README.md`.

## Operational endpoints
- `GET /health/live` — process liveness (always 200 when up).
- `GET /health/ready` — 200 only when ≥1 chain-ID-valid endpoint is healthy.
- `GET /metrics` — Prometheus text.
- `GET /api/v1/incidents[/:id]`, `/api/v1/endpoints`, `/api/v1/rules`.
- `GET /api/v1/scams/{campaigns[/:id],accounts/:a,domains/:d,tokens/:c/:s,feed}`.
All are read-only; non-GET returns 405.

## Prometheus metrics
`xpr_sentinel_latest_block`, `_lib_lag_blocks`, `_endpoint_health{endpoint}`,
`_poll_duration_ms`, `_actions_processed_total`, `_duplicate_actions_total`,
`_rule_evaluations_total`, `_alerts_total{severity}`, `_webhook_failures_total{sink}`,
`_accounting_divergence{protocol,token}`, `_evidence_bundle_failures_total`,
`_scam_campaigns_total`, `_phishing_memos_total`.
