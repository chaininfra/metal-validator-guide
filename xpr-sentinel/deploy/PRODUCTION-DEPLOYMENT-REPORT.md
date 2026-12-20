# XPR Sentinel — Production Deployment Report

**Service:** XPR Sentinel — observe-and-alert-only defensive monitoring for XPR Network
**Host:** `51.81.82.110` (dedicated VPS, `ubuntu`) — NOT co-located with any validator / BP / RPC node
**Chain:** XPR Network mainnet — chain-id `384da888112027f0321850a169f737c33e53b388aad48b5adace4bab97f437e0`
**Report date:** 2026-09-13

## Milestones
- Production alert-only mode activated: **2026-09-13T06:20:46Z** (Hyperion source)
- Genuine SHIP live source activated (SHIP-primary): **2026-09-13T06:57:41Z**

---

## 1. Deployment posture
1. **Mode:** PRODUCTION — observe-and-alert only. Live monitoring + real alert delivery (Telegram).
2. **Explicitly NOT enabled** (fail-closed, verified at startup by `assertSafePilot`): transaction broadcast, automated containment, account blocking, contract pause, asset movement, wallet connection, key storage, direct domain fetch. Any of these being set to `true` crash-stops the process before monitoring begins.
3. **Kill switch:** `ALERTS_ENABLED=true`. Setting it `false` suppresses all external alert delivery while local audit + evidence bundles continue to be written.
4. **Alert rate limiting** active on network sinks (per-minute + per-incident-per-hour caps); evidence/local logging is never rate-limited.

## 2. Data sources (dual-source, deduplicated)
5. **Primary (low-latency): genuine Antelope State-History (SHIP) WebSocket** from ChainInfra's Protondr node, reached over a dedicated least-privilege SSH tunnel. This is a real SHIP protocol client: ABI negotiation on connect, `get_status_request_v0` + chain-id verification, `get_blocks_request_v0` (fetch_traces=true, fetch_deltas=false), binary decode of `transaction_trace[]` → action traces, `get_blocks_ack_request_v0` windowing, fork/prev_block + LIB tracking, reconnect-with-backoff. **Read-only — it never signs or broadcasts.**
6. **Fallback/backfill: Hyperion + nodeos endpoints** — `chaininfra-nodeos` (priority 1) plus 8 public endpoints (protonuk, eosamsterdam, eosiomadrid, greymass, eosusa, protonnz, eoscafeblock, cryptolions).
7. **De-duplication by `global_sequence`** across both sources: overlapping actions are counted as duplicates per-endpoint (`actions_duplicate_total{endpoint=…}`) and processed exactly once. No double-counting; dedup ratio ~1.0×.

## 3. SHIP tunnel (least-privilege)
8. **Tunnel sidecar** (`xpr-ssh-tunnel`): alpine + autossh, runs as a non-root `tun` user, no published host ports. Forwards inside the Docker network only: `18080`→Protondr `127.0.0.1:8080` (SHIP), `18888`→Protondr `127.0.0.1:8888` (nodeos).
9. **Host-key pinning:** `StrictHostKeyChecking=yes`, `UserKnownHostsFile=/secrets/known_hosts` (Protondr fingerprint verified out-of-band).
10. **Restricted authorized_keys** on Protondr for the tunnel key: `no-agent-forwarding,no-X11-forwarding,no-pty,permitopen="127.0.0.1:8080",permitopen="127.0.0.1:8888"`. Key fingerprint `SHA256:8pYCSeX0lEchf22cFX8vC4FTxB4pOo482uv0MwVra/I`. (Auth confirmed in Protondr `sshd` log at 2026-09-13T06:43:55Z.)

## 4. SHIP validation results (at activation)
11. **Connected & chain-id verified:** `ship_connected=1` (set only after chain-id match).
12. **Live at the chain tip:** `ship_source_block` tracked `chain_head` with **lag = 0** across consecutive samples (403185377 / 403185418 / 403185459), i.e. real-time, and ahead of the Hyperion `latest_block` view.
13. **Trace decoding works:** `ship_decoded_actions_total` climbing steadily; **zero decode errors** after the deserializer fix. Non-monitored contracts are counted `undecodable` by design (raw hex preserved; only monitored-contract ABIs are cached for structured decode).
14. **Stable:** `ship_reconnects=0`, sentinel errors over 45s = 0, tunnel `Restarts=0`.
15. **Lightweight:** sentinel ~3.8% CPU / ~60 MiB (limit 2 CPU / 2 GiB); tunnel ~0.2% CPU / ~2 MiB.

## 5. Fixes shipped in this deployment
16. **Runtime:** Docker base image `node:20` → **`node:22`** (Node 20 is EOL; global `WebSocket` requires Node ≥ 22.4). Verified in-container: `node v22.23.2`, `typeof WebSocket === "function"`. `engines.node` bumped to `>=22.4`.
17. **Never-fatal SHIP:** `WebSocket` is now acquired via `globalThis` (no `ReferenceError`), and any construct/connect failure schedules a backoff reconnect instead of throwing; `ship.start()` is additionally wrapped in try/catch. **A SHIP failure can no longer take down Hyperion monitoring** (the earlier crash-loop root cause).
18. **Antelope deserializer completeness:** added builtins `time_point`, `time_point_sec`, `block_timestamp_type`, `float32/64/128`, `int128/uint128`, `checksum160/512`, and **WebAuthn-aware `public_key` / `signature`** (K1/R1/WA variants) — required to decode `partial_transaction` inside live traces. **106/106 unit tests pass** (6 new byte-alignment tests, incl. a `partial_transaction_v0`-shaped fixture reproducing the exact field chain that failed live).

## 6. Operations & safety
19. **Reboot-resilient:** all services `restart=unless-stopped`. **API exposure:** read-only API + Prometheus metrics bound to `127.0.0.1:8080` only (reach via SSH tunnel/VPN). PostgreSQL internal-only. Resource limits + JSON log rotation on all services. Nightly `pg_dump` with 14-day retention. Obsolete `music` workload removed; its volumes retained.
20. **Outstanding rotations (unchanged from prior flags — action required by operator):**
    - **Rotate the Telegram bot token** that was pasted in chat.
    - **Rotate the previously-exposed active-producer signing key** (do this promptly; the key must never be reproduced anywhere, including here).

---

### Metric reference (for dashboards / alerts)
- `xpr_sentinel_ship_connected`, `xpr_sentinel_ship_source_block`, `xpr_sentinel_ship_head_block`, `xpr_sentinel_ship_lib_block`, `xpr_sentinel_ship_reconnects`, `xpr_sentinel_ship_errors_total`, `xpr_sentinel_ship_decoded_actions_total`, `xpr_sentinel_ship_undecodable_actions_total`
- `xpr_sentinel_latest_block`, `xpr_sentinel_lib_lag_blocks`, `xpr_sentinel_ingest_delay_seconds`
- `xpr_sentinel_actions_processed_total`, `xpr_sentinel_actions_duplicate_total{endpoint,reason}`

**Suggested alerts:** `ship_connected == 0` for > 2 min; `ship_reconnects` rising steadily; `chain_head - ship_source_block > 200` sustained; container health != healthy.
