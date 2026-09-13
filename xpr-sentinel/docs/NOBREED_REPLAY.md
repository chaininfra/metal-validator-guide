# nobreed replay (acceptance test)

Replays the September 12 2026 `proton.swaps` exploit executed by `nobreed` and asserts the
detection requirements. Run:

```bash
npm run replay            # tsx src/replay/replay.ts   (source)
node dist/replay/replay.js  # built artifact
```
Exit code is non-zero if the first CRITICAL alert is not the −1 XPR probe.

## Fixture provenance
`fixtures/nobreed/nobreed_actions.json` is the **live** Hyperion `get_actions` response for
`nobreed` (142 actions), captured 2026-09-12 and cross-agreed by three independent indexers
(protonuk, eosamsterdam, eosiomadrid). All fields — `block_num`, `block_id`, timestamps,
`global_sequence`, action data — are from the live API.

**One field is seeded, not from this stream:** `nobreed`'s account-creation time
(`2026-09-12T11:41:41Z`). `nobreed` was created by `wlcm.proton`, so the `eosio::newaccount`
does not appear in `nobreed`'s own action history; the creation time is taken from the preserved
creation transaction and injected via an `AccountInfoProvider`. `pools.json` (pre-incident pool
reserves, live capture) seeds the reserve baseline for the rapid-drain percentage.

## What the replay proves (all asserted, all pass)
1. First CRITICAL alert fires on **`withdraw -1.0000 XPR` at block 403086898** (tx `bcc2dfbc…`) — before the main drain.
2. `nobreed` is discovered from activity; it is never preconfigured as suspicious.
3. XPR-002 correlates the −1 / +1 pair.
4. The inline payout transfer is attached to the incident and counted once (142 actions processed, no double-count).
5. XPR-007 flags the fresh account (age ≈ 5h 42m at the probe).
6. All **14** drained assets group into **one** incident (XPR-006 multi-asset).
7. XPR-009 links the `lending.loan` supply+borrow as **downstream** use of stolen collateral.
8. Deterministic: same incident id / score / rule set across runs.
9. Restarting over the same store yields **0** new signals (dedup).
10. The evidence `manifest.sha256` validates.
11. Incidents promote `TENTATIVE → IRREVERSIBLE` as LIB advances.

## Result (captured)
- Actions processed: **142**
- First CRITICAL trigger: block **403086898**, `proton.swaps::withdraw`, **`-1.0000 XPR`**
- Incident: `INC-f2e43695eb580ca3`, score **510**, rules **XPR-001, 002, 003, 005, 006, 007, 008, 009, 011**
- Distinct withdraw symbols: **14**; XPR-004 invariant divergences: **14**
- Reserve % on main drain: **97.84%**; restart new signals: **0**; manifest: **valid**
- Detection lead time: the −1 probe fires CRITICAL at **17:19:32**, ~**4m31s before** the main drain at **17:24:03**.

## Escalation trace (from the run)
`NEW` CRITICAL @403086898 (−1 XPR, XPR-001+007, score 120) → `+XPR-002` (220) → `+XPR-003` (300)
→ main drain `+XPR-008` (360) → `+XPR-005` (440) → … → final **510**.
