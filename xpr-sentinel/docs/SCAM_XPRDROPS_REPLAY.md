# xprdrops phishing-airdrop replay (acceptance test)

Replays the `xprdrops` unsolicited-airdrop phishing campaign. Run:

```bash
npx tsx src/replay/xprdrops.ts
node dist/replay/xprdrops.js
```

## Fixture provenance (exact reconciliation)
`fixtures/xprdrops/xprdrops_actions.json` is a **single, unmodified** live Hyperion `get_actions`
page, captured 2026-09-13 with:
`?account=xprdrops&filter=eosio.token:transfer&limit=1000&sort=desc`.

Exact composition (verified): **1,000** actions, **all** `eosio.token::transfer`, **all** `from=xprdrops`,
**all** `1.0000 XPR`, **one** memo fingerprint
(`🔔 Claim your $10,000 worth of $XPR airdrop on qrcodedynamic.com/qckoomb/ ✅`).
**Not synthetic, not modified, single API page** (no page-combining).

Reconciliation with the earlier "946 transfer + 54 xprdrops-token" figure: that figure was the
latest **1,000 actions of ALL types** (unfiltered). This fixture is deliberately **filtered to
`eosio.token:transfer`**, so it is 1,000 native-XPR transfers rather than 946 — both are exact
chain data; they differ only by the filter. The separate `XPRDROP`-token actions are out of scope
of this fixture; the engine still distinguishes native XPR (trusted) from a lookalike token via the
trusted-token registry (`symbolStatus=TRUSTED` in the result). **The URL is untrusted data and is
never fetched.**

## What the replay proves (all 15 asserted, all pass)
1. Detects the repeated 1-XPR transfers.
2. Groups them into **one** campaign (not hundreds of alerts).
3. Extracts and **defangs** the domain → `qrcodedynamic[.]com`.
4. Detects the **$10,000 vs 1 XPR** reward mismatch.
5. Counts unique recipients (**1,000** in the sample).
6. Calculates transfer velocity.
7. Preserves representative transactions.
8. Never opens the URL (SSRF-guarded reputation; no page fetch).
9. Never labels recipients compromised (alert text states this explicitly).
10. Distinguishes native XPR **bait** from the separate `XPRDROP` token.
11. Identifies native XPR (`eosio.token`, prec 4) as **TRUSTED/legitimate** while classifying
    the memo campaign as **high-confidence-phishing**.
12. Produces one HIGH-severity campaign alert.
13. Deterministic; no duplicate campaign after restart.
14. Records evidence (`manifest.sha256` validates).
15. Never requires `xprdrops` to be hard-coded as malicious.

## Result (captured)
- Transfers processed: **1,000**; unique recipients: **1,000**
- First/last observed: **2026-09-11T23:45:25Z** → **2026-09-13T02:21:53.5Z**
- Detection latency: **1 transfer** (URL + reward-mismatch + untrusted-domain = score 75 ≥ HIGH on the very first transfer)
- Classification: **high-confidence-phishing** (HIGH); native XPR treated legitimate: **true**
- Domain: **qrcodedynamic[.]com** (verdict: unverified — not on any denylist/allowlist)
- Signals: External claim URL · 10+ recipients/10min · Identical memo · Reward mismatch · Untrusted domain
- Evidence manifest: **valid**

## Sanitized alert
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

## False-positive protections
- A URL alone is never "malicious"; classification needs corroborating signals.
- Native/trusted tokens (contract+symbol+precision) are recognized and not called counterfeit.
- Official allowlisted senders / verified campaigns get strong negative weights.
- Recipients are never labeled compromised.
- Cluster attribution reports a confidence score, not certain human ownership.
