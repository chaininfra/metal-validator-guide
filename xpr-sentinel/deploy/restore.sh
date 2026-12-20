#!/bin/sh
# Restore a PostgreSQL logical backup. Usage: restore.sh <backup.sql.gz>
# Run from the VPS: docker compose exec -T postgres sh < deploy/restore.sh   (or adapt)
set -eu
FILE="${1:?usage: restore.sh <backup.sql.gz>}"
echo "[restore] restoring ${FILE} into sentinel DB"
gunzip -c "${FILE}" | psql -h postgres -U sentinel -d sentinel
echo "[restore] complete"
