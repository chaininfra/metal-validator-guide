# Detection Persistence — Migration, Backup, Rollback & Retention

Migration `002_alerts.sql` adds three append-only tables — `detections`, `notifications`,
`analyst_labels` — used to durably persist every detection decision (delivered OR suppressed)
BEFORE notification routing. The migration is **additive and idempotent** (`CREATE TABLE IF NOT
EXISTS`, `CREATE INDEX IF NOT EXISTS`); it never alters or drops existing tables and is safe to
re-run.

## Apply (safe, no ingestion interruption)

Migrations run in lexical order via the built-in runner (applies every `migrations/*.sql`):

```
# inside the sentinel image / repo, with XPR_POSTGRES_URL set:
npm run migrate
```

Or apply the single file directly against the running database (no image needed):

```
docker compose exec -T postgres psql -U sentinel -d sentinel < migrations/002_alerts.sql
```

The application's `PostgresStore.init()` verifies the `detections` table exists and fails fast
with a clear message if the migration has not been applied — so always migrate BEFORE deploying
the image that expects it.

## Backup (take before any migration/deploy)

A full logical backup:

```
docker compose exec -T postgres pg_dump -U sentinel -d sentinel -Fc -f /tmp/sentinel_pre_002.dump
docker compose cp postgres:/tmp/sentinel_pre_002.dump ./backups/sentinel_pre_002.dump
```

The stack also runs a nightly `pgbackup` service (`pg_dump` into the `backups` volume, 14-day
retention) — see `deploy/docker-compose.prod.yml`. Migration `002` is additive, so the nightly
backup already covers rollback needs; the explicit dump above is belt-and-suspenders.

## Rollback

Because `002` only ADDS tables, rolling back the *schema* cannot lose pre-existing data. To
remove the new tables (e.g. to redeploy the prior image, which does not require them):

```
docker compose exec -T postgres psql -U sentinel -d sentinel -c \
  "DROP TABLE IF EXISTS analyst_labels; DROP TABLE IF EXISTS notifications; DROP TABLE IF EXISTS detections;"
```

Then deploy the prior image (digest recorded in the deployment report). The prior image does not
read these tables, so dropping them is safe. To restore a full snapshot instead:

```
docker compose exec -T postgres pg_restore -U sentinel -d sentinel --clean /tmp/sentinel_pre_002.dump
```

## Immutability & corrections

- `detections` rows are **immutable**. Reclassifications/corrections are **new** rows linked via
  `supersedes`; the original decision is never overwritten or deleted.
- `analyst_labels` are stored **separately** from detections and are **append-only**; a label
  never mutates a detection and never auto-creates an allowlist.
- `notifications` tracks delivery lifecycle per `(detection_id, channel)` — operational state
  (attempts/status), the durable idempotency guard that prevents re-sending after restart.

## Retention

- Default: **retain indefinitely**. These tables are the audit system of record; there is no
  automatic deletion in the migration.
- `analyst_labels` and any `supersedes` chains must be retained for the life of the audit trail.
- If storage pressure requires pruning, prune only `detections` older than a documented horizon
  whose `routing_decision = 'persist_only'` AND that carry no `analyst_labels` and are not
  referenced by a `supersedes` chain. `notifications` for pruned detections may be pruned with
  them. Delivered/CRITICAL detections and anything analyst-labeled must be kept.
- Sizing note: `detections` grows with distinct detection *decisions* (not per action);
  `seen_actions` (the high-volume table) remains the dedup ledger and is unaffected by this change.
