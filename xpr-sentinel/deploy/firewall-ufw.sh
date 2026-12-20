#!/usr/bin/env bash
# REFERENCE ONLY — review before running on the VPS. Do NOT run remotely from here.
# Locks the host down to SSH (restrict to your admin IP) and denies everything else.
# The Sentinel API stays bound to localhost; reach it via SSH tunnel or VPN.
set -euo pipefail
ADMIN_IP="${1:?usage: firewall-ufw.sh <your.admin.ip.addr>}"
ufw default deny incoming
ufw default allow outgoing            # needed for Hyperion RPC egress (HTTPS)
ufw allow from "${ADMIN_IP}" to any port 22 proto tcp   # SSH from admin only
# Do NOT open 8080 (API is localhost-only) and do NOT open 5432 (PostgreSQL internal-only)
ufw --force enable
ufw status verbose
