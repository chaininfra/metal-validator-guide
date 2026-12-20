# Limitations & known gaps

Stated plainly so operators are not misled.

## Ingestion
- **Polling, not streaming (MVP).** Uses Hyperion `get_actions` polling (1–2s). The collector
  interface is designed for a **State History Plugin (SHIP)** streaming source to replace polling
  in Phase 2.
- **Duplicate ratio (reconciled in Phase 1).** The original ~8.5× observed/unique ratio was a
  bug: a single global timestamp watermark shared across all contract filters, plus a stuck
  re-fetch of dense (>`limit`) timestamps. Fixed with **per-contract cursors + a monotonic
  global-sequence emission filter + skip-based draining**. Re-measured live: **~1.0×** (near-zero
  duplicate emission), head-ingestion lag ~0 blocks, 0 cursor rewinds. Cross-endpoint/fork
  duplicates (when they occur) are still caught by persistent de-dup and attributed via
  `xpr_sentinel_actions_duplicate_total{reason,endpoint}`.
- **LIB vs head.** Head-ingestion lag (how far behind chain head we've processed) is the freshness
  measure and is ~0. LIB lag (~330 blocks, ~2.75 min) is Antelope's finality distance, not an
  ingestion delay; incidents remain `TENTATIVE` until LIB confirms.
- **Indexer dependence.** Detection quality tracks the health/completeness of the Hyperion
  indexers. Endpoints reporting a different chain ID are excluded outright; if none are healthy,
  `/health/ready` returns 503 and no detection occurs.
- **Fork handling** is dedup-based (fork re-inclusion won't duplicate an incident). The MVP does
  not actively *retract* a tentative incident whose block is orphaned and never re-included; such
  an incident simply never promotes to IRREVERSIBLE. Explicit retraction is Phase 2.

## Detection
- **XPR-003 "no deposit"** means *no deposit observed within retained history* — it is not a
  proof of zero balance. Stated in the alert.
- **XPR-004 accounting divergence** is snapshot-based. Historical per-block contract balances
  are generally unavailable via public APIs, so in replay the "actual" side is *derived from the
  observed action stream* (provenance is always recorded). In live mode it reads current pool
  tables + `get_currency_balance`; a live check mixes "now" balances with reported reserves and
  should be interpreted accordingly.
- **XPR-005 reserve baseline.** Percentage drain needs a reserve baseline (pools table / seeded
  fixture). Without it, only the absolute-token threshold path fires, and the alert says the
  reserve was unknown.
- **Campaign windowed signals reflect the current sliding window** at the latest event, not the
  historical peak. A campaign that was once bursty may show lower current-window rates later; the
  persistent signals (URL, memo, mismatch, domain) keep the classification stable. Peak-window
  tracking is Phase 2.

## Scam / token-abuse
- **Domain reputation.** Without configured provider keys (Google Safe Browsing, VirusTotal) or
  enabled feeds (URLhaus, PhishTank, OpenPhish), a domain is `unverified` unless it is on the
  internal denylist/allowlist. "Untrusted" ≠ "malicious". The service never fetches suspicious
  pages.
- **No price feeds.** Reward-value mismatch and drain detection work in token units without
  prices. USD figures are supplemental and only shown when a trusted price source is available;
  the tool never assigns a market value to an unverified token.
- **Trusted-token registry** is seeded with major ecosystem tokens; it should be expanded per
  deployment. Counterfeit detection is only as complete as the registry.

## State & scale
- **Single-process, in-memory detection state** (account/campaign windows) in the MVP. Incidents,
  cursor, dedup, and endpoint health persist to PostgreSQL, but the rolling detection windows do
  not survive a restart (they rebuild as new actions arrive; already-seen actions are not
  reprocessed due to dedup). Horizontal scaling / shared detection state is Phase 2.

## Safety
- Observe & alert only — by design it cannot pause, sign, seize, or contain. Containment is a
  human/BP action performed outside this tool. This is a deliberate limitation, not a defect.

## Tooling note
- ESLint uses the v9 flat config (`eslint.config.mjs`); the legacy `.eslintrc` + ESLint 8 path
  crashes under Node 26 due to a transitive `fast-glob` incompatibility. `tsc --noEmit` (strict)
  is the primary type gate.
