# XPR Sentinel — Shadow Pilot Readiness Report (Phase 1)

Observe-and-alert only. No signing, broadcasting, wallets, key storage, automated containment,
URL fetching, or third-party contact. The service **fails closed** if any prohibited capability
is enabled.

## 1. Git commit hash
- **Phase 0 build:** `c4e6d6708fe8ec6c6fc2c583d2ac2d5f2c179c90` — *feat: add XPR Sentinel defensive monitoring service*
- **Phase 1 readiness:** `3e565c08f6fa2a10827809cfd570fb94e5760fef` — *feat(xpr-sentinel): Phase 1 shadow-pilot readiness*
- Branch `feat/xpr-sentinel-monitoring`; **local only, not pushed** (remote `origin` exists; push awaits authorization).
- Secret scan: **clean** (only public on-chain signatures/keys in fixtures; 0 standalone WIF/PVT/PEM/API tokens).
- Forensic reports **byte-for-byte unchanged** (`cc84bf8d…`, `a2a9af6e…`, `583afd1a…`); no evidence/dist/node_modules/.env committed.

## 2. Verification results (Phase 1F, all 15)
| # | Step | Result |
|---|------|--------|
| 1 | Dependency install | ✅ |
| 2 | Strict `tsc --noEmit` | ✅ clean |
| 3 | ESLint (v9 flat) | ✅ 0 errors |
| 4 | Test suite | ✅ **86 passing** (15 files) |
| 5 | nobreed replay | ✅ first CRITICAL on **−1 XPR @ block 403086898**, allPass |
| 6 | xprdrops replay | ✅ high-confidence-phishing, allPass |
| 7 | Docker build | ✅ |
| 8 | Compose up (prod override) | ✅ healthy |
| 9 | DB migrations | ✅ migrate job exits 0 |
| 10 | Health + metrics | ✅ ready + SHADOW banner; metrics served |
| 11 | Endpoint failover / chain-ID reject | ✅ eosamsterdam excluded (chainIdOk=false), 3 healthy used |
| 12 | Restart / dedup | ✅ resumes healthy; re-fetched actions deduped in PG (no re-alert) |
| 13 | Evidence manifest | ✅ `{ok:true, checked:13, failures:[]}` |
| 14 | Secret scan | ✅ clean |
| 15 | Prohibited-capability scan | ✅ none in source; fail-closed guard verified |

## 3. Duplicate-ratio explanation (reconciled)
**Root cause of the original ~8.5× (27,675/3,251):** a single **global timestamp watermark** shared
across all 9 monitored-contract filter queries, plus a **stuck re-fetch** of any 0.5 s block that
held more than `limit` actions. Each cycle re-queried every contract from the global-max timestamp
(large overlapping windows), and actions that touch several monitored contracts (e.g. a
`proton.swaps → user` transfer that notifies both `eosio.token` and `proton.swaps`) were returned by
multiple filters. It also risked skipping a low-traffic contract's older actions.

**Fix (committed):** per-contract cursors + a **monotonic `global_sequence` emission filter** (an
action is emitted at most once per contract) + **skip-based draining** of dense timestamps
(guarantees forward progress). Correct `skip = count already seen at maxTs` accounting prevents the
missed-action edge case.

**Re-measured live (60 s window):** observed **2,499** = unique **2,499** → **ratio 1.00×**, duplicate
breakdown empty, **head-ingestion lag 0 blocks**, **cursor rewinds 0**. Post-restart a small,
expected boundary re-fetch (≈10 actions) is discarded by persistent PostgreSQL dedup — **no
re-alert**. New counters: `xpr_sentinel_actions_observed_total`, `…_unique_total`,
`…_duplicate_total{reason,endpoint}`, `…_cursor_rewinds_total`. Regression tests added
(cross-contract vs poll-overlap vs fork attribution; dense-second drain; per-contract independence).

Confirmed: dedup persists in PostgreSQL (proven `firstInsertNew=true`/`secondInsertNew=false` across
a simulated restart, cursor survived); notifications counted once (not discarded); inline transfers
attached exactly once (nobreed replay); multiple endpoints do not create multiple incidents (dedup
by global_sequence + fork-safe secondary key).

