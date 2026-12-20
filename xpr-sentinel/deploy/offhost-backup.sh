#!/usr/bin/env bash
# Copy the newest PostgreSQL backup + latest evidence to a local staging dir for
# OFF-HOST transfer. Does NOT upload anywhere (operator moves it out-of-band).
set -euo pipefail
DEST="${1:-/opt/xpr-sentinel/offhost}"
mkdir -p "$DEST"
sudo docker run --rm -v xpr-sentinel_backups:/b -v "$DEST":/out alpine sh -c \
  'cp "$(ls -1t /b/sentinel-*.sql.gz | head -1)" /out/ 2>/dev/null && echo copied-db-backup'
sudo docker run --rm -v xpr-sentinel_evidence:/e -v "$DEST":/out alpine sh -c \
  'tar czf /out/evidence-$(date -u +%Y%m%dT%H%M%SZ).tar.gz -C /e . 2>/dev/null && echo archived-evidence'
echo "staged in $DEST (transfer off-host manually; nothing uploaded automatically)"
