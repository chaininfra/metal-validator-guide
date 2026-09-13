# Detection rules

All thresholds/weights live in `config/default.json` and are hot-swappable. Rules are pure
functions and unit-tested independently. Amounts are signed base units; negatives are preserved.

## Core exploit / accounting / drain rules

| ID | Title | Severity | Fires when |
|----|-------|----------|-----------|
| XPR-001 | Non-positive financial input | CRITICAL | A financial action expected to receive a positive asset carries `amount <= 0`. Covered actions are config-driven per contract; a documented `negativeAllowlist` exempts protocol-legitimate negatives. |
| XPR-002 | Negative/positive withdrawal pair | CRITICAL | Same account/contract/tokenContract/symbol/precision does a negative withdrawal then an **equal** positive one within `pairWindowSec`. |
| XPR-003 | Withdrawal without funded balance | CRITICAL | A protocol pays out an account with **no deposit observed within retained history** (stated as such — not proof of zero balance). |
| XPR-004 | Contract accounting divergence | CRITICAL | Reported reserve > actual contract balance beyond tolerance (negative solvency margin). Snapshot-based; `actual` provenance is always stated. |
| XPR-005 | Rapid pool drain | CRITICAL | >1% of reserve in 1 min, >5% in 5 min, or an absolute token threshold. Works without price feeds; if reserve baseline is unknown only the absolute path fires (and says so). |
| XPR-006 | Multi-asset drain | HIGH | One account withdraws ≥3 distinct assets from a protocol within `multiAssetWindowSec`. |
| XPR-007 | Fresh-account protocol abuse | HIGH | Behavioral scoring of accounts ≤24h old (also emits a deposit-tag-transfer signal). **Freshness alone can never reach CRITICAL.** |
| XPR-008 | Probe-to-drain escalation | CRITICAL | A small successful primitive followed by the same primitive ≥`probeEscalationFactor`× larger. Correlates probe + drain into one incident. |
| XPR-009 | Stolen-fund lending correlation | HIGH | Funds received from a critically-flagged incident are supplied/borrowed on `lending.loan`. Described as **downstream**; asserts no independent lending vulnerability. |
| XPR-010 | Blocklisted account still moving funds | CRITICAL | A blocklisted account authorizes an outbound transfer after listing — verifying the blocklist is not enforced by observed behavior. |
| XPR-011 | Security-sensitive contract change | HIGH | setcode/setabi/updateauth/linkauth, pause, blocklist, msig/recovery. Account-setup `updateauth` (no prior financial activity) is INFORMATIONAL and does not open an incident. |

## Token-abuse / scam-intelligence rules

| ID | Title | Severity | Fires when |
|----|-------|----------|-----------|
| XPR-012 | Phishing memo | HIGH/CRITICAL | Memo carries a claim URL + lure language + reward mismatch + untrusted/malicious domain. A URL alone is **not** malicious. URLs are always **defanged** in output. |
| XPR-013 | Mass unsolicited distribution | HIGH | Substantially identical transfers to many unique recipients: 10/10min, 50/1h, 250/24h. Fuzzy memo matching resists emoji/case/referral-code evasion. |
| XPR-014 | Reward-value mismatch | HIGH | Promised reward grossly exceeds transfer value (e.g. $10,000 vs 1 XPR). No live price required. |
| XPR-015 | Counterfeit trusted symbol | CRITICAL | An untrusted contract issues/transfers a symbol impersonating a registered token. Identity = **contract + symbol + precision**; both identities are shown. |
| XPR-016 | Ghost / unverified token | MEDIUM | New/low-reputation token with spam-distribution traits. Classified UNVERIFIED unless combined with a phishing lure/URL/impersonation, which escalates it. |
| XPR-017 | Malicious-domain campaign | CRITICAL/HIGH | Domain reputation via internal denylist/allowlist + optional providers (URLhaus, GSB, VT, PhishTank, OpenPhish). SSRF-safe; never fetches the page; results cached with provenance. |
| XPR-018 | Coordinated scam cluster | HIGH | Multiple campaigns share memo fingerprint / domain / funding. Reports a confidence score and the supporting evidence — never certain human ownership from one weak signal. |
| XPR-019 | Scam campaign resurgence | HIGH | A dormant sender/token/domain/memo fingerprint resumes activity after a dormancy gap. |

## Incident risk scoring (config `scoring.weights`)

| Signal | Points |
|--------|-------:|
| Non-positive financial input | +100 |
| Matched negative/positive withdrawal pair | +100 |
| Accounting divergence | +100 |
| Withdrawal without deposit | +80 |
| Pool loses >1% in one minute | +80 |
| ≥3 assets withdrawn | +40 |
| Fresh account | +20 |
| Small probe → large action | +60 |
| Immediate exchange-style transfer | +30 |
| Blocklisted account still transferring | +100 |

Thresholds: **≥100 Critical, 70–99 High, 40–69 Medium, <40 Informational.** Each distinct
signal is counted once; every alert includes the contributing `scoreBreakdown`.

## Campaign scoring (config `scam.weights`)

| Signal | Points |
|--------|-------:|
| External claim URL | +25 |
| 10+ unique recipients / 10 min | +25 |
| 50+ unique recipients / 1 h | +30 |
| Identical/near-identical memo | +20 |
| Reward grossly exceeds transfer value | +30 |
| Untrusted domain | +20 |
| Known-malicious domain | +100 |
| Wallet-connect / credential request | +50 |
| Trusted-symbol impersonation | +100 |
| New/unverified token contract | +20 |
| No meaningful liquidity | +15 |
| Unicode/confusable impersonation | +40 |
| Official allowlisted sender | −100 |
| Verified legitimate campaign | −50 |

Classifications: known-malicious domain → **confirmed-malicious**; ≥70 →
**high-confidence-phishing**; 40–69 → **suspicious**; 20–39 → **unverified-token**;
allowlisted/verified → **likely-legitimate-campaign**; else **insufficient-evidence**.
Confidence = clamp(score/125).
