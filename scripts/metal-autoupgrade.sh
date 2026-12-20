#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  metal-autoupgrade: unattended, health-checked MetalGo upgrade with rollback
#
#  Normally run by the systemd timer that install-autoupdate.sh sets up. It
#  reads the "approved version" published in the guide repo and, if this node
#  is behind, upgrades it. Binaries only ever come from the official
#  MetalBlockchain/metalgo GitHub releases and are sha256-verified against
#  the digest GitHub publishes for the asset.
#
#  Usage (as root):
#    metal-autoupgrade                 upgrade to the approved version if behind
#    metal-autoupgrade --check         show current vs approved, change nothing
#                                      (exit 0 = up to date, 10 = behind)
#    metal-autoupgrade --version v1.14.2   upgrade to a specific release
#    metal-autoupgrade --force         run even if the service is stopped
#    metal-autoupgrade --allow-downgrade   permit moving to an older release
#
#  Config: /etc/metal-autoupgrade.conf (all optional, see install-autoupdate.sh)
# ─────────────────────────────────────────────────────────────────────────────
set -Eeuo pipefail

CONF=/etc/metal-autoupgrade.conf
# Defaults (overridable in $CONF)
APPROVED_URL="https://raw.githubusercontent.com/chaininfra/metal-validator-guide/main/approved-version.txt"
SERVICE="metalgo"
RPC="http://127.0.0.1:9650"
METALGO_BIN=""                 # auto-detected from the systemd unit if empty
HEALTH_TIMEOUT=1800            # seconds to wait for healthy + bootstrapped
ALLOW_PRERELEASE=0
NTFY_URL=""                    # e.g. https://ntfy.sh/my-validator-alerts
NTFY_TOKEN=""
NODE_LABEL="$(hostname)"
GH_REPO="MetalBlockchain/metalgo"   # fixed on purpose: never configurable remotely

# shellcheck disable=SC1090
[[ -r "$CONF" ]] && source "$CONF"

MODE="upgrade"; TARGET=""; FORCE=0; ALLOW_DOWNGRADE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --check) MODE="check" ;;
    --version) TARGET="${2:-}"; shift ;;
    --force) FORCE=1 ;;
    --allow-downgrade) ALLOW_DOWNGRADE=1 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

log()  { echo "[metal-autoupgrade] $*"; }
die()  { log "ERROR: $*"; notify "FAILED: $*" high; exit 1; }
notify() {
  local msg="$1" prio="${2:-default}"
  [[ -z "$NTFY_URL" ]] && return 0
  local auth=()
  [[ -n "$NTFY_TOKEN" ]] && auth=(-H "Authorization: Bearer $NTFY_TOKEN")
  curl -fsS -m 10 "${auth[@]}" -H "Title: Metal node ${NODE_LABEL}" \
       -H "Priority: ${prio}" -H "Tags: metal,upgrade" -d "$msg" "$NTFY_URL" >/dev/null 2>&1 || true
}

