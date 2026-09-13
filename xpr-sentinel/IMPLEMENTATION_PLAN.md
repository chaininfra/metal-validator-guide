# XPR Sentinel — Implementation Plan (Phase 0 output)

## Workspace decision
The repo root (`metal-validator-guide`) is a docs/scripts repository, not a Node project. A **new `xpr-sentinel/` directory** is created. The existing forensic report, IP addendum, and other `.md` deliverables are **not modified** (hashes frozen below).

### Frozen file hashes (Phase 0, must not change)
- `XPR-Metal-Swaps-Incident-2026-09-12-Forensic-Report.md` = `cc84bf8db0c2bf39f722ee4c7aca9a37f43a1c5dd74aabc856309bcbb1c665a3`
- `XPR-Metal-Swaps-Incident-2026-09-12-IP-Attribution-Addendum.md` = `a2a9af6e79215d6a791e6a858ebb9a49583d5b8969bd90fab77d6bc96dbfc25a`
- `XPR-to-Metal-Technical-Deep-Dive.md` = `583afd1ad9f756f9809207f8756e673b15c0b40eb0c69a7488ba6079caeb35e4`
- `README.md` = `29ab7e97f3efccae93f5d8dedf0604fc8bc04d8c244bdd66cf791ae0ffff8620`
- `MACOS.md` = `3e5f17a76c31f7f69591f4f1922c59bfefad5155f339653a3bc9cb801580f86f`

### Preserved incident evidence located
`/private/tmp/.../scratchpad/xpr-forensics/raw/` — all 142 `nobreed` actions (3 indexers), traces, ABIs, pools, blocks. Copied read-only into `xpr-sentinel/fixtures/nobreed/` for the replay acceptance test. Fixture provenance documented in `docs/NOBREED_REPLAY.md`.

## Stack
TypeScript 5 (strict), Node 20+ (built on Node 26), CommonJS build via `tsc` → `node dist`. Dev/replay via `tsx`. Tests via `vitest`. Minimal deps: runtime `pg`, `zod`; dev tooling only otherwise. HTTP via Node built-in `http`; Prometheus text hand-rolled (no extra dep). Rationale for CommonJS: robust `tsc`→`node` runtime + friction-free `tsx`/`vitest`, no `.js`-extension import churn.

## Safety boundary (enforced in code + tests)
Observe & alert ONLY. No signing, no broadcast, no wallet, no key storage, no pause/rotate/seize, no external-party contact. A test (`test/safety.test.ts`) greps source for forbidden signing APIs. API is read-only.

## Architecture (12 components → modules)
1. Collector — `src/chain/collector.ts` (Hyperion poll loop; SHIP-ready interface)
2. Endpoint health/failover — `src/chain/endpoints.ts` (chain-ID guard, scoring, backoff+jitter)
3. Decoder/normalizer — `src/chain/decoder.ts` → `NormalizedEvent`
4. Dedup + cursor/checkpoint — `src/store/*` (`Store` interface; memory + postgres)
5. Rule engine — `src/detect/engine.ts` + `src/detect/rules/xpr0**.ts`
6. Invariant engine — `src/invariant/engine.ts` + `adapters/swaps.ts`
7. Behavioral-risk engine — `src/detect/accountState.ts` + rule XPR-007
8. Alert router — `src/alert/router.ts` + sinks
9. Evidence generator — `src/evidence/bundle.ts` (atomic, manifest.sha256)
10. Metrics/health API — `src/api/server.ts`, `src/api/metrics.ts`
11. Replay command — `src/replay/replay.ts`
12. Config/rule loader — `src/config/*`

## Event model
`src/types/events.ts` — all required fields. **Signed `bigint` amounts**, never abs(). `Asset` = {rawAmount: bigint, precision, symbol, tokenContract, formatted}.

## Rules XPR-001..011 + scoring
Config-driven thresholds in `config/default.json`; each rule a pure function of (event, state) → RuleHit[]. Incident correlation groups hits per suspicious account+protocol into one incident, with tentative→irreversible promotion and dedup on restart.

## Replay determinism
Actions processed in `global_sequence` order; incident IDs derived from a stable hash of (chainId, protocol, rootAccount, firstGlobalSequence). No wall-clock in core logic (uses block timestamps + injected clock). Restart replays into a fresh in-memory store keyed by the same dedup keys → identical output; evidence written with deterministic filenames + atomic rename.

## Acceptance (must pass)
First CRITICAL alert on the −1 XPR probe at block 403086898 (XPR-001), before the main drain, without preconfiguring `nobreed`; negative/positive pair correlated (XPR-002); inline payout attached once; fresh account (XPR-007); probe→drain escalation (XPR-008); 14-asset sequence grouped into one incident; lending linked downstream (XPR-009); deterministic; restart-safe; manifest validates.

## Build order
config+types+util → asset/bigint → decoder → store(memory/pg) → detect state+rules+engine → invariant → alert → evidence → api → collector → replay → index → tests → docker → docs → verify.
