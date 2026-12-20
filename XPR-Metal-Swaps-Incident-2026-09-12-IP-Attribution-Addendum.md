# Addendum A — Source-IP Attribution Analysis for `nobreed`

**Parent report:** XPR-Metal-Swaps-Incident-2026-09-12-Forensic-Report.md
**Addendum objective:** Determine whether any reliable evidence identifies the **source IP address** used to create or operate the exploit-execution account `nobreed`.
**Scope discipline:** Lawful, defensive, public-evidence-only. No infrastructure scanning, no auth bypass, no third-party contact, no deanonymization of a private person from unsupported inference. All on-chain artifacts were pulled from public XPR Network APIs already preserved in `raw/`.
**Analysis time:** 2026-09-12, continuing the incident snapshot.

---

## REQUIRED CONCLUSION

# `NO SOURCE IP RECOVERABLE FROM PUBLIC EVIDENCE`

No IP address can be attributed to `nobreed` from any public source. XPR Network / Antelope records **no network-layer data** in blocks, transaction traces, or Hyperion history — verified directly against the preserved traces (the only fields present are `@timestamp, account_ram_deltas, act, action_ordinal, block_id, block_num, creator_action_ordinal, global_sequence, producer, receipts, timestamp, trx_id` — none carry an origin IP, ingress node, user agent, or session ID). No public incident report, researcher write-up, GitHub artifact, or intentionally-published log containing an IP tied to this incident exists at snapshot time. **No candidate IP is presented, because none was found. No infrastructure IP is being passed off as an attacker IP.**

An IP *may* still exist in **private, provider-controlled logs** (principally Metallicus/WebAuth, and secondarily whichever RPC ingress the attacker used and the funding exchange). Recovering it requires the internal preservation + correlation work specified in §6–§7 below, and in most cases lawful process. This is a live, time-sensitive gap: the relevant logs have short retention.

---

## 1. Executive conclusion

- XPR Network transactions are **signed blobs broadcast over a P2P/RPC network**; the chain stores the signature and the packed transaction, never the TCP peer that submitted it. This was confirmed empirically, not assumed (§4).
- The `nobreed` activity split across **two distinct submission paths**, which matters because they are logged by **different parties**:
  1. **The exploit itself** (account setup after creation, the ±1 XPR probe, the main drain, all 58 `withdraw` calls, `entermarkets`, both `borrow` calls, and the large direct `nobreed → sal2i4qb5byz` transfers) was authorized by **`nobreed@active`** and carried a single **`SIG_K1_…`** signature — i.e. **signed locally with the attacker's own K1 private key and broadcast directly to an RPC endpoint**. The tight 1.5–2 s cadence of the 58 withdraws indicates **automated scripting against an RPC node**, not hand-clicking a wallet UI.
  2. **11 of the exfil transfers** were authorized by **`nobreed@webauth`** and reached the chain as **`webauthn::exec`** actions — i.e. the inner transfer was signed with the account's `eth_public_key` WebAuth credential and **submitted to the `webauth.com` transaction-push service**, which signed and broadcast the outer transaction (its `webauth.com@push` key, `EOS7hhF3Jq5HdCmcLBaL…`, is the only authority that can satisfy `nobreed@webauth`).