[[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 2; }
for c in curl jq tar sha256sum systemctl flock sort; do
  command -v "$c" >/dev/null || { echo "missing dependency: $c" >&2; exit 2; }
done

exec 9>/run/metal-autoupgrade.lock
flock -n 9 || { log "another run is in progress, exiting"; exit 0; }

# ── Locate the installed binary ──────────────────────────────────────────────
if [[ -z "$METALGO_BIN" ]]; then
  METALGO_BIN="$(systemctl show -p ExecStart --value "$SERVICE" 2>/dev/null \
                 | sed -n 's/.*path=\([^ ;]*\).*/\1/p' | head -1)"
fi
[[ -n "$METALGO_BIN" && -x "$METALGO_BIN" ]] \
  || die "cannot find metalgo binary (set METALGO_BIN in $CONF)"
RUN_USER="$(systemctl show -p User --value "$SERVICE" 2>/dev/null)"
RUN_USER="${RUN_USER:-$(stat -c %U "$METALGO_BIN")}"

bin_version() {  # prints e.g. v1.14.2
  local v
  v="$("$1" --version 2>/dev/null | grep -oE 'metalgo/[0-9]+\.[0-9]+\.[0-9]+' | head -1)" || true
  [[ -n "$v" ]] && echo "v${v#metalgo/}"
}
CURRENT="$(bin_version "$METALGO_BIN")" || true
[[ -n "$CURRENT" ]] || die "could not read version from $METALGO_BIN"

# ── Work out the target version ──────────────────────────────────────────────
if [[ -z "$TARGET" ]]; then
  TARGET="$(curl -fsSL -m 20 "$APPROVED_URL" | tr -d '[:space:]')" \
    || die "could not fetch approved version from $APPROVED_URL"
fi
[[ "$TARGET" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "invalid version string: '$TARGET'"

newest() { printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1; }

log "node=$NODE_LABEL binary=$METALGO_BIN current=$CURRENT target=$TARGET"
if [[ "$CURRENT" == "$TARGET" ]]; then
  log "up to date"; exit 0
fi
if [[ "$(newest "$CURRENT" "$TARGET")" == "$CURRENT" && $ALLOW_DOWNGRADE -eq 0 ]]; then
  log "target $TARGET is older than running $CURRENT; refusing (use --allow-downgrade)"
  exit 0
fi
if [[ "$MODE" == "check" ]]; then
  log "BEHIND: $CURRENT -> $TARGET available"; exit 10
fi
if ! systemctl is-active --quiet "$SERVICE" && [[ $FORCE -eq 0 ]]; then
  log "service $SERVICE is not running; skipping (use --force to upgrade anyway)"
  notify "Skipped upgrade to $TARGET: $SERVICE is stopped" default
  exit 0
fi

# ── Health helpers ───────────────────────────────────────────────────────────
rpc() {  # rpc <path> <method> [params-json]
  local params="${3:-}"
  [[ -n "$params" ]] || params='{}'
  curl -s -m 10 -X POST -H 'content-type:application/json' \
    --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$2\",\"params\":$params}" "$RPC$1" 2>/dev/null
}
is_healthy() {
  systemctl is-active --quiet "$SERVICE" || return 1
  [[ "$(rpc /ext/health health.health | jq -r '.result.healthy // false' 2>/dev/null)" == "true" ]] || return 1
  local ch
  for ch in P X C; do
    [[ "$(rpc /ext/info info.isBootstrapped "{\"chain\":\"$ch\"}" \
          | jq -r '.result.isBootstrapped // false' 2>/dev/null)" == "true" ]] || return 1
  done
}
wait_healthy() {
  local deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
  while (( $(date +%s) < deadline )); do
    is_healthy && return 0
    sleep 20
  done
  return 1
}
stop_service() {
  # Graceful stop (SIGTERM via systemd). Never kill -9: it can corrupt the DB.
  systemctl stop "$SERVICE"
  local i
  for i in $(seq 1 60); do
    [[ "$(systemctl show -p MainPID --value "$SERVICE")" == "0" ]] && return 0
    sleep 2
  done
  die "metalgo still running 2 minutes after stop; not touching the binary"
}
install_bin() {  # install_bin <src>: atomic replace, keep ownership
  install -m 0755 -o "$RUN_USER" -g "$(id -gn "$RUN_USER")" "$1" "${METALGO_BIN}.new"
  mv -f "${METALGO_BIN}.new" "$METALGO_BIN"
}

# ── Resolve and verify the official release asset ────────────────────────────
case "$(uname -m)" in
  x86_64|amd64)  ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) die "unsupported architecture $(uname -m)" ;;
esac
ASSET="metalgo-linux-${ARCH}-${TARGET}.tar.gz"

REL_JSON="$(curl -fsSL -m 30 -H 'Accept: application/vnd.github+json' \
  "https://api.github.com/repos/${GH_REPO}/releases/tags/${TARGET}")" \
  || die "release $TARGET not found on github.com/${GH_REPO}"
if [[ "$(jq -r '.prerelease' <<<"$REL_JSON")" == "true" && "$ALLOW_PRERELEASE" != "1" ]]; then
  die "$TARGET is a pre-release (testnet build); refusing"
fi
URL="$(jq -r --arg n "$ASSET" '.assets[] | select(.name==$n) | .browser_download_url' <<<"$REL_JSON")"
DIGEST="$(jq -r --arg n "$ASSET" '.assets[] | select(.name==$n) | .digest // empty' <<<"$REL_JSON")"
[[ -n "$URL" ]] || die "asset $ASSET missing from release $TARGET"
[[ "$DIGEST" == sha256:* ]] || die "no sha256 digest published for $ASSET; refusing unverified binary"

TMP="$(mktemp -d /tmp/metal-autoupgrade.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
log "downloading $ASSET"
curl -fsSL -m 600 -o "$TMP/$ASSET" "$URL" || die "download failed"
echo "${DIGEST#sha256:}  $TMP/$ASSET" | sha256sum -c --quiet - || die "sha256 mismatch for $ASSET"
tar -xzf "$TMP/$ASSET" -C "$TMP" || die "extract failed"
NEW_BIN="$TMP/metalgo-${TARGET}/metalgo"
[[ -x "$NEW_BIN" ]] || die "metalgo binary not found inside $ASSET"
[[ "$(bin_version "$NEW_BIN")" == "$TARGET" ]] || die "downloaded binary does not report $TARGET"
log "verified $ASSET (sha256 ok, reports $TARGET)"

# ── Upgrade ──────────────────────────────────────────────────────────────────
WAS_HEALTHY=0; is_healthy && WAS_HEALTHY=1
PREV="${METALGO_BIN}.prev"
notify "Upgrading $CURRENT -> $TARGET" default
log "stopping $SERVICE"
stop_service
cp -p "$METALGO_BIN" "$PREV"
install_bin "$NEW_BIN"
log "starting $SERVICE on $TARGET; waiting up to ${HEALTH_TIMEOUT}s for healthy + bootstrapped"
systemctl start "$SERVICE"

if wait_healthy; then
  log "SUCCESS: now running $TARGET (previous binary kept at $PREV)"
  notify "Upgraded $CURRENT -> $TARGET, node healthy" default
  exit 0
fi

# ── Not healthy: roll back only if it was healthy before ─────────────────────
if [[ $WAS_HEALTHY -eq 0 ]]; then
  log "node still unhealthy on $TARGET, but it was already unhealthy before; keeping $TARGET"
  notify "On $TARGET but NOT healthy after ${HEALTH_TIMEOUT}s (was unhealthy before too). Needs a look." urgent
  exit 1
fi
log "node not healthy on $TARGET; rolling back to $CURRENT"
stop_service
install_bin "$PREV"
systemctl start "$SERVICE"
if wait_healthy; then
  notify "Upgrade to $TARGET FAILED health check; rolled back to $CURRENT, node healthy" high
else
  notify "Upgrade to $TARGET failed AND rollback to $CURRENT is not healthy. Needs a look NOW." urgent
fi
exit 1
