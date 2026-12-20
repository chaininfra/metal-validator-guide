#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  check-fleet-versions: which validators are still behind the approved version?
#
#  Run on ANY one healthy Metal node. It asks that node's peer table
#  (info.peers) what version each listed NodeID is running, so you never have
#  to log in to the other servers.
#
#    ./check-fleet-versions.sh [fleet-file]        (default: ./fleet.txt)
#
#  fleet file: one validator per line, "NodeID-xxxx  optional label"; # comments ok
#  Env: RPC (default http://127.0.0.1:9650), APPROVED_URL, NTFY_URL, NTFY_TOKEN
#  Exit: 0 = everyone on the approved version, 1 = someone behind or unreachable
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

FLEET="${1:-$(dirname "$0")/fleet.txt}"
RPC="${RPC:-http://127.0.0.1:9650}"
APPROVED_URL="${APPROVED_URL:-https://raw.githubusercontent.com/chaininfra/metal-validator-guide/main/approved-version.txt}"
NTFY_URL="${NTFY_URL:-}"; NTFY_TOKEN="${NTFY_TOKEN:-}"

for c in curl jq sort; do command -v "$c" >/dev/null || { echo "missing: $c" >&2; exit 2; }; done
[[ -r "$FLEET" ]] || { echo "fleet file not found: $FLEET" >&2; exit 2; }

rpc() {
  curl -s -m 20 -X POST -H 'content-type:application/json' \
    --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$2\",\"params\":$3}" "$RPC$1"
}

APPROVED="$(curl -fsSL -m 20 "$APPROVED_URL" | tr -d '[:space:]')"
[[ "$APPROVED" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad approved version: '$APPROVED'" >&2; exit 2; }

SELF_ID="$(rpc /ext/info info.getNodeID '{}' | jq -r '.result.nodeID')"
SELF_VER="$(rpc /ext/info info.getNodeVersion '{}' | jq -r '.result.version')"
PEERS="$(rpc /ext/info info.peers '{}')"
[[ "$(jq -r '.result.numPeers // empty' <<<"$PEERS")" != "" ]] || { echo "info.peers failed against $RPC" >&2; exit 2; }

printf '\nApproved version: %s   (checked via %s, %s peers)\n\n' \
  "$APPROVED" "$SELF_ID" "$(jq -r '.result.numPeers' <<<"$PEERS")"
printf '%-12s %-44s %-12s %s\n' STATUS NODE_ID VERSION LABEL
printf '%-12s %-44s %-12s %s\n' ------ ------- ------- -----

bad=(); total=0
while read -r id label; do
  [[ -z "${id:-}" || "$id" == \#* ]] && continue
  total=$((total+1))
  if [[ "$id" == "$SELF_ID" ]]; then
    raw="$SELF_VER"
  else
    raw="$(jq -r --arg id "$id" '.result.peers[] | select(.nodeID==$id) | .version' <<<"$PEERS" | head -1)"
  fi
  ver="$(grep -oE '[0-9]+\.[0-9]+\.[0-9]+' <<<"$raw" | head -1 || true)"
  if [[ -z "$ver" ]]; then
    status="UNREACHABLE"; ver="-"; bad+=("$label ($id): not connected")
  elif [[ "v$ver" == "$APPROVED" ]]; then
    status="OK"
  elif [[ "$(printf '%s\n%s\n' "v$ver" "$APPROVED" | sort -V | tail -1)" == "$APPROVED" ]]; then
    status="BEHIND"; bad+=("$label ($id): v$ver")
  else
    status="AHEAD"
  fi
  printf '%-12s %-44s %-12s %s\n' "$status" "$id" "$( [[ $ver == - ]] && echo - || echo "v$ver")" "${label:-}"
done < "$FLEET"

echo ""
if (( ${#bad[@]} == 0 )); then
  echo "All $total node(s) on $APPROVED."
  exit 0
fi
echo "${#bad[@]} of $total node(s) need attention."
if [[ -n "$NTFY_URL" ]]; then
  auth=(); [[ -n "$NTFY_TOKEN" ]] && auth=(-H "Authorization: Bearer $NTFY_TOKEN")
  printf 'Not on %s:\n%s\n' "$APPROVED" "$(printf '%s\n' "${bad[@]}")" | \
    curl -fsS -m 10 "${auth[@]}" -H "Title: Metal fleet behind $APPROVED" -H "Priority: high" \
         -H "Tags: metal,warning" --data-binary @- "$NTFY_URL" >/dev/null || true
fi
exit 1
