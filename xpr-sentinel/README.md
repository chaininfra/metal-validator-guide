# XPR Sentinel

Defensive, near-real-time monitoring for **XPR Network** that detects smart-contract
exploitation, protocol-accounting failures, rapid asset drains, and token-abuse /
phishing-airdrop campaigns — and **alerts humans**. It never signs, broadcasts, pauses,
seizes, or touches funds.

> **Safety boundary (enforced):** observe & alert **only**. No signing, no broadcasting,
> no wallet, no key storage, no automated pause/rotate/seize, no contacting third parties,
> no publishing. A future pause workflow may generate an *unsigned* proposal/runbook — never
> execute it. The MVP API is strictly read-only. See [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md).

## What it does

- Polls XPR Hyperion history across multiple endpoints with **chain-ID validation**, health
  scoring, and failover (SHIP-streaming-ready interface).
- Normalizes actions into a signed-`bigint` event model — **negative quantities are never
  turned into absolute values**, and JS `number` is never used for base-unit math.
- Runs 19 configuration-driven detection rules (XPR-001 … XPR-019) + a protocol-invariant
  (solvency) engine + a token-abuse / scam-campaign engine.
- Correlates signals into scored **incidents** and **campaigns**, marks them
  `TENTATIVE` on reversible data and promotes to `IRREVERSIBLE` after LIB, and writes
  immutable, hash-manifested **evidence bundles**.
- Exposes read-only health, Prometheus metrics, incident, endpoint, rule, and scam-intel APIs.

## The two acceptance replays

```bash
npm run replay              # September 12 2026 proton.swaps "nobreed" exploit
npx tsx src/replay/xprdrops.ts   # xprdrops phishing-airdrop campaign
```

- **nobreed**: the first CRITICAL alert fires on the **−1 XPR probe at block 403086898**
  (not the later main drain), without preconfiguring `nobreed`; the negative/positive pair is
  correlated, the inline payout attached once, the account flagged fresh, all 14 drained
  assets grouped into one incident, and lending linked as downstream. Deterministic and
  restart-safe; evidence manifest validates.
- **xprdrops**: the repeated 1-XPR transfers group into **one** campaign, the domain is
  extracted and **defanged** (`qrcodedynamic[.]com`), the $10,000-vs-1-XPR mismatch is
  detected, unique recipients counted, native XPR recognized as the **legitimate** token
  while the memo campaign is classified **high-confidence-phishing**. The URL is never visited
  and recipients are never labeled compromised.

## Quick start (local, no secrets)

```bash
npm install
npm run typecheck && npm run lint && npm test
npm run replay                       # nobreed acceptance
npm run dev                          # live monitor (memory store), API on :8080
```

Endpoints: `GET /health/live`, `/health/ready`, `/metrics`, `/api/v1/incidents`,
`/api/v1/incidents/:id`, `/api/v1/endpoints`, `/api/v1/rules`, and `/api/v1/scams/*`.

## Docker (PostgreSQL is the production default)

```bash
export POSTGRES_PASSWORD=change_me_local_only
docker compose up -d --build       # postgres (internal only) + migrate + sentinel
curl -s localhost:8080/health/ready
curl -s localhost:8080/metrics | head
```

PostgreSQL is **not** published to the host. See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Shadow pilot (Phase 1)

Runs in **shadow mode** by default: alerts are prefixed `[SHADOW]`, routed only to a test
destination, never page production responders, and the service **fails closed** if any prohibited
capability (`ALLOW_TRANSACTION_BROADCAST`, `ALLOW_AUTOMATED_CONTAINMENT`, `DOMAIN_DIRECT_FETCH`) is
enabled. Health responses carry `Mode: SHADOW — no production response actions enabled`.

```bash
npm run scam-report                                   # scam-campaign classification over a live sample
BASE=http://127.0.0.1:8080 npm run pilot-report       # shadow-pilot measurement + gate evaluation
# hardened VPS stack (localhost API, internal PostgreSQL, nightly backups):
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --build
```

See [docs/PILOT.md](docs/PILOT.md) for the full VPS deployment, firewall, backup/restore,
upgrade/rollback, and 48-hour pilot procedure.

## Documentation

- [ARCHITECTURE](docs/ARCHITECTURE.md) · [THREAT_MODEL](docs/THREAT_MODEL.md) ·
  [RULES](docs/RULES.md) · [INCIDENT_RUNBOOK](docs/INCIDENT_RUNBOOK.md) ·
  [DEPLOYMENT](docs/DEPLOYMENT.md) · [PILOT](docs/PILOT.md) · [NOBREED_REPLAY](docs/NOBREED_REPLAY.md) ·
  [SCAM_XPRDROPS_REPLAY](docs/SCAM_XPRDROPS_REPLAY.md) · [LIMITATIONS](docs/LIMITATIONS.md)

## Configuration

`config/default.json` holds all non-secret settings (endpoints, monitored contracts, rule
thresholds, scoring weights, trusted-token registry, allowlists). **Secrets are provided via
environment variables only** (see `.env.example`) and are redacted from logs and alerts.

## License

MIT. This is defensive tooling; use it lawfully and only against systems you are authorized to monitor.
