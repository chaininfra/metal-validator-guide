# XPR Sentinel — Final Build & Evidence Report

Defensive, observe-and-alert monitoring for XPR Network. Built, tested, replayed, containerized,
and verified end-to-end. **No signing, broadcasting, wallet, key storage, auto-pause/seize, or
third-party contact exists anywhere in the codebase.**

## 1. Files created / changed
- **New directory `xpr-sentinel/`** (repo root left as a docs project; the three forensic
  deliverables and README/MACOS were **not modified** — hashes re-verified unchanged).
- **54 TypeScript source files** (~4,872 LOC) across `config, types, util, chain, store, detect
  (+rules 001–011), invariant, alert (+sinks), evidence, api, scam (012–019), replay, pipeline,
  index`.
- **13 test files, 77 tests.**
- **9 docs** (`README` + `docs/`: ARCHITECTURE, THREAT_MODEL, RULES, INCIDENT_RUNBOOK,
  DEPLOYMENT, API, NOBREED_REPLAY, SCAM_XPRDROPS_REPLAY, LIMITATIONS).
- **Deployment**: `Dockerfile` (multi-stage, non-root, healthcheck), `docker-compose.yml`
  (postgres internal-only + migrate + sentinel, limits, graceful stop), `.env.example`,
  `.dockerignore`, `migrations/001_init.sql`, `k8s/` (deployment, service, configmap, secret template).
- **Fixtures** (live-captured, read-only): `fixtures/nobreed/*`, `fixtures/xprdrops/*`.
- `IMPLEMENTATION_PLAN.md` (Phase 0 output, with frozen hashes).

## 2. Architecture implemented
12 required components + the scam module, separated behind interfaces: collector →
endpoint-health/failover (chain-ID validated) → decoder/normalizer (signed bigint) → pipeline
(dedup + cursor) → detection engine (rules 001–011) + invariant engine (004) + scam engine
(012–019) → alert router/sinks + evidence bundles → read-only API + Prometheus metrics.
See `docs/ARCHITECTURE.md`.

## 3. Test totals & results
- **77 / 77 tests pass** across 13 files (`vitest run`). Covered: signed asset parsing,
  precision, negative/zero, large int64 without float loss; parent/inline classification;
  notification dedup; fork re-inclusion; endpoint failover + wrong-chain-ID rejection; cursor
  recovery; reversible→irreversible promotion; rule suppression/allowlists; risk scoring;
  evidence hashing + tamper detection; webhook retry; secret redaction; URL extraction; defang;
  unicode/punycode; memo fingerprint + fuzzy similarity; reward extraction; counterfeit symbol;
  trusted-token matching; ghost-token classification; legit-campaign allowlisting; reputation
  caching; SSRF protection; campaign dedup; resurgence; and both historical replays.
- **`tsc --noEmit` strict: clean.** **ESLint 9 flat config: 0 errors.**

## 4. nobreed replay (exploit acceptance) — PASS (all 11 criteria)
- **Rule that fired first: XPR-001 (Non-positive financial input), CRITICAL.**
- **First CRITICAL alert trigger: block 403086898, `proton.swaps::withdraw`, `-1.0000 XPR`**
  (tx `bcc2dfbc…2b08`) — the −1 XPR probe, **not** the main drain.
- **Detection lead time: ≈ 4 min 31 s before the main drain** (probe 17:19:32 → main drain 17:24:03).
- Actions processed: **142**. Incident `INC-f2e43695eb580ca3`, score **510**, rules
  **XPR-001,002,003,005,006,007,008,009,011**. 14 distinct assets in one incident. XPR-004
  invariant found **14** divergences. Reserve % on main drain **97.84%**.
- Deterministic; restart → **0** new signals; evidence `manifest.sha256` **valid**;
  TENTATIVE→IRREVERSIBLE promotion verified. Confirmed via **built `dist` inside the container** too.

### Sample critical alert (first CRITICAL, abridged)
```json
{"kind":"alert","severity":"CRITICAL","status":"TENTATIVE","score":120,
 "incidentId":"INC-f2e43695eb580ca3","account":"nobreed","accountAgeSeconds":20271,
 "contract":"proton.swaps","action":"withdraw","signedQuantity":"-1.0000 XPR",
 "token":{"contract":"eosio.token","symbol":"XPR","precision":4},
 "blockNum":403086898,"trxId":"bcc2dfbcf79d844c600870122f92995821ad5e156f9bbbe4b287d2501dfe2b08",
 "triggeredRules":["XPR-001","XPR-007"],"scoreBreakdown":{"nonPositiveInput":100,"freshAccount":20},
 "priorDepositsFound":false,"reason":"incident opened at CRITICAL"}
```
Evidence bundle: `evidence/replay/INC-f2e43695eb580ca3/` (manifest validated).

## 5. xprdrops replay (scam acceptance) — PASS (all 15 criteria)
- Transfers processed **1,000**; unique recipients **1,000**; first **2026-09-11T23:45:25Z**,
  last **2026-09-13T02:21:53.5Z**.
- **Detection latency: 1 transfer** (URL + reward-mismatch + untrusted-domain = 75 ≥ HIGH on the
  first transfer).
- **Classification: high-confidence-phishing (HIGH)**; grouped into **one** campaign.
- Domain extracted & defanged: **`qrcodedynamic[.]com`**; **$10,000 vs 1 XPR** mismatch detected.
- **Native XPR recognized as TRUSTED/legitimate** while the memo campaign is flagged; XPRDROP
  token distinguished as a separate lookalike.