- **Account creation** was performed by the **Metallicus/Proton onboarding backend** (`wlcm.proton@newacc`, delegating to `admin.proton@light` / `eosio.proton@eosio.code` / `protonwallet@active`) — the attacker's device made an **onboarding/signup request to Metallicus**, which then created the account. The **credential-setup** transaction was signed by the attacker's own **`nobreed@owner`** K1 key.
- Therefore the **single richest lawful attribution avenue is Metallicus/WebAuth-controlled telemetry**: it operates both the `wlcm.proton` onboarding service (holds the signup request's origin IP) **and** `webauth.com` (holds the origin IP for the 11 push submissions, plus any WebAuth session/device identifiers). Metallicus **is the incident responder**, so this is internal evidence, not something requiring third-party subpoena — but it does require them to **preserve and correlate now**.
- The RPC ingress for the core exploit is a **weaker** avenue: we cannot tell from public data **which** RPC endpoint the attacker's script hit (the transaction propagated to every node via P2P; only the *first-hop* node logged the client IP, and that node is unknown). If it was a public community RPC or a BP API, that operator's reverse-proxy logs would hold it; if it was the attacker's own node, no third party has it.
- The funding source (`kucoinrise15`) and destination deposit accounts are **exchange-controlled** avenues that, at best, identify a **funder/casher-out** (subject to KYC and lawful process) — **not necessarily the operator**, and never a directly-attributed transaction IP.

**Bottom line:** what happened, how, and where the money went are established in the parent report to High confidence. **Who, by network origin, is not answerable from public evidence** and is only conditionally answerable from private logs that must be preserved immediately.

---

## 2. Submission-path analysis (per key transaction)

Method: for each transaction I inspected (a) the **on-chain action authorization**, (b) the **outer packed-transaction signature(s)** from `get_block`, and (c) for `webauthn::exec`, the full wrapped-transaction fields. "Signer" = key that produced the outer signature; "Broadcaster" = the party whose service put the packed tx on the wire; "Origin-log holder" = who would have the client IP.

| Event | Tx (prefix) | Action auth | Outer sig | Likely submission path | Origin-log holder |
|---|---|---|---|---|---|
| Account creation | `fe5cfcda…` | `wlcm.proton@newacc` | `SIG_K1_JzFr8n…` (Metallicus onboarding key) | **Metallicus/Proton onboarding backend** (WebAuth Wallet signup → `wlcm.proton`). Attacker's device made an HTTP onboarding request; Metallicus created the account. | **Metallicus** (onboarding API / CDN-WAF in front of it) |
| WebAuth credential + key setup | `c3dfc3e3…` | `nobreed@owner` | `SIG_K1_KevxRJ…` (attacker owner key `PUB_K1_7KPb3J…`) | Signed on attacker device; broadcast **direct to RPC / wallet backend** | RPC ingress operator (unknown which) and/or WebAuth Wallet backend |
| Initial funding | `85614099…` | `kucoinrise15@active` | (exchange hot-wallet key) | **Exchange withdrawal** — this is the *exchange's* transaction, triggered by an off-chain withdrawal request. Not the attacker's broadcast. | **Exchange** (withdrawal-request IP + KYC of the requesting account) |
| First probe (±1 XPR) | `bcc2dfbc…` | `nobreed@active` | `SIG_K1_…` (attacker active key) | **Local K1 signing → direct RPC broadcast** | RPC ingress operator (unknown which) |
| **Main drain** | `1fee7e10…` | `nobreed@active` ×2 | `SIG_K1_KfRozK…` (attacker active key) | **Local K1 signing → direct RPC broadcast**; automated | RPC ingress operator (unknown which) |
| All 58 `withdraw`, `depositprep`, `entermarkets`, 2× `borrow`, direct `→ sal2i4qb5byz` transfers | (many) | `nobreed@active` | `SIG_K1_…` | **Local K1 signing → direct RPC broadcast**; 1.5–2 s cadence ⇒ scripted | RPC ingress operator (unknown which) |
| 11 exfil transfers (nonce 0–10) incl. **last observed** `f0853c8e…` | `0110c79a…` … `f0853c8e…` | `nobreed@webauth` | `SIG_K1_KAfWpv…` (= `webauth.com@push`) | **`webauth.com` transaction-push service**: inner transfer signed with `eth_public_key` credential on device, POSTed to webauth.com, which signed+broadcast the outer tx | **`webauth.com` (Metallicus)** — origin IP of the device that called the push API |

### `webauthn::exec` field-by-field (what each field can and cannot reveal)

Observed across all 11 execs (representative = nonce 0, tx `0110c79a…`):

| Field | Observed value | What it reveals | What it does **not** reveal |
|---|---|---|---|
| `nonce` | `0`…`10`, strictly sequential | Ordering; a single controller incrementing a counter → same client/session across all 11 | No network info |
| `rpid` (relying-party ID) | `webauth.com` | The WebAuth relying party the credential is bound to → path went through webauth.com | It is a **domain**, not an IP or device address |
| `key` (credential ref) | `["eth_public_key","03A1883938302A7DF9B79A1C7E51865A2B3903BE"]`, `user_presence: 0` | Credential is an **Ethereum-style secp256k1 key**, not a hardware FIDO2 passkey; `user_presence:0` = no hardware user-presence gesture required (software/headless-friendly) | Cannot be reversed to an IP; a public key is not an address |
| `signature.signature` | 65-byte secp256k1 sig (r‖s‖v) | Proves possession of the credential private key | Cryptographic only — **no network metadata derivable from a signature** |
| `signature.auth_data` | **empty** | — | Would (in real FIDO2) hold authenticator data; **empty here**, so no authenticator/AAGUID leakage |
| `signature.client_json` | **empty** | — | In real WebAuthn this is `clientDataJSON` and would carry the **origin** — but (a) it is empty here, and (b) even if present it is a **web origin (domain)**, never an IP |
| `permissions` | `[{nobreed, active}]` | The inner transfer draws on `nobreed@active` | No network info |
| `trx.expiration` | ~7 min after inclusion (e.g. 17:35:12 for a 17:28 tx) | Client clock roughly synced to chain time; consistent with a normal wallet TAPOS window | Not a timezone/geo signal |
| `trx.ref_block_num` / `ref_block_prefix` | e.g. `41177` / `1630454700` | TAPOS reference to a recent block ⇒ client had a **fresh chain head** (was connected to a synced node/API moments earlier) | Does not name which node; not an IP |
| `trx.actions[].data` | packed transfer (to, qty, memo) | The exfil transfer payload | No network info |

**Key point:** the WebAuth/`webauthn::exec` layer confirms the *service path* (webauth.com push) but contributes **zero** origin-IP data on-chain — `client_json` (the one field that could carry an origin) is empty, and even populated it would be a domain, not an IP.

### Who holds the originating request logs
- **11 exec transfers →** `webauth.com` (Metallicus) has the HTTP request that carried the signed inner tx, including its connecting IP / `X-Forwarded-For`, and any WebAuth session/device identifier.
- **Account creation →** `wlcm.proton` onboarding backend (Metallicus) has the signup request IP.
- **~120 direct `nobreed@active/owner` txs (the actual exploit) →** the **RPC endpoint the attacker's script targeted** has the client IP. **Which endpoint that was is not knowable from public data.** Candidates: a public community RPC, a BP `push_transaction` API, or the attacker's own node. Only the true first-hop node logged the client; all other nodes saw it via P2P relay from a peer, not from the attacker.

---

## 3. Public evidence reviewed (Phase 2)

Lawful, public sources only. Nothing probed, enumerated, or authenticated.

| Source | What was checked | Result |
|---|---|---|
| Preserved on-chain traces (`raw/`) | Every `nobreed` action, block records for creation/credential/drain/first-exec, all 11 `webauthn::exec` payloads | **No network/origin fields exist** (schema enumerated in §4) |
| Public XPR RPC `net` API | `/v1/net/connections` on protonuk (HTTP 403) and greymass (HTTP 404) | **Not exposed** (as expected). No public P2P peer/ingress data |
| Hyperion history schema | Top-level action + transaction fields | Post-consensus only; **no first-seen-node / ingress IP** |
| Web search — Metallicus/Metal X incident, "proton.swaps exploit Sept 2026", "nobreed" | metalx.com, xprnetwork.org, general web | Only the **2024** "Loan Protocol Update" surfaces; **no Sept-12-2026 swaps post-mortem, no network indicators, no IP** published at snapshot |
| Web search — security researchers / abuse reports with an IP tied to this incident | general web, security news | **None found** |
| GitHub / public Grafana-Kibana / published WAF or reverse-proxy logs | search | **None found**; no owner has intentionally published logs for this incident |

No public reverse-proxy, CDN, WAF, or relay logs for this incident are published. No transaction-relay documentation reveals a per-transaction origin. No block-producer incident report with network indicators exists at snapshot.

---

## 4. Why no IP is technically derivable from the chain (verification)

- **Block record** (`get_block`, blocks 403046356 / 403046364 / 403087440 / 403087921): contains `producer`, `timestamp`, packed transactions, and `SIG_K1_…` signatures only. No peer/socket/IP field exists in the Antelope block schema.
- **Transaction trace** (Hyperion `get_transaction` / `get_actions`): fields are `@timestamp, account_ram_deltas, act, action_ordinal, block_id, block_num, creator_action_ordinal, global_sequence, producer, receipts, timestamp, trx_id`. **No ip/addr/host/origin/user-agent/forwarded/remote/client/device/session field** (checked programmatically).
- **Signatures** are secp256k1 (`SIG_K1_…`) over the transaction digest. A signature/public key/tx-id/block-hash **cannot** be reversed into an IP — this is cryptographically impossible, not merely unavailable.
- **`producer`** (brotonbp, blocksforge, bloxprod, …) is only the BP that *sequenced* the block. It is explicitly **not** the submission origin.
- **P2P/RPC ingress telemetry** (which node first received the tx, and from what client IP) is a **node operator's local nodeos/reverse-proxy log**, never written to the chain and not preserved by public indexers.

---

## 5. Candidate IP table (Phase 2 output)

| IP | Source | Exact evidence | Associated tx/session | First observed | Confidence | Alternative explanation |
|---|---|---|---|---|---|---|
| — | — | **No IP address was found in any public source.** | — | — | — | — |

**The table is intentionally empty. No IP is asserted. No infrastructure address is being presented as an attacker IP.**

---

## 6. Rejected false leads

Each below was considered and rejected as **not** attacker-origin evidence:

| Rejected item | What it actually is | Why rejected |
|---|---|---|
| BPs `brotonbp`, `blocksforge`, `bloxprod` | Block producers that sequenced the relevant blocks | Producer ≠ submitter; explicitly excluded |
| `kucoinrise15` (+ its key `EOS5ZvSDtTTJtEU7…`) | Long-lived (created 2022-11-18), ≥10,000-action **exchange hot wallet** that funded gas | Funding source infra; identifies at most a funder, not an origin IP; name "kucoin*" is **not** proof of KuCoin |
| `kcdeposit4in` / `mexcloanloan` / `unionchainpi` / `gatedeposit` | Exchange/OTC deposit gateways (see parent §10) | Exchange infrastructure; deposit memos are tags, not IPs |
| `webauth.com` + `webauth.com@push` key `EOS7hhF3Jq5HdCmcLBaL…` | The transaction-push **service** (broadcaster for 11 txs) | A relay/broadcaster and a public key — infrastructure, not the attacker's client IP |
| `rpid = webauth.com` | WebAuth relying-party **domain** | A domain string, not an IP or device |
| WebAuth credential `03A1883938302A7DF9B79A1C7E51865A2B3903BE` | The account's `eth_public_key` | A public key; cannot yield an IP |
| Public keys `PUB_K1_7KPb3J…` (attacker), signatures `SIG_K1_…` | Cryptographic material | No network info derivable |
| RPC endpoints protonuk / eosamsterdam / eosiomadrid / greymass (and their geographies) | The **observer** nodes I queried for evidence | Where *I* read data; unrelated to where the attacker submitted |
| Producer/inclusion timing, first indexer to display the tx | Consensus/indexing artifacts | Excluded as geo/origin signals per constraints |
| Activity window 11:41–19:25 UTC (continuous ~8 h) | Behavioral observation only | Reported as **weak behavioral** note; **no timezone/geographic inference drawn** |

---

## 7. Exact private logs needed (Phase 3 — evidence classification)

Distinguishing who controls what:

- **Publicly obtainable:** on-chain facts only (already exhausted; no IP).
- **Metallicus-controlled (highest value, and Metallicus *is* the responder):**
  1. `wlcm.proton` **onboarding/signup** request log for the account-creation call (§Phase-1 creation row) — connecting IP, `X-Forwarded-For`, request ID, user agent, device/session ID, account-registration metadata.
  2. `webauth.com` **transaction-push** access logs for the **11 exec submissions** (nonce 0–10) — connecting IP per submission, request ID, WebAuth **session/credential identifier**, user agent, timestamps to ms.
  3. `webauth.com` **credential-registration** log for credential `03A18839…` (enrollment IP/session).
  4. **WebAuth Wallet API/session telemetry** and any **Metal X frontend CDN/WAF** access logs (if the attacker touched the web frontend).
- **RPC-operator-controlled:** reverse-proxy / nodeos `http_plugin` access logs at **whichever endpoint received the ~120 direct `nobreed@active` broadcasts**. Unknown which operator; may be a public community RPC, a BP API, or the attacker's own node (in which case unrecoverable).
- **Block-producer-controlled:** BP `push_transaction` ingress logs, *if* the attacker used a BP's public API as the entry point.
- **Exchange-controlled (lawful process):** the funding exchange's **withdrawal-request IP + KYC** for the account behind the 12,300.4995 XPR (tx `85614099…`); destination exchanges' **deposit crediting IP + KYC** for kcdeposit4in/mexcloanloan/unionchainpi flows.
- **Requires user consent / emergency-disclosure / subpoena:** all exchange KYC linkage; any ISP resolution of a recovered IP to a subscriber; any cross-provider correlation of device identifiers to a person.

**Correlation keys available to tie logs to the chain:** transaction IDs (§ parent 16d), the **WebAuth credential `03A18839…`** and `rpid webauth.com`, the sequential **exec nonces 0–10**, the account name `nobreed`, and precise UTC timestamps (ms) of each event.

---

## 8. Preservation-request checklist (Phase 5)

**Full window:** `2026-09-12T11:30:00Z` → `2026-09-12T19:40:00Z`.
**Priority ±10-minute sub-windows:** 11:41:41 (creation), 11:41:45 (WebAuth enroll), 17:13:11 (funding), 17:19:32 (first probe), 17:24:03 (main drain), 17:35:33–17:37:18 (lending supply + both borrows), 19:25:38 (last observed tx).

| Log owner | Data required | UTC window | Correlation field | Retention risk | Expected evidentiary value |
|---|---|---|---|---|---|
| **Metallicus / Metal X** | Frontend CDN/WAF + app access logs; any server-side event tying a session to `nobreed` | Full + all priority windows | `nobreed`, tx IDs, WebAuth session ID | Medium (CDN/WAF logs often 7–30 d) | **High** if attacker used the web frontend |
| **WebAuth (`webauth.com` push service)** | Push-API access logs for the **11 exec submissions**; connecting IP, XFF, request ID, session/credential ID, user agent, ms timestamps, RPC method + body hash | 17:28:03–19:25:38 (each nonce), full window | Credential `03A18839…`, nonces 0–10, tx IDs (`0110c79a…`→`f0853c8e…`) | **High** (app logs rotate fast) | **Highest** — direct device→submission link for 11 txs |
| **WebAuth credential-registration service** | Enrollment record for credential `03A18839…`: registration IP/session, device, account-registration metadata | 11:41:45 ±10 min | Credential `03A18839…`, `nobreed` | High | **High** — earliest device fingerprint |
| **`wlcm.proton` onboarding service** | Signup/onboarding request that created `nobreed`: source IP, XFF, request ID, user agent, device ID, KYC/registration metadata | 11:41:41 ±10 min | `nobreed`, creation tx `fe5cfcda…` | High | **High** — origin of the very first action |
| **CDN/WAF provider (fronting the above)** | Edge access logs, connecting IP + XFF chain, request IDs, TLS/JA3 if recorded, VPN/Tor flags if already tagged | Full + priority | Request IDs, `nobreed`, credential | Medium-High | **High** — the true client IP behind the proxy chain |
| **Load balancer / reverse proxy** | Upstream connection logs, `X-Forwarded-For`, connecting IP, request ID | Full + priority | Request IDs | High | **High** — links edge IP to backend request |
| **RPC-node operators (public + BP APIs)** | `http_plugin`/reverse-proxy access logs for `push_transaction` (or `send_transaction`) carrying the ~120 direct `nobreed@active` txs; client IP, XFF, UA, ms timestamp, body hash, tx ID | 17:19:32–18:46:24 (drain+borrow+direct transfers), full window | tx IDs (probe `bcc2dfbc…`, drain `1fee7e10…`, borrows `1a2b0223…`/`29ae9dcb…`), `nobreed` | **Very high** (RPC logs rotate hourly/daily) | **High if the ingress node is identified**; the core exploit's true origin lives here |
| **Block producers** (brotonbp, blocksforge, bloxprod + others in window) | `push_transaction` ingress logs if their public API was the entry point; peer/relay logs | Full + priority | tx IDs, `nobreed` | Very high | **Medium** — only if a BP API was the entry point |
| **Funding exchange (behind `kucoinrise15`)** | Withdrawal-request record for 12,300.4995 XPR: requesting-account ID, KYC, request IP, ms timestamp | 17:13:11 ±10 min (and preceding request) | Withdrawal tx `85614099…`, amount, dest `nobreed` | Medium (exchange retention longer, but request logs shorter) | **Medium** — identifies funder, not necessarily operator; needs lawful process |
| **Destination exchanges (kcdeposit4in→KuCoin-pattern, mexcloanloan→MEXC-pattern, unionchainpi→OTC)** | Deposit-crediting + downstream withdrawal records, account IDs, KYC, IPs | 17:28–19:25 + any later cash-out | Deposit memos (`2097523422`, `2097523472`, `114421`), tx IDs | Medium | **Medium** — identifies casher-out; needs lawful process |

**Preserve for each (litany):** source IP; `X-Forwarded-For` chain; proxy/CDN connecting IP; request ID; UTC timestamp (ms); RPC method + request-body hash; transaction ID; WebAuth credential/session identifier; user agent; device identifier; authentication events; account-registration metadata; **failed requests immediately preceding the exploit** (probing/errors often precede the first success at 17:19:32); VPN/proxy/Tor indicators **if already recorded** (do not attempt to generate them); exchange account + KYC correlation **subject to lawful process**.

**Action now:** issue preservation holds immediately — RPC/app/WAF logs in the priority windows are the shortest-lived and most valuable. Metallicus can act on items 1–4 internally without external process.

---

## 9. Remaining attribution gaps

1. **Which RPC ingress received the core exploit** (the ~120 direct `nobreed@active` broadcasts) is unknown from public data — without it, the highest-fidelity origin log cannot even be located, and if the attacker ran their own node it does not exist off their machine.
2. **Any recovered IP will likely be a VPN/proxy/Tor exit**, given the operational care shown (fresh account, WebAuth eth-key with `user_presence:0`, scripted drain, laundering hop, exchange cash-out). An IP would need correlation across the four independent log holders (onboarding, webauth push, RPC, exchange) to have real weight.
3. **Funder ≠ operator.** Even a fully-KYC'd funding-exchange record identifies whoever sent 12,300 XPR of gas; that person may be the attacker, a mule, or an unrelated purchased-account seller.
4. **No public post-mortem or researcher network-indicator** exists yet; if Metallicus later publishes one, re-check for disclosed indicators.
5. **Cross-provider person-level correlation** (device ID → identity) is out of scope here and requires consent or lawful process.

---

*End of Addendum A. Conclusion: **NO SOURCE IP RECOVERABLE FROM PUBLIC EVIDENCE.** Not published; no third party contacted. All supporting artifacts in the `raw/` evidence directory referenced by the parent report.*
