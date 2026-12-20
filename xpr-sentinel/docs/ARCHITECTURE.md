# Architecture

XPR Sentinel is a pipeline of clearly separated stages behind stable interfaces, so ingestion,
normalization, detection, alerting, and storage evolve independently.

```
        ┌──────────────┐   ┌──────────────────┐
        │ EndpointMgr  │   │  Collector       │   Hyperion poll (SHIP-ready)
        │ health +     │──▶│  (poll 1–2s,     │
        │ chain-id +   │   │   failover,      │
        │ failover     │   │   backoff+jitter)│
        └──────────────┘   └────────┬─────────┘
                                    │ raw HyperionAction[]
                                    ▼
                            ┌───────────────┐
                            │ Pipeline      │  dedup (primary + fork-safe secondary),
                            │               │  decode, route, evidence, cursor
                            └──┬────────┬───┘
             NormalizedEvent │        │ NormalizedEvent
                             ▼        ▼
                 ┌────────────────┐  ┌──────────────────┐
                 │ DetectionEngine│  │ ScamEngine        │
                 │ rules 001–011  │  │ rules 012–019     │
                 │ + invariant004 │  │ campaigns         │
                 └───────┬────────┘  └────────┬──────────┘
              AlertSignal│                    │ScamSignal
                         ▼                    ▼
                 ┌───────────────┐    ┌───────────────┐
                 │ AlertRouter   │    │ scam sinks    │  console / json / webhook /
                 │ + sinks       │    │ (defanged)    │  slack / telegram / pagerduty
                 └───────────────┘    └───────────────┘
                         │
                         ▼
         ┌──────────────┐  ┌───────────────┐  ┌───────────────┐
         │ Evidence     │  │ Store         │  │ ApiServer     │  read-only HTTP + metrics
         │ bundles      │  │ (pg / memory) │  │               │
         └──────────────┘  └───────────────┘  └───────────────┘
```

## Components (source map)

| # | Component | Path |
|---|-----------|------|
| 1 | Action-stream collector | `src/chain/collector.ts` |
| 2 | Endpoint health & failover | `src/chain/endpoints.ts`, `src/chain/client.ts` |
| 3 | Decoder / normalizer | `src/chain/decoder.ts`, `src/util/asset.ts` |
| 4 | Dedup + cursor/checkpoint | `src/pipeline.ts`, `src/store/*` |
| 5 | Rule engine (XPR-001..011) | `src/detect/engine.ts`, `src/detect/rules/*` |
| 6 | Protocol-invariant engine (XPR-004) | `src/invariant/engine.ts`, `src/invariant/adapters/swaps.ts` |
| 7 | Account behavioral-risk (XPR-007) | `src/detect/state.ts`, `src/detect/rules/xpr007.ts` |
| 8 | Alert router + sinks | `src/alert/*` |
| 9 | Evidence-bundle generator | `src/evidence/bundle.ts` |
| 10 | Metrics + health API | `src/api/metrics.ts`, `src/api/server.ts` |
| 11 | Historical replay | `src/replay/replay.ts`, `src/replay/xprdrops.ts` |
| 12 | Config / rule loader | `src/config/index.ts`, `config/default.json` |
| + | Token-abuse / scam intelligence (XPR-012..019) | `src/scam/*` |

## Normalized event model

`src/types/events.ts`. Every field required by the spec is present. Amounts are a parsed
`Asset { rawAmount: bigint (signed), precision, symbol, tokenContract, formatted }`. The
decoder always parses the on-chain `quantity` **string**, never Hyperion's lossy float `amount`.

## Ingestion & de-duplication

- Poll each monitored contract with `filter=<contract>:*&after=<watermark>` across the best
  chain-ID-valid endpoint; fail over on error.
- **Primary dedup key**: `trx_id : global_sequence : action_ordinal : receiver`.
- **Fork-resilient secondary key**: `trx_id : action_ordinal : contract : action` — survives a
  `global_sequence` change when a forked-out transaction is re-included, so no duplicate incident.
- One Hyperion action row → one `NormalizedEvent`; notification receipts inside a row are not
  emitted as separate value events (no double-counting).
- `TENTATIVE` on reversible (`block_num > LIB`) data; `engine.promote(LIB)` upgrades incidents to
  `IRREVERSIBLE` once all supporting blocks are irreversible.

## Detection & correlation

Rules are pure `(event, state) → RuleHit[]` functions. The engine updates rolling state
(account registry, deposits, received-from-flagged, withdraw windows, pool outflow, blocklist),
runs the rules, and correlates hits into a per-account **Incident** with a transparent additive
score (each scoring signal counted once). A materialization gate prevents low-signal noise (a
fresh account merely touching a contract does not open an incident).

The **ScamEngine** groups transfers into **Campaigns** keyed by
`sender | tokenContract:symbol:precision | memoFingerprint`, computes a separate campaign score,
and classifies into one of six states. Domain reputation is SSRF-guarded and never fetches the
suspicious page.

## Storage

`Store` interface with two implementations: `MemoryStore` (tests/replay/lightweight) and
`PostgresStore` (production default, schema in `migrations/001_init.sql`). Persists the dedup set,
the resumable cursor, incidents, and the endpoint-health snapshot.
