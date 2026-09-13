#!/usr/bin/env bash
# Hourly ops: disk thresholds (warn 70% / crit 85%), backup integrity, and
# routine-data retention. NEVER deletes critical incident evidence.
set -euo pipefail
LOG=/opt/xpr-sentinel/ops.log
ts(){ date -u +%Y-%m-%dT%H:%M:%SZ; }
say(){ echo "$(ts) $*" | tee -a "$LOG"; }

# --- disk usage thresholds ---
USE=$(df --output=pcent / | tail -1 | tr -dc '0-9')
if   [ "$USE" -ge 85 ]; then say "DISK CRITICAL: ${USE}% >= 85%";
elif [ "$USE" -ge 70 ]; then say "DISK WARNING: ${USE}% >= 70%";
else say "disk ok: ${USE}%"; fi

# --- verify newest PostgreSQL backup (gzip integrity) ---
NEWEST=$(sudo docker run --rm -v xpr-sentinel_backups:/b alpine sh -c 'ls -1t /b/sentinel-*.sql.gz 2>/dev/null | head -1' || true)
if [ -n "${NEWEST:-}" ]; then
  if sudo docker run --rm -v xpr-sentinel_backups:/b alpine gzip -t "$NEWEST" 2>/dev/null; then
    say "backup integrity OK: $(basename "$NEWEST")";
  else say "BACKUP INTEGRITY FAILED: $(basename "$NEWEST")"; fi
else say "no backup found yet"; fi

# --- routine retention: prune dedup ledger rows well below LIB (keep 7 days).
# Incidents and evidence bundles are NEVER pruned here. ---
RET_DAYS="${SEEN_RETENTION_DAYS:-7}"
sudo docker exec xpr-sentinel-postgres-1 psql -U sentinel -d sentinel -tAc \
  "DELETE FROM seen_actions WHERE seen_at < now() - interval '${RET_DAYS} days';" >/dev/null 2>&1 \
  && say "pruned seen_actions older than ${RET_DAYS}d (incidents/evidence untouched)" \
  || say "seen_actions prune skipped (db not ready)"

# --- evidence retention note (bundles are immutable; archive off-host per policy) ---
EVCOUNT=$(sudo docker run --rm -v xpr-sentinel_evidence:/e alpine sh -c 'ls -1 /e 2>/dev/null | wc -l' || echo 0)
say "evidence bundles retained: ${EVCOUNT} (critical evidence never auto-deleted)"
