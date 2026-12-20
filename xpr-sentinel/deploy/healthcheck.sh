#!/usr/bin/env bash
# Standalone health probe for the pilot. Exit 0 = healthy, non-zero = problem.
set -euo pipefail
BASE="${1:-http://127.0.0.1:8080}"
live=$(curl -fsS "${BASE}/health/live" || echo '{}')
ready=$(curl -fsS "${BASE}/health/ready" || echo '{}')
echo "live:  ${live}"
echo "ready: ${ready}"
echo "${live}"  | grep -q '"status":"live"'  || { echo "LIVE CHECK FAILED"; exit 1; }
echo "${ready}" | grep -q '"status":"ready"' || { echo "READY CHECK FAILED (no healthy chain-id-valid endpoint?)"; exit 2; }
echo "${ready}" | grep -q 'SHADOW' && echo "mode: SHADOW (expected for pilot)"
# surface a few key metrics
curl -fsS "${BASE}/metrics" | grep -E '^xpr_sentinel_(latest_block|lib_lag_blocks|actions_unique_total|cursor_rewinds_total|evidence_bundle_failures_total) ' || true
echo "OK"
