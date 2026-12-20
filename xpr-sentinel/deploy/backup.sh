#!/bin/sh
# PostgreSQL logical backup with retention. Invoked by the pgbackup service.
set -eu
TS=$(date -u +%Y%m%dT%H%M%SZ)
OUT="/backups/sentinel-${TS}.sql.gz"
echo "[backup] dumping to ${OUT}"
pg_dump -h postgres -U sentinel -d sentinel | gzip > "${OUT}"
echo "[backup] pruning older than ${RETENTION_DAYS:-14} days"
find /backups -name 'sentinel-*.sql.gz' -mtime "+${RETENTION_DAYS:-14}" -delete || true
echo "[backup] done; current backups:"; ls -1 /backups | tail -5