- URL never visited; recipients never labeled compromised; deterministic; evidence manifest valid.

### Sample sanitized scam alert
```
HIGH — Mass phishing-airdrop campaign
Sender: xprdrops
Token: 1.0000 XPR  (contract eosio.token — TRUSTED)
Campaign recipients: 1000+ in sampled activity
Normalized memo fingerprint: 50d801c8254aa27bb81b072dc857210f
Claimed reward: $10,000   Observed transfer: 1.0000 XPR
Domain: qrcodedynamic[.]com   status: unverified
Signals: + External claim URL  + Reward grossly exceeds transfer value  + Untrusted domain ...
Do not visit the URL or connect a wallet. Receiving this token does NOT mean a recipient interacted with the scam.
```

## 6. Docker verification results
- `docker compose build` OK; stack `up -d` reached healthy: **postgres** (healthy, `expose:5432`
  only — **not published to host**), **migrate** ran and exited 0, **sentinel** healthy on `:8080`
  (non-root user, container HEALTHCHECK).
- Endpoints verified live: `/health/live` live; `/health/ready` ready; `/metrics` exposing all
  required gauges/counters; `/api/v1/rules` = 19 rules; POST → **405** (read-only).
- **Endpoint failover / chain-ID guard demonstrated live**: 3 endpoints healthy+chainIdOk
  (protonuk, greymass, eosiomadrid); `eosamsterdam` excluded (`chainIdOk=false`).
- **Built `dist` replays run inside the container**: both PASS.
- **Live evidence bundle validated in-container** via `sha256sum -c manifest.sha256` → OK.
- Over its run the live stack processed **3,251 actions**, discarded **27,675 duplicates**
  (dedup under overlapping polls), and detected **205 scam campaigns** on mainnet. Stack torn
  down cleanly (`down -v`).

## 7. False-positive protections
- Fresh-account status alone never reaches CRITICAL; a materialization gate suppresses
  low-signal incidents.
- A URL alone is never "malicious"; scam classification requires corroborating signals.
- Trusted tokens (contract+symbol+precision) are recognized — native XPR is **not** called
  counterfeit even when used as phishing bait.
- Official allowlisted senders / verified campaigns carry strong negative weights.
- Recipients of unsolicited tokens are **never** labeled compromised.
- Cluster attribution reports a confidence score, never certain human ownership.
- XPR-003 says "no deposit observed within retained history", not "proven zero".
- Documented `negativeAllowlist` prevents flagging protocol-legitimate negative amounts.

## 8. Safety boundary — verified
- `test/safety.test.ts` greps all source for signing/broadcasting/key APIs and libs → none.
- Chain client issues only read RPCs; API rejects non-GET (405).
- Secrets are env-only and redacted from logs/alerts (`test/webhook.test.ts`).
- No wallet, no key storage, no auto-pause/seize, no external-party contact, no publishing.

## 9. Known limitations (see `docs/LIMITATIONS.md`)
Hyperion polling (SHIP-ready but not yet streaming); indexer dependence; dedup-based fork
handling without active retraction; XPR-003 = "no deposit observed" not proven-zero; XPR-004
snapshot-based with stated provenance; XPR-005 needs a reserve baseline; campaign windowed
signals reflect the current window (peak tracking is Phase 2); domain reputation is `unverified`
without provider keys; no price feeds (token-unit detection only); single-process in-memory
detection windows; `loadConfig` resolves `config/default.json` from cwd (Docker sets it; override
via `XPR_CONFIG`).

## 10. Exact commands to run locally
```bash
cd xpr-sentinel
npm install
npm run typecheck && npm run lint && npm test        # strict types, lint, 77 tests
npm run replay                                        # nobreed exploit acceptance (exits non-zero if -1 probe misses)
npx tsx src/replay/xprdrops.ts                        # xprdrops phishing acceptance
npm run build                                         # tsc -> dist/
# Docker (PostgreSQL default; postgres NOT published):
export POSTGRES_PASSWORD=change_me_local_only
docker compose up -d --build
curl -s localhost:8080/health/ready
curl -s localhost:8080/metrics | head
curl -s "localhost:8080/api/v1/scams/feed?limit=3"
docker compose down -v
# Validate an evidence bundle:
sha256sum -c evidence/replay/<INCIDENT_ID>/manifest.sha256
```

## 11. Recommended Phase 2 improvements
1. **SHIP streaming** ingestion to replace polling (lower latency, complete coverage).
2. **Active fork retraction** of orphaned tentative incidents.
3. **Shared/persistent detection state** for horizontal scale (Redis/pg-backed windows).
4. **Peak-window tracking** for campaigns (retain max recipient-rate signals).
5. **Wire live reputation providers** (GSB/VT/URLhaus/PhishTank/OpenPhish) with cache + provenance.
6. **Real oracle/price enrichment** for supplemental USD context (never required for alerting).
7. **Unsigned containment proposal generator** (draft pause/blocklist msig payloads for humans —
   still never signed or broadcast by the service).
8. **Cross-endpoint disagreement alerts** and per-rule precision/recall dashboards.
9. **Expand trusted-token registry & denylist** via a maintained feed.
10. **AuthN/Z + rate limiting** in front of the API for multi-tenant deployments.
