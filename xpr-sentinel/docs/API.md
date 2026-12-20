# API (read-only)

Base URL: `http://<host>:8080`. Every route is `GET`/`HEAD` only; any other method returns
`405`. No route mutates chain, wallet, or balance state.

## Operational
- `GET /health/live` → `{ "status": "live" }` (process up).
- `GET /health/ready` → 200 `{ "status": "ready" }` when ≥1 chain-ID-valid endpoint is healthy, else 503.
- `GET /metrics` → Prometheus text exposition.

## Incidents
- `GET /api/v1/incidents?limit=&offset=` → `{ incidents: Incident[] }` (newest first).
- `GET /api/v1/incidents/:id` → one `Incident` or 404.
- `GET /api/v1/endpoints` → `{ endpoints: EndpointHealthRecord[] }` (health, chainIdOk, head/lib, score).
- `GET /api/v1/rules` → `{ rules: RuleDoc[] }` (XPR-001..019 catalogue).

## Scam intelligence (for wallets/explorers to display warnings)
- `GET /api/v1/scams/campaigns?limit=&offset=` → campaign feed views.
- `GET /api/v1/scams/campaigns/:id` → one campaign + advisory `walletWarning`.
- `GET /api/v1/scams/accounts/:account` → campaigns where the account is the sender.
- `GET /api/v1/scams/domains/:domain` → campaigns for a (defanged) domain.
- `GET /api/v1/scams/tokens/:contract/:symbol` → campaigns for a token identity.
- `GET /api/v1/scams/feed?limit=` → recent classifications.

### Example feed item
```json
{
  "id": "CMP-ab0b4189bc5c48e4",
  "classification": "high-confidence-phishing",
  "confidence": 0.96,
  "severity": "HIGH",
  "reasons": ["External claim URL", "10+ unique recipients in 10 minutes",
              "Identical/near-identical memo", "Reward grossly exceeds transfer value", "Untrusted domain"],
  "firstSeen": "2026-09-11T23:45:25.000Z",
  "lastSeen": "2026-09-13T02:21:53.500Z",
  "sender": "xprdrops",
  "token": { "contract": "eosio.token", "symbol": "XPR", "precision": 4, "symbolStatus": "TRUSTED" },
  "recipientCount": 1000,
  "transfersPerMinute": 0.62,
  "evidence": {
    "transactions": ["2932b765...", "4ed608be..."],
    "memoFingerprint": "50d801c8254aa27bb81b072dc857210f",
    "domain": "qrcodedynamic.com",
    "defangedDomain": "qrcodedynamic[.]com"
  }
}
```

### Wallet display states (advisory; never auto-deployed)
`verified` · `unverified` · `likely-spam` · `suspected-phishing` · `confirmed-malicious`.
The feed never exposes PII or speculative human attribution, and never assigns a market value
to an unverified token.