## 4. Scam-campaign analysis (deterministic over a 4,000-transfer live sample)
Reproducible via `npm run scam-report` (fixtures/scam-sample/*, live capture). The original in-memory
"205" was not persisted; this run characterizes the population and methodology.

- **426 campaigns** from 4,000 sampled transfers. Severity: **HIGH 349, MEDIUM 30, INFORMATIONAL 47**.
  Classification: suspicious 309, high-confidence-phishing 40, unverified-token 30, insufficient-evidence 47.
- Unique senders **65**, unique domains **46**, unique memo fingerprints **217**.
- Transfers/campaign: min 1, median 1, p95 26, max 277, mean 7.2.
- No-URL campaigns **153**; mass-distribution-only **1**; known-malicious-domain **0** (no reputation
  providers configured in pilot); trusted-native-token **351**; unverified/ghost-token **75**;
  allowlisted-legit **0**.
- **Clustering integrity: 0 fragmented triples** — each (sender|token|memo) maps to exactly one campaign (no fragmentation).
- Deterministic sample reviewed: **33** (bucketed by severity). Labels: Likely-true-positive 11,
  Needs-review 11, Likely-false-positive 11. **Initial precision estimate ≈ 0.50** on this small
  heuristic sample — *not* a production FP rate.
- **Key finding (FP driver):** the engine currently over-flags **legitimate high-fanout protocol
  senders** (e.g. `lending.loan`, `yield.farms` payouts) as `suspicious`/HIGH when they carry memos
  and hit mass-distribution thresholds **without a claim URL**. Top campaigns by recipients are these
  legitimate distributors. **Recommended pre-pilot tuning (config-only, awaiting your ratification):**
  add known protocol/DEX senders to `scam.allowlistSenders`/`verifiedCampaignSenders`, and/or require a
  URL or untrusted token for HIGH. Measuring this precisely is exactly the shadow pilot's purpose;
  detection behavior is intentionally left unchanged pending pilot data + your approval.

## 5. xprdrops replay reconciliation
The fixture is a **single, unmodified live Hyperion page**: `account=xprdrops&filter=eosio.token:transfer&limit=1000&sort=desc`.
Exact composition (verified): **1,000** actions, **all** `eosio.token::transfer`, **all** `from=xprdrops`,
**all** `1.0000 XPR`, **one** memo fingerprint. **Not synthetic, not modified, single page (no page-combining).**

Reconciliation with the "946 transfer + 54 xprdrops-token" figure: that was the latest **1,000 actions
of ALL types** (unfiltered); this fixture is deliberately **filtered to native transfers**, hence 1,000
native transfers rather than 946 — both exact chain data, differing only by the filter. The separate
`XPRDROP`-token actions are out of scope of this fixture; the engine still separates native XPR
(TRUSTED) from a lookalike token via the trusted registry. Docs (`docs/SCAM_XPRDROPS_REPLAY.md`,
`BUILD_REPORT.md`) updated to state this precisely.

## 6. Changes made (Phase 1)
- Collector rewrite: per-contract cursors, gs emission filter, skip-drain, `maxProcessedBlock` lag.
- Metrics: observed/unique/duplicate{reason,endpoint}/cursor_rewinds + head-lag + process uptime/memory.
- Shadow-mode: config `pilot.*` + env overrides; `assertSafePilot` fail-closed; `[SHADOW]` alert
  prefix; test-only alert routing; health mode banner; API default bind 127.0.0.1.
- Deployment: `deploy/docker-compose.prod.yml` (localhost API via `!override`, internal PG, log
  rotation, resource limits, nightly `pgbackup`), `backup.sh`/`restore.sh`/`healthcheck.sh`/`firewall-ufw.sh`,
  `.env.production.example`, `docs/PILOT.md`.
- Tooling: `src/replay/scam-report.ts`, `src/replay/pilot-report.ts` (+ npm scripts).
- Docs updated: README, LIMITATIONS, SCAM_XPRDROPS_REPLAY, PILOT.

## 7. Test totals
**86 passing / 86** across 15 files (unit + integration + both replays + shadow + duplicate-accounting).

## 8. Deployment files
`Dockerfile`, `docker-compose.yml`, `deploy/docker-compose.prod.yml`, `deploy/{backup,restore,healthcheck,firewall-ufw}.sh`,
`deploy/.env.production.example`, `migrations/001_init.sql`, `k8s/*`, `docs/PILOT.md`.

## 9. Required VPS information (see §Deploy request below)
Dedicated Ubuntu 24.04, 2 vCPU / 4 GB / 40 GB encrypted, Docker + Compose, UTC+NTP, no public
PostgreSQL, API localhost-only. **Do not deploy until you supply and authorize the target host.**

## 10. Exact deployment commands (run on the authorized VPS)
```bash
git clone <repo> && cd metal-validator-guide/xpr-sentinel
cp deploy/.env.production.example deploy/.env    # fill POSTGRES_PASSWORD + XPR_TEST_ALERT_WEBHOOK_URL on the box
docker compose --env-file deploy/.env -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --build
./deploy/healthcheck.sh http://127.0.0.1:8080    # expect live+ready, Mode: SHADOW
# 48h pilot report:
BASE=http://127.0.0.1:8080 DURATION_SEC=172800 SAMPLE_INTERVAL_SEC=30 npm run pilot-report > pilot-48h.json
```

## 11. Pilot success criteria (gates)
Uptime ≥ 99.5% · p95 head-ingestion lag ≤ 5 s (≈ ≤10 blocks @0.5s) · evidence-manifest failures = 0 ·
duplicate critical alerts = 0 · wrong-chain acceptance = 0 · prohibited actions = 0 · unexplained cursor
rewinds = 0 · critical webhook loss = 0. Evaluated automatically by `pilot-report` over the real window
(never fabricated).

## 12. Remaining blockers / open items
- **Scam FP tuning decision (your call):** ratify allowlisting legitimate protocol/DEX senders and/or
  the "require URL/untrusted-token for HIGH" rule before or during the pilot. Until then, shadow HIGH
  scam volume will include legitimate high-fanout distributions (measured, not paged).
- **VPS not yet provided/authorized** — deployment is blocked on this (by design).
- **Phase 2 (not blockers):** SHIP streaming to replace polling; persist per-contract watermarks to
  remove the small post-restart re-fetch; active fork retraction; wire live domain-reputation providers;
  process CPU metric; shared/persistent detection-window state for horizontal scale.
