# Incident runbook

XPR Sentinel **detects and preserves**. Every containment action below is **human-approved and
human-executed**. The service never signs, pauses, rotates, or seizes.

## 1. Detection
- An alert arrives (console/JSON/webhook/Slack/Telegram/PagerDuty) or appears at
  `GET /api/v1/incidents` (exploit) / `GET /api/v1/scams/feed` (token-abuse).
- Note `status`: `TENTATIVE` (reversible head data) vs `IRREVERSIBLE` (LIB-confirmed).

## 2. Validation
- Re-check the triggering `trxId`/`blockNum` on a **second independent** endpoint/explorer.
- Confirm the `scoreBreakdown` and `triggeredRules` make sense for the observed actions.
- For scam campaigns: confirm the domain is **defanged** in all comms; do **not** open it.
- Wait for `IRREVERSIBLE` before irreversible human decisions, unless the tentative signal is
  strong enough to justify acting on head data (documented judgment call).

## 3. Evidence preservation
- Locate the bundle: `evidence/<INCIDENT_ID>/` or `evidence/scams/<CAMPAIGN_ID>/`.
- Validate integrity: `sha256sum -c manifest.sha256` (or `verifyManifest`).
- Snapshot before/after balances and pool/table state out-of-band if needed.

## 4. Notification
- Page the protocol/security on-call (PagerDuty fires for CRITICAL/HIGH when configured).
- Share the incident id, defanged summary, and evidence path. **Do not** publish externally
  from this tool.

## 5. Human-approved containment (performed OUTSIDE this tool)
- Options a human/BP-multisig may choose: pause the affected contract, rotate keys via the
  governance/`eosio.wrap` path, blocklist accounts, freeze markets. Sentinel can *draft an
  unsigned proposal/runbook* to assist — it never signs or submits it.
- Verify the containment actually took effect on-chain (Sentinel keeps watching — e.g. XPR-010
  will fire if a blocklisted account still moves funds, revealing non-enforcement).

## 6. Recovery
- Track any recovery/seizure transactions as normal on-chain activity (they will surface as
  XPR-011 security-sensitive changes). Reconcile recovered vs outstanding balances manually.

## 7. Post-incident reconciliation
- Produce an asset-by-asset ledger (drained, borrowed, moved, frozen, recovered).
- Feed learnings back into config: new `negativeAllowlist` entries, tuned thresholds, new
  trusted-token registry entries, new denylist domains, new verified-campaign senders.
- File a post-mortem; attach the validated evidence manifests.

## Sample critical alert (nobreed replay, first CRITICAL)
```json
{
  "kind":"alert","severity":"CRITICAL","status":"TENTATIVE","score":120,
  "incidentId":"INC-f2e43695eb580ca3","account":"nobreed","accountAgeSeconds":20271,
  "contract":"proton.swaps","action":"withdraw","signedQuantity":"-1.0000 XPR",
  "token":{"contract":"eosio.token","symbol":"XPR","precision":4},
  "blockNum":403086898,"trxId":"bcc2dfbc...2b08",
  "triggeredRules":["XPR-001","XPR-007"],
  "scoreBreakdown":{"nonPositiveInput":100,"freshAccount":20},
  "priorDepositsFound":false,
  "recommendedHumanActions":["OBSERVE ONLY — this service does not sign, broadcast, pause, or seize.", "..."]
}
```

## Local replay commands
```bash
npm run replay                    # nobreed exploit acceptance
npx tsx src/replay/xprdrops.ts    # xprdrops phishing acceptance
sha256sum -c evidence/replay/<INCIDENT_ID>/manifest.sha256
```
