#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Install MetalGo auto-update on this server (run once, as root)
#
#    curl -fsSL https://raw.githubusercontent.com/chaininfra/metal-validator-guide/main/scripts/install-autoupdate.sh | sudo bash
#
#  Options (pass after "bash -s --" when piping, e.g. "| sudo bash -s -- --upgrade-now"):
#    --upgrade-now   also run an upgrade immediately after installing
#    --uninstall     remove the timer, service and script (keeps the config)
#
#  What it does:
#    - installs /usr/local/sbin/metal-autoupgrade
#    - writes /etc/metal-autoupgrade.conf (only if it doesn't exist)
#    - adds a systemd timer that checks the approved version every hour
#      (with a random delay so nodes don't all restart at the same moment)
#  It does NOT restart metalgo unless the approved version is newer than yours.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

REPO_RAW="https://raw.githubusercontent.com/chaininfra/metal-validator-guide/main"
BIN=/usr/local/sbin/metal-autoupgrade
CONF=/etc/metal-autoupgrade.conf
UNIT=/etc/systemd/system/metal-autoupgrade.service
TIMER=/etc/systemd/system/metal-autoupgrade.timer

UPGRADE_NOW=0
for a in "$@"; do
  case "$a" in
    --upgrade-now) UPGRADE_NOW=1 ;;
    --uninstall)
      [[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 1; }
      systemctl disable --now metal-autoupgrade.timer 2>/dev/null || true
      rm -f "$UNIT" "$TIMER" "$BIN"
      systemctl daemon-reload
      echo "Auto-update removed (config left at $CONF)."
      exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 1 ;;
  esac
done

[[ $EUID -eq 0 ]] || { echo "Please run as root (sudo)." >&2; exit 1; }
command -v systemctl >/dev/null || { echo "systemd is required." >&2; exit 1; }

# ── Dependencies ────────────────────────────────────────────────────────────
need=()
for c in curl jq tar sha256sum flock; do command -v "$c" >/dev/null || need+=("$c"); done
if (( ${#need[@]} )); then
  echo "Installing: ${need[*]}"
  if command -v apt-get >/dev/null; then
    apt-get update -qq && apt-get install -y -qq curl jq tar coreutils util-linux
  elif command -v dnf >/dev/null; then
    dnf install -y -q curl jq tar coreutils util-linux
  else
    echo "Please install: ${need[*]}" >&2; exit 1
  fi
fi

# ── Script: from a local clone if present, else from the repo ────────────────
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
if [[ -n "$SRC_DIR" && -f "$SRC_DIR/metal-autoupgrade.sh" ]]; then
  install -m 0755 "$SRC_DIR/metal-autoupgrade.sh" "$BIN"
else
  curl -fsSL "$REPO_RAW/scripts/metal-autoupgrade.sh" -o "$BIN.tmp"
  bash -n "$BIN.tmp"
  install -m 0755 "$BIN.tmp" "$BIN" && rm -f "$BIN.tmp"
fi

# ── Config (never overwrite an existing one) ────────────────────────────────
if [[ ! -f "$CONF" ]]; then
  cat >"$CONF" <<EOF
# metal-autoupgrade configuration. Everything here is optional.

# Where the approved MetalGo version is published (one line, e.g. v1.14.2)
APPROVED_URL="$REPO_RAW/approved-version.txt"

# systemd service running metalgo; the binary path is read from this unit
SERVICE="metalgo"
# METALGO_BIN="/home/metaluser/metal-node/metalgo"

# Local API used for health checks
RPC="http://127.0.0.1:9650"

# Seconds to wait for healthy + P/X/C bootstrapped before rolling back
HEALTH_TIMEOUT=1800

# Optional push alerts (ntfy.sh or self-hosted ntfy)
NTFY_URL=""
NTFY_TOKEN=""
NODE_LABEL="$(hostname)"
EOF
  chmod 600 "$CONF"
fi

# ── systemd service + timer ─────────────────────────────────────────────────
cat >"$UNIT" <<EOF
[Unit]
Description=MetalGo auto-upgrade to the approved version
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=$BIN
TimeoutStartSec=90min
EOF

cat >"$TIMER" <<'EOF'
[Unit]
Description=Hourly MetalGo approved-version check

[Timer]
OnBootSec=15min
OnCalendar=hourly
RandomizedDelaySec=45min
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now metal-autoupgrade.timer >/dev/null

echo ""
echo "✔ Auto-update installed."
echo "  Config:  $CONF"
echo "  Logs:    journalctl -u metal-autoupgrade"
echo "  Next:    $(systemctl list-timers metal-autoupgrade.timer --no-legend | awk '{print $1, $2, $3}')"
echo ""
rc=0; "$BIN" --check || rc=$?
if [[ $rc -eq 10 && $UPGRADE_NOW -eq 1 ]]; then
  echo ""; echo "Upgrading now (this restarts metalgo; bootstrap takes a few minutes)..."
  "$BIN"
elif [[ $rc -eq 10 ]]; then
  echo "This node is behind. It will upgrade on its own within ~2 hours,"
  echo "or right now with: sudo $BIN"
fi
