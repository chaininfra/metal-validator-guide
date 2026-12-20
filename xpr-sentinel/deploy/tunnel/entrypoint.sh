#!/bin/sh
# Forward Sentinel-internal 18080->Protondr 127.0.0.1:8080 (SHIP) and
# 18888->127.0.0.1:8888 (nodeos), over a hardened, key-only SSH session.
set -eu
: "${PROTONDR_HOST:?}"; : "${PROTONDR_USER:?}"; : "${PROTONDR_PORT:=22}"
KEY=/secrets/sentinel_protondr_ed25519      # mounted read-only from host
KNOWN=/secrets/known_hosts                  # mounted read-only; pinned host key
export AUTOSSH_GATETIME=0 AUTOSSH_POLL=30
exec autossh -M 0 -N \
  -o "ExitOnForwardFailure=yes" \
  -o "ServerAliveInterval=15" -o "ServerAliveCountMax=3" \
  -o "StrictHostKeyChecking=yes" -o "UserKnownHostsFile=${KNOWN}" \
  -o "IdentitiesOnly=yes" -o "BatchMode=yes" \
  -i "${KEY}" -p "${PROTONDR_PORT}" \
  -L 0.0.0.0:18080:127.0.0.1:8080 \
  -L 0.0.0.0:18888:127.0.0.1:8888 \
  "${PROTONDR_USER}@${PROTONDR_HOST}"
