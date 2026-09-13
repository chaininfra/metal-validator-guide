# Threat model

## Mission & non-goals
XPR Sentinel exists to **detect and alert** on exploitation, accounting failure, drains, and
token-abuse on XPR Network fast enough for humans to respond. It is explicitly **not** an
automated defense actuator.

## Hard safety boundary (observe & alert only)
The release must NOT, and does not:
- sign or broadcast transactions;
- pause contracts, rotate permissions, seize or move assets;
- connect a wallet or store private keys;
- contact exchanges or other third parties;
- publish incident findings.

Enforcement:
- No signing/broadcasting library is present; `test/safety.test.ts` greps the source for
  `push_transaction`, `send_transaction`, `signTransaction`, signing libs, `.transact(`, and
  key-generation APIs and fails if any appear.
- The chain client only issues read RPCs (`get_info`, `get_actions`, `get_account`,
  `get_currency_balance`, `get_table_rows`, `get_code_hash`).
- The HTTP API rejects every method except `GET`/`HEAD` (returns 405).
- A future pause workflow may emit an **unsigned** proposal/runbook only; it is out of scope here.

## Assets we protect (detection targets)
- AMM/pool reserves (`proton.swaps`), lending markets (`lending.loan`), token supplies, and
  end-users targeted by phishing airdrops.

## Adversaries & modeled techniques
| Adversary | Technique | Rule(s) |
|-----------|-----------|---------|
| Contract exploiter | negative-quantity / sign-abuse withdraw | XPR-001, XPR-002 |
| Contract exploiter | balance conjuring / no-deposit withdrawal | XPR-003 |
| Contract exploiter | reserve/liability divergence (insolvency) | XPR-004 |
| Drainer | rapid multi-asset pool drain | XPR-005, XPR-006 |
| Fresh-account attacker | probe → scaled drain, exfil | XPR-007, XPR-008 |
| Launderer | stolen collateral into lending | XPR-009 |
| Evasion | keep moving after blocklisting | XPR-010 |
| Privileged abuse | setcode/updateauth/pause/msig | XPR-011 |
| Phisher | memo lure + claim URL | XPR-012 |
| Spammer | mass unsolicited distribution | XPR-013 |
| Social engineer | reward-value mismatch | XPR-014 |
| Impersonator | counterfeit trusted symbol | XPR-015 |
| Ghost-token pusher | worthless/unverified token spam | XPR-016 |
| Malicious infra | known-malicious claim domain | XPR-017 |
| Coordinated ring | shared memo/domain/funding clusters | XPR-018 |
| Returning campaign | dormancy → resurgence | XPR-019 |

## Trust & data-integrity assumptions
- Chain data is read from ≥2 independent Hyperion endpoints; **an endpoint reporting a
  different chain ID is never used**. Cross-endpoint disagreement is a monitored condition.
- Reversible (head) alerts are labeled `TENTATIVE`; only LIB-confirmed data is `IRREVERSIBLE`.
- Evidence bundles are content-hashed (`manifest.sha256`) and written atomically; tampering is
  detectable via `verifyManifest`.

## Abuse / misuse considerations
- **False accusation risk**: receiving an unsolicited token is *not* interaction — the scam
  engine never labels recipients compromised, and classifications require corroborating signals
  (a URL alone is not "malicious"). Cluster attribution reports a confidence score, never certain
  human ownership.
- **SSRF**: domain reputation never fetches the suspicious page; lookups reject loopback,
  private, link-local, CGNAT, and cloud-metadata hosts, and only call configured provider APIs.
- **Secret exposure**: API keys/webhook URLs are env-only and redacted from logs/alerts.
- **DoS/back-pressure**: bounded poll size, backoff+jitter, per-endpoint scoring, bounded
  in-memory windows.

## Residual risks
See [`LIMITATIONS.md`](LIMITATIONS.md): polling latency vs SHIP, reputation coverage without API
keys, price-free USD estimation, and single-node in-memory state for the MVP.
