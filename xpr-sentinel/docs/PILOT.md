# Shadow pilot & separate-VPS deployment

XPR Sentinel runs **observe-and-alert only**. Shadow mode adds pilot guardrails on top:
alerts are prefixed `[SHADOW]`, routed only to a test destination, never page production
responders, never invoke containment, and never publish classifications externally. The
service **fails closed** (refuses to start) if `ALLOW_TRANSACTION_BROADCAST`,
`ALLOW_AUTOMATED_CONTAINMENT`, or `DOMAIN_DIRECT_FETCH` is set true.

## Target VPS (dedicated — NOT on a validator / BP / RPC host)
- Ubuntu 24.04 LTS, 2 vCPU, 4 GB RAM, 40 GB **encrypted** storage
- Docker Engine + Compose plugin
- UTC clock with NTP (`timedatectl set-ntp true`)
- Restricted admin access (SSH key only; no password)
- No public PostgreSQL port; API bound to localhost (reach via SSH tunnel or VPN)

## Firewall (reference: `deploy/firewall-ufw.sh <admin-ip>`)
- default deny inbound, allow outbound (Hyperion RPC egress over HTTPS)
- allow SSH (22) from your admin IP only
- do NOT open 8080 (API is localhost-only) or 5432 (PostgreSQL internal-only)

## Environment checklist (`deploy/.env.production.example` → VPS `deploy/.env`)
- `POSTGRES_PASSWORD` (strong, random; internal only)
- `SENTINEL_ENV=shadow`, `ALERT_MODE=test`
- `ALLOW_TRANSACTION_BROADCAST=false`, `ALLOW_AUTOMATED_CONTAINMENT=false`, `DOMAIN_DIRECT_FETCH=false`
- `XPR_TEST_ALERT_WEBHOOK_URL=` your private test destination (never a prod responder channel)
- `BACKUP_RETENTION_DAYS=14`, `XPR_EVIDENCE_DIR=/app/evidence`, `LOG_LEVEL=info`

## Pilot start / stop
```bash
# on the VPS, from the repo root, with deploy/.env present:
docker compose --env-file deploy/.env -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --build
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml ps
./deploy/healthcheck.sh http://127.0.0.1:8080         # expect live+ready, Mode: SHADOW
# stop / teardown:
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml down          # keep volumes (pgdata/evidence/backups)
```

## Test-webhook procedure
1. Set `XPR_TEST_ALERT_WEBHOOK_URL` to a private test endpoint (e.g. a scratch Slack webhook or requestbin).
2. Start in shadow mode. In shadow/test, only console + JSON + this test webhook receive alerts;
   Slack/Telegram/PagerDuty production sinks are never wired.
3. Verify delivery by watching the test endpoint; every alert reason is prefixed `[SHADOW]`.

## 48-hour pilot report
```bash
# run for the full window (48h) against the running service, sampling every 30s:
BASE=http://127.0.0.1:8080 DURATION_SEC=172800 SAMPLE_INTERVAL_SEC=30 npm run pilot-report > pilot-48h.json
```
The report measures: uptime, restarts, raw vs unique actions, duplicate ratio by reason/endpoint,
endpoint failures/failovers, wrong-chain rejections, head & LIB lag (median/p95/max), incidents by
rule/severity, scam campaigns by classification, alerts delivered/failed, evidence bundle failures,
cursor rewinds, memory. Host-only metrics (DB size, container CPU/mem, evidence count) are emitted
with the exact command to collect them on the VPS. It reports ONLY the sampled window — it never
fabricates results.

### Pilot gates
| Gate | Target |
|------|--------|
| Uptime | ≥ 99.5% |
| p95 head ingestion lag | ≤ 5 s (≈ ≤ 10 blocks @ 0.5 s) |
| Evidence manifest failures | 0 |
| Duplicate critical alerts | 0 |
| Wrong-chain acceptance | 0 |
| Prohibited actions | 0 |
| Unexplained cursor rewinds | 0 |
| Critical webhook loss | 0 |

## Upgrade / rollback
```bash
# upgrade: pull new code, rebuild, recreate (DB migrations are idempotent and run via the migrate service)
git fetch && git checkout <new-tag> && docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --build
# rollback: check out the previous tag/commit and rebuild; the schema is backward-compatible within Phase 1
git checkout <previous-tag> && docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --build
```
Cursor + dedup live in PostgreSQL, so upgrades/rollbacks resume without duplicate alerts.

## Backup / restore
- Nightly logical backups run automatically (`pgbackup` service → `backups` volume, `deploy/backup.sh`, retention `BACKUP_RETENTION_DAYS`).
- Manual backup: `docker compose exec pgbackup /usr/local/bin/backup.sh`
- Restore: copy a chosen `sentinel-*.sql.gz` into the `pgbackup` container and run `deploy/restore.sh <file>`.

## Evidence retention
Evidence bundles persist to the `evidence` volume (`XPR_EVIDENCE_DIR`). Rotate/retain per policy
(e.g. archive off-box weekly). Bundles are immutable and hash-manifested; never edit in place.
