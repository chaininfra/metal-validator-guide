# Forensic Investigation — XPR Network / Metal X `proton.swaps` Drain

**Incident date:** 2026-09-12 (UTC)
**Report generated:** 2026-09-12 ~23:50 UTC (investigation snapshot)
**Chain:** XPR Network mainnet (`chain_id 384da888112027f0321850a169f737c33e53b388aad48b5adace4bab97f437e0`)
**Primary account under investigation:** `nobreed`
**Classification of `nobreed`:** **Exploit execution account** (single-key EOA controlled by the attacker; not a contract, not an exchange, not a recovery account). See §10.
**Status:** Active incident; contract paused and attacker accounts seized by block-producer supermajority at time of writing.

> Scope note: This is an internal evidence report. No transactions were sent, no wallet connected, no third party contacted, and no weaponized reproduction steps are included. All findings are reproducible from the preserved raw JSON (Appendix, §16).

---

## 1. Executive summary

Between **17:19 and 17:37 UTC on 2026-09-12**, an attacker using the freshly-created account `nobreed` drained the `proton.swaps` (Metal X Swap) automated-market-maker contract of **14 different assets**, worth roughly **$9.4M** marked to on-chain oracle/pool prices at incident time. 

The mechanism was an **input-validation flaw in `proton.swaps::withdraw`**: the action accepts a caller-supplied `extended_asset[]` and **failed to reject negative asset amounts**. The attacker paired a **negative** withdraw (which credited/created an internal deposit balance without any real token movement) with an **equal positive** withdraw (which paid out real tokens via an inline `eosio.token::transfer`). `nobreed` **never deposited a single token** into `proton.swaps` (0 inbound transfers) yet received **29 outbound withdrawals** — the balance was conjured from the sign bug.

The attacker then ran a **second, independent** play on `lending.loan`: it supplied the *stolen* XUSDC/XMD as collateral and borrowed **563,570,000 XPR**. This lending leg was **not a second vulnerability** — the lending market behaved correctly and the loan is over-collateralized (~92% of limit). It is simply **legitimate protocol use of stolen collateral**.

Funds were partially routed toward exchange-style deposit accounts (`kcdeposit4in`→KuCoin, `mexcloanloan`→MEXC, `unionchainpi`→an OTC/aggregator) via a laundering hop through `sal2i4qb5byz`, but the **majority never left the network**: **~84.9% of the moved XPR (≈$4.75M) plus ~100% of every non-XPR asset was frozen** when block producers blocklisted the accounts and then seized their keys.

The incident is **distinct from** the September 2024 Metal X lending re-entrancy exploit (`letsgop`/`letsgopuppy`), though it reuses the same operational-response playbook and the same BP-controlled recovery key.

| Question | Answer | Confidence |
|---|---|---|
| **What happened** | Drain of `proton.swaps` AMM via negative-quantity `withdraw`, followed by a borrow against stolen collateral on `lending.loan` | **High** — on-chain |
| **How** | `withdraw` accepted negative `extended_asset`; negative leg credited internal balance, positive leg paid out | **High** — on-chain trace + WASM diff |
| **Why the contract permitted it** | Missing `amount > 0` / sign check in the deployed `withdraw` code path | **Medium-High** — inferred from traces + patch behavior; deployed WASM not decompiled to source line |
| **How much** | ≈ **$9.4M** gross drained from swaps; +563.57M XPR (~$1.49M) borrowed | **High** — on-chain, oracle-priced |
| **Where it went** | ~85% frozen on-chain (seized); ~15% XPR + 310k METAL pushed toward CEX/OTC deposits | **High** for balances; **Medium** for exchange attribution |
| **What's unproven** | Exact source line (no public/decompiled source); definitive KYC ownership of exchange deposit accounts | — |

---

## 2. Confirmed incident status

**CONFIRMED — active, contained-in-progress.** Evidence type: on-chain, cross-validated on 3 independent Hyperion indexers (protonuk, eosamsterdam, eosiomadrid) and 2 independent nodeos v1 endpoints (protonuk, greymass); all agree on the 142-action history and current balances.

Containment observed on-chain (all 2026-09-12 UTC):
- **19:04:01** `nobreed` added to `blocklist` contract
- **19:07:14** `sal2i4qb5byz` blocklisted; **19:54:56** `unionchainpi`; **22:09:48** `crymaverick`; **22:51:19** `winterbloom`
- **21:32:13** `proton.swaps` recompiled (first code change since 2022-03-15) — pause circuit-breaker added
- **21:34:49** `proton.swaps::setpaused{paused:true}` executed; `globall.paused = 1` (verified live)
- **23:25:01** `eosio.wrap` recompiled (`send_deferred` → `send_inline`) to make BP recovery actually execute
- **23:26:07** Owner+active keys of `nobreed`, `sal2i4qb5byz`, `unionchainpi` seized to BP-controlled key `PUB_K1_6cRXtaxdXDZn6AvSYL1GeX4Z8XKJBtvTDDkShB9ABv9vAyFX1B`

---

## 3. Most likely root cause

**Negative-quantity / missing input validation in `proton.swaps::withdraw`. Confidence: High (behavioral) / Medium-High (code).** Evidence type: on-chain action traces + WASM string diff.

The `withdraw` action signature (from the live ABI) is:
```
withdraw { name owner, extended_asset[] tokens }
```
`extended_asset.quantity` is a standard Antelope signed `asset` (int64 amount). The deployed contract did **not** enforce `quantity.amount > 0` on the withdraw path. Every drain transaction is the identical primitive:

1. `depositprep` — create/prepare a `deposits` table row for the symbol (required scaffolding).
2. `withdraw [ -X TOKEN ]` — **negative** amount. Executes successfully, **emits no inline transfer**, and mutates internal deposit accounting such that the caller is now "owed" +X (a negative subtraction, or a create-from-zero credit).
3. `withdraw [ +X TOKEN ]` — **positive** amount for the same X. The contract believes the caller has the balance (from step 2) and emits the real `eosio.token::transfer proton.swaps → nobreed` of X.

Net: contract ships X real tokens to an account that deposited nothing.

---

## 4. Exact vulnerable state transition

Reconstructed from transaction `1fee7e10eb0e7dbab289259d5005ab8eb3543c45c3a6e35472246ccd1ecf14c5` (block 403087440, 17:24:03.000 UTC), the canonical XPR drain. Hyperion returns three action objects:

| action_ordinal | creator (parent) | action | authorization | data | inline transfer? |
|---|---|---|---|---|---|
| 1 | 0 | `proton.swaps::withdraw` | `nobreed@active` | `-1526084924.3129 XPR` | **none** |
| 2 | 0 | `proton.swaps::withdraw` | `nobreed@active` | `+1526084924.3129 XPR` | **yes → ordinal 3** |
| 3 | 2 | `eosio.token::transfer` | `proton.swaps@active` | `proton.swaps → nobreed 1526084924.3129 XPR` "withdraw tokens" | (this is the payout) |

The negative-amount action (ordinal 1) produced **no child action** — no token left the contract — but it was `executed:true` and mutated state. The positive action (ordinal 2) produced the payout (ordinal 3). This is the fingerprint of the bug: a negative withdraw that should have aborted instead silently adjusted the internal ledger in the attacker's favor.

**Pseudocode of the flawed transition (non-weaponized, illustrative):**
```
action withdraw(owner, tokens[]):
    require_auth(owner)
    row = deposits.get(owner)                 // prepared by depositprep
    for t in tokens:
        // MISSING: check(t.quantity.amount > 0, "must withdraw positive quantity")
        // MISSING: check(t.quantity.is_valid())
        row.balance[t.sym] -= t.quantity       // subtracting a NEGATIVE increases balance
        if t.quantity.amount > 0:
            inline_transfer(self, owner, t.quantity, "withdraw tokens")
        // when amount < 0: no transfer emitted, but balance already increased
    deposits.set(row)
```
The precise faulty line cannot be quoted from verified source (see §4 caveat and §13). The reconstruction is fully consistent with every observed trace and with the exact accounting identity in §6 (Σ|negative requests| == Σ positive requests, per asset, to 8 decimals).

**Caveat (stated prominently, per instructions):** No public GitHub source for `proton.swaps` was located, and no WASM decompiler was available in this environment to lift the deployed bytecode to source. **The deployed WASM was NOT matched to source line-by-line.** The root cause is therefore established from (a) the on-chain state transition, (b) the exact accounting identity, and (c) the nature of the emergency patch — not from a verified source diff. Confidence is High on *what the code did* and Medium-High on *the specific missing guard*.

---

## 5. Minute-by-minute UTC timeline

All times UTC, 2026-09-12. Actor = authorizing account. Confidence High (on-chain) unless noted.

| UTC time | Block | Tx (prefix) | Actor | Contract::action | Inputs | Asset movement | Interpretation |
|---|---|---|---|---|---|---|---|
| 11:41:41 | 403046356 | fe5cfcdaa1b6 | wlcm.proton | eosio::newaccount → `nobreed` | key `PUB_K1_7KPb3J…CEhmbb` | — | Account created (onboarding contract funded it: 4.88 SYS RAM + 20 SYS stake) |
| 11:41:45 | 403046364 | c3dfc3e3b05e | nobreed@owner | webauthn::createcred + updateauth | eth_pubkey `03A18839…3BE`, rpid `webauth.com` | — | WebAuth credential + `webauth` permission linked to `webauthn::exec` |
| 17:13:11 | 403086136 | 85614099f03f | kucoinrise15 | eosio.token::transfer | — | **+12,300.4995 XPR** to nobreed | **Initial funding** (gas). Source is a KuCoin-hotwallet-style account |
| 17:19:32 | 403086898 | bcc2dfbcf79d | nobreed | swaps::depositprep + withdraw(−1)+withdraw(+1) | −1 / +1 XPR | +1 XPR out | **First probe / PoC** — confirms the negative-withdraw pays out |
| 17:24:01 | 403087437 | d7812de427e3 | nobreed | swaps::depositprep (9 symbols) | — | — | Stage main drain |
| **17:24:03** | **403087440** | **1fee7e10eb0e** | **nobreed** | **swaps::withdraw −/+** | **1,526,084,924.3129 XPR** | **+1.526B XPR** | **MAIN DRAIN begins (XPR)** |
| 17:24:05–17:24:16 | 403087445–465 | (6 tx) | nobreed | swaps::withdraw −/+ | XUSDC, XMD, XBTC, XETH, XLTC, XDOGE, XADA | large inbound | Round-1 stablecoin/wrapped drain |
| 17:28:03 | 403087921 | 0110c79ad121 | nobreed@webauth | eosio.token::transfer | memo `2097523422` | **−70,000,000 XPR → kcdeposit4in** | First exfil (KuCoin deposit pattern) |
| 17:30:42–17:30:50 | 403088239–254 | (6 tx) | nobreed | swaps::withdraw −/+ | XEOS, METAL, LOAN, SNIPS, MINT, STRX | large inbound | Round-1 continues (governance/eco tokens + METAL) |
| 17:35:06–17:35:29 | 403088767–812 | (13 tx) | nobreed | swaps::withdraw −/+ | second, smaller pass of all assets | inbound | **Second drain round** (mops up residual pool balances) |
| 17:35:33 | 403088820 | 97c941372dad | nobreed | lending.loan::entermarkets | LUSDC, LXMD, LXPR | — | Enter lending markets |
| 17:35:36 | 403088826 | 0012cce4554d | nobreed | xtokens/xmd transfer → lending.loan | memo `mint` | −1,374,114.63 XUSDC, −571,767.82 XMD | **Supply stolen collateral** |
| 17:35:37 | 403088829 | 1a2b0223a912 | nobreed | lending.loan::borrow | 570,000 XPR | +570,000 XPR | First borrow |
| 17:37:18 | 403089031 | 29ae9dcb2200 | nobreed | lending.loan::borrow | **563,000,000 XPR** | +563M XPR | **Main borrow against collateral** |
| 17:41:37 | 403089549 | c7cecd9b2a8a | nobreed | eosio::newaccount `sal2i4qb5byz` | key `PUB_K1_7F1kCQzq…` | — | Create laundering account |
| 17:46:23–18:46:24 | — | (multi) | nobreed | eosio.token::transfer | — | **+708M XPR → sal2i4qb5byz** (36M/56M/56M/560M) | Hop funds to intermediary |
| 17:46:26–18:02:00 | — | (multi) | sal2i4qb5byz | eosio.token::transfer | memo `2097523472` | **92M XPR → kcdeposit4in** | Intermediary → KuCoin deposit |
| 17:58:38–18:53:43 | — | (multi) | nobreed@webauth | xtokens/eosio.token transfer | memo `114421` | **310,000 METAL + 7.5M XPR → mexcloanloan** (+150k METAL via sal2i) | Push to MEXC deposit pattern |
| 18:19:05–19:09:48 | — | (multi) | nobreed@webauth | eosio.token::transfer | memos 16-digit | **44,000,000 XPR → unionchainpi** | Push to OTC/aggregator |
| 18:50:52 | 403097858 | af80f7c1b89c | nobreed | xtokens::transfer | — | 150,000 METAL → sal2i4qb5byz | (sal2i then forwards to MEXC) |
| **19:04:01** | — | (msig) | blocklist@security | blocklist::adduser | `nobreed` | — | **`nobreed` BLOCKLISTED** (advisory; transfers continued) |
| 19:19:03 | 403101241 | fcc34f7edded | nobreed@webauth | eosio.token::transfer | memo `3453…` | 33 XPR → gatedeposit | Small test/exfil to another CEX-style deposit |
| 19:25:38 | 403102030 | f0853c8efde6 | nobreed@webauth | eosio.token::transfer → simpledex | memo `swap:1606…` | 1,000 XPR → 4,745,966 XDD | Last attacker action; small swap |
| 21:32:13 | 403117209 | 3480c047fd15 | proton.swaps@owner | eosio::setcode | new WASM | — | **`proton.swaps` PATCHED** (pause breaker added) |
| 21:34:49 | 403117521 | f6b187d0d858 | proton.swaps@owner | proton.swaps::setpaused | `true` | — | **Contract PAUSED** |
| 21:59:49–23:13:04 | — | (5×) | alvosec (BP) | eosio.wrap::exec | key-rotation trx | **no-op** | Recovery attempts that **silently failed** (old wrap used disabled `send_deferred`) |
| 23:25:01 | 403130724 | 4f3f5d3371d0 | eosio.wrap@… | eosio::setcode | new WASM (`send_inline`) | — | **`eosio.wrap` fixed** so recovery executes |
| **23:26:07** | **403130856** | **141b1aeda4b9** | alvosec (BP msig `recovall`) | eosio.wrap::exec → eosio::updateauth ×6 | new owner+active key | — | **Keys of `nobreed`, `sal2i4qb5byz`, `unionchainpi` SEIZED** |

Notable: **`nobreed` kept transacting for ~21 minutes after being blocklisted** (19:04 → 19:25), because `eosio.token` does not consult the `blocklist` contract (it hasn't been recompiled since 2020). The blocklist is advisory metadata, not an enforced freeze.

---

## 6. Asset-loss reconciliation

Prices are incident-day marks: XPR/USD and other feeds from the on-chain `oracles` contract (XPR/USD = $0.00263606, 10-min mean-median, read live); illiquid tokens (LOAN, SNIPS, MINT, STRX, METAL) marked from `proton.swaps` pool ratios. USD figures are approximate.

### 6a. Accounting identity (proves the mechanism)
For **every one of the 14 assets**, the sum of the attacker's **negative** withdraw requests exactly equals the sum of the **positive** ones, to 8 decimals:

| Asset | Σ negative requests | Σ positive requests | Match |
|---|---|---|---|
| XPR | 1,556,473,390.84150004 | 1,556,473,390.84150004 | ✅ |
| XUSDC | 1,374,114.63008300 | 1,374,114.63008300 | ✅ |
| XMD | 571,767.81795000 | 571,767.81795000 | ✅ |
| METAL | 13,181,556.49820203 | 13,181,556.49820203 | ✅ |
| LOAN | 4,170,509,987.08559990 | 4,170,509,987.08559990 | ✅ |
| SNIPS | 5,611,308,212.48799992 | 5,611,308,212.48799992 | ✅ |
| MINT | 16,185,101.27790000 | 16,185,101.27790000 | ✅ |
| STRX | 11,350,645.54190000 | 11,350,645.54190000 | ✅ |
| XBTC / XETH / XLTC / XDOGE / XADA / XEOS | (all) | (all) | ✅ |

`nobreed` performed **exactly 6 `depositprep` + 58 `withdraw`** actions on `proton.swaps` and **zero deposits/swaps/liquidity**. It received **0 inbound transfers into `proton.swaps`**.

### 6b. Gross drained from `proton.swaps` (incident-day USD)

| Asset | Amount | ~USD |
|---|---|---|
| XPR | 1,556,473,390.8415 | $4,102,963 |
| METAL | 13,181,556.498 | $1,713,602 |
| LOAN | 4,170,509,987.086 | $1,455,049 |
| XUSDC | 1,374,114.630 | $1,374,115 |
| XMD | 571,767.818 | $571,768 |
| SNIPS | 5,611,308,212.488 | $171,544 |
| XBTC | 0.28988738 | $22,391 |
| XDOGE | 173,709.270 | $14,718 |
| STRX | 11,350,645.542 | $10,889 |
| XETH | 3.31397054 | $8,365 |
| XADA | 4,932.308 | $1,022 |
| MINT | 16,185,101.278 | $421 |
| XLTC | 3.55746009 | $191 |
| XEOS | 964.517 | $99 |
| **TOTAL** | | **≈ $9,447,137** |

### 6c. Summary metrics

1. **Gross assets removed from swaps:** ≈ $9.45M (14 assets above).
2. **Net protocol loss (swaps):** = gross drained; `proton.swaps` reserves are correspondingly short (see §8 solvency table). The AMM is **insolvent by the full drained amount** until reimbursed.
3. **Amount used as lending collateral:** 1,374,114.63 XUSDC + 571,767.82 XMD ≈ **$1.946M** (stolen from swaps, redeposited into `lending.loan`).
4. **Amount borrowed:** **563,570,000.0199 XPR** (≈ $1.49M) — live `borrows` row confirms `variable_principal 5,635,700,000,199` (6-dp scaled) for XPR.
5. **Transferred out per destination (XPR):** kcdeposit4in 268M, unionchainpi 44M, mexcloanloan 7.5M, simpledex 1k, gatedeposit 33. (+ METAL: 310,000 to mexcloanloan.)
6. **Still on XPR Network:** ≈ **$4.75M** in seized accounts (1.185B XPR in nobreed + 616M in sal2i4qb5byz) plus **~100% of every non-XPR asset** (LOAN, SNIPS, MINT, STRX, XBTC, XETH, XLTC, XDOGE, XADA, XEOS, and 12.87M METAL) sitting in `nobreed`, now under BP key control.
7. **Potentially sent to CEX:** ≤ 319.5M XPR (~$842k) + 310k METAL — the portion that reached exchange/OTC deposit accounts before seizure. Whether it was internally credited/withdrawn at the exchanges is off-chain and unproven.
8. **Recoverable / frozen / stranded:** ~84.9% of moved XPR + essentially all non-XPR is **frozen (seized keys)**. The $1.946M collateral in `lending.loan` is **recoverable by the protocol** (it can `delborrow`/seize the position, or simply keep the collateral which exceeds the borrow). XPR still under seizure can be swept by the new key holder.

**XPR flow reconciles to 0.0000** (total in 2,120,055,691.3410 = total out).

---

## 7. Complete fund-flow map

```
                          ┌─────────────────────────────────────────────┐
 kucoinrise15 ──12,300 XPR │  gas funding                                 │
 (KuCoin hot) ────────────▶│                nobreed                       │
                           │  (attacker EOA, WebAuth+K1 key)              │
 proton.swaps ═════════════▶│  14 assets via negative-withdraw bug        │
   (AMM, drained)   ~$9.45M │  ~1.556B XPR + METAL/LOAN/SNIPS/BTC/ETH/...  │
                           └───────┬───────────────────┬─────────┬────────┘
   stolen XUSDC+XMD ($1.95M)        │                   │         │
        ▼                           │ 708M XPR          │ 51.5M   │ 44M XPR
   lending.loan ──563.57M XPR──────▶│(hop)              │ XPR     ▼
   (borrow vs collateral)           ▼                   │      unionchainpi (OTC/agg)
                              sal2i4qb5byz               │      └─▶ unionchainpo ─▶ many users
                              (launder hop)              │         └─▶ crymaverick ─▶ hitbtcxprout
                                │  92M XPR               │
                                ├────────────────────────┼─▶ kcdeposit4in ─▶ kucoinrise15 (KuCoin)
                                │  310k METAL (+7.5M XPR direct)
                                └────────────────────────┴─▶ mexcloanloan ─▶ bitgethive/… (MEXC-style)

 [23:26:07] BP msig "recovall" via eosio.wrap → keys of nobreed, sal2i4qb5byz, unionchainpi SEIZED
 Result: 1.185B XPR (nobreed) + 616M XPR (sal2i) + all non-XPR = FROZEN under BP key
```

---

## 8. Contract / code analysis

### 8a. `proton.swaps`
- **Current code hash (post-patch):** `87971923f18f1008e4ae7fe99f7406d67456b351f3b5a7352aa39a1d7d73c891` (verified identical on protonuk + greymass).
- **Pre-incident (vulnerable) code hash:** `d70aad4876834970cffdbb4479bd769d0ce9088abf61e3a5daa0560316be83a9` (deployed 2022-03-15, block 119513048; was the live code for the entire drain).
- **Patch deployment:** tx `3480c047fd15b8925d9800bc1f69aec862bc1cb9d8f24d9b1a988908a0321923`, block 403117209, 21:32:13 UTC (authorized `proton.swaps@owner`).
- **WASM string diff (vuln → patched):** the patch **adds** the strings `"Contract is paused"` and `"singleton does not exist"` and a new `setpaused(bool)` ABI action. It is an **emergency circuit-breaker, not a fix of the validation bug.** The vulnerable path's guards (e.g. the pre-existing `"must transfer positive quantity"` / `"has 0 quantity to withdraw"` / `"Balance overdrawn"` strings present in *both* binaries) evidently did not cover the negative-amount withdraw entry.
- **Required auth for withdraw:** `owner@active` (self) — no privilege needed; anyone could call it.
- **Atomicity:** the negative and positive withdraws were separate top-level actions in one transaction; both committed.
- **Emergency controls before incident:** none (no pause existed until 21:32 patch).

**Source-to-WASM match: NOT PERFORMED.** No public repo located for `proton.swaps`; no decompiler available. Flagged per instructions.

### 8b. `lending.loan`
- **Current code hash:** `fcd04d05be5906917e4f57d3f9d9acbf5827ab96659499309bf92e2f2127e52a`.
- **Last setcode:** 2026-07-14 (block 392737260) — **not** modified during this incident.
- **Behavior during incident: correct.** `entermarkets` → supply → `borrow` executed normally. The live `markets` table shows sane collateral factors (XUSDC 0.80, XMD 0.90, XPR 0.40) and the position is over-collateralized. No admin/oracle/collateral-factor actions were fired on `lending.loan` during the incident (`delborrow/set.oracle/setglobalcf/…` count = 0 in the window). **No second vulnerability.**

### 8c. `eosio.wrap` (recovery infrastructure — notable finding)
- **Old hash:** `d9c8f99e57f0b73ba2f64710374e2606c62cbf10e4df226fe44c1954ab8de391` (from 2020-04-22 genesis-era). Used **`send_deferred`**.
- **New hash:** `ecb8e3a5e1841acb71067e886b1c50d647d54906b232beb725bd8ac331ad78bb` (deployed 23:25:01). Uses **`send_inline`** and adds `"not allowed to exec a transaction with context-free actions"`.
- **Why it matters:** the BP recovery msig tried to rotate the attacker's keys at 21:59, 22:00, 22:01, 22:19, and 23:13 UTC — **all no-ops** (0 inline children) because `eosio.wrap`'s `send_deferred` is disabled on modern Antelope. Only after recompiling `eosio.wrap` to inline dispatch (23:25) did the 23:26 seizure actually take effect. This is an important containment-latency lesson (§12/§14).

### 8d. Token contracts / oracle
- `eosio.token` (XPR) code hash `73bccbacfdd04d1a514cc5f5c70affc51b6963b313aed78735e74e123a373878`, unchanged since 2020 — **does not enforce the blocklist**, which is why blocklisting didn't stop transfers.
- `oracles` contract feeds read live: XPR/USD 10-min mean-median, providers `bot1..bot4`, `g.oracles`. **XPR/USD feed was NOT manipulated** (steady ~$0.00259–0.00264 across the day; last point 23:43 by `g.oracles`). Rules out oracle manipulation on the lending leg.

---

## 9. `proton.swaps` vs `lending.loan` relationship

**They are two separate legs of one operation; only the swaps leg is a vulnerability.**

- **`proton.swaps`** = the exploited contract. Root cause. Source of 100% of the stolen principal.
- **`lending.loan`** = a downstream *use* of the proceeds. The attacker took stolen XUSDC+XMD (which are real, liquid stable assets) and used them as legitimate collateral to borrow 563.57M XPR — effectively converting less-liquid stolen stables into a large XPR position while keeping the stables locked as collateral. The lending contract did exactly what it should: it required collateral, applied real collateral factors, and priced via an un-manipulated oracle.

So the lending activity is best classified as **"legitimate protocol use of stolen collateral"** (one of the enumerated options), **not** a second exploit, **not** oracle manipulation, **not** a collateral-factor failure.

### AMM solvency shortfall (pools-table claim vs. actual contract balance), verified live:

| Asset | Pool table claims | Actual `proton.swaps` balance | Shortfall |
|---|---|---|---|
| XPR | 1,559,841,710.38 | 3,369,782.33 | **1,556,471,928.05** |
| XUSDC | 1,374,109.08 | 0.00 | **1,374,109.08** |
| XMD | 571,767.32 | 0.00 | **571,767.32** |
| METAL | 13,181,555.73 | ~0.00 | **13,181,555.73** |
| LOAN | 4,170,510,215.52 | 228.43 | **4,170,509,987.09** |
| SNIPS | 5,643,857,699.79 | 32,549,487.30 | **5,611,308,212.49** |
| STRX | 11,355,187.62 | 4,542.08 | **11,350,645.54** |
| XBTC/XETH/XLTC/XDOGE/XADA/XEOS/MINT | (see raw) | ~dust | ≈ full drained amount |

The `pools` singleton still reports pre-drain reserves (internal accounting was corrupted by the bug), while the contract's *real* token balances are near-zero — a textbook mismatch between deposit-table accounting and actual token holdings.

---

## 10. Destination-account attribution

Attribution is by **on-chain behavioral pattern**, not by name. Names alone prove nothing (explicitly per instructions). Confidence noted per account.

| Account | Role | Evidence | Attribution | Confidence |
|---|---|---|---|---|
| `nobreed` | **Exploit execution account** | Single K1 key + WebAuth; 0 deposits, 58 withdraws; created 11:41, exploited 17:19+ | Attacker EOA | **High** |
| `sal2i4qb5byz` | **Laundering hop** | Created *by* nobreed at 17:41; only ever receives from nobreed and forwards to kcdeposit4in/mexcloanloan | Attacker-controlled intermediary | **High** |
| `kcdeposit4in` | **KuCoin deposit gateway** | 213 inbound from 81 users w/ numeric memos; 187 outbound, **all to `kucoinrise15`** (single sweep target); classic exchange deposit→hot-wallet topology | KuCoin (deposit acct) | **Medium-High** |
| `kucoinrise15` | KuCoin hot wallet | Sweep target of kcdeposit4in; also *funded* nobreed's gas at 17:13 | KuCoin | **Medium** |
| `mexcloanloan` | **MEXC-style deposit** | 243 inbound from 54 users w/ numeric memos; forwards to bitgethive/budirrahman/etc. | MEXC (deposit acct) | **Medium** |
| `unionchainpi` | **OTC / aggregator deposit** | 122 actions, ~25 unrelated depositors w/ 16-digit memos, immediate sweep to `unionchainpo`; behaves like an aggregator/OTC desk, not clearly a named CEX | OTC/aggregator | **Medium** |
| `gatedeposit` | CEX-style deposit (Gate?) | Receives from many, forwards to bithumbxprr1/bitgethive; nobreed sent only 33 XPR (a test) | Exchange deposit; specific brand unproven | **Low-Medium** |
| `crymaverick` | Onward hop from unionchainpi | Received 44.09M XPR from unionchainpi at 21:49, forwards to `hitbtcxprout` | Downstream (HitBTC-ward) | **Low-Medium** |

**Memos:** the numeric memos on kcdeposit4in (`2097523422`, `2097523472`) and mexcloanloan (`114421`) are consistent with **exchange deposit-tag IDs**, supporting (but not proving) exchange attribution. No memo cryptographically proves ownership.

---

## 11. Historical comparison — 2024 vs 2026 (kept strictly separate)

| Dimension | **Sep 2024 incident** | **Sep 12 2026 incident (this report)** |
|---|---|---|
| Affected contract | `lending.loan` (Metal X lending) | **`proton.swaps` (Metal X Swap AMM)** |
| Attack primitive | **Re-entrancy** — mint/redeem loop | **Negative-quantity input-validation bug** in `withdraw` |
| Attacker accounts | `letsgop`, `letsgopuppy` | `nobreed` (+ `sal2i4qb5byz` hop) |
| Assets | DOGE, LTC, XRP, BTC, ETH (unwrapped) — small | 14 assets incl. 1.55B XPR — ~$9.4M |
| Code version | pre-patch `lending.loan` (setcode 2024-09-16/09-18 followed) | pre-2022 `proton.swaps` WASM `d70aad48…` |
| Mitigation | halt lending fns; freeze ~35 min; Metallicus reimbursed | pause swaps (21:34); blocklist; **BP key seizure** (23:26) |
| Vulnerable logic reused? | **No** — different contract, different bug class | — |
| Are today's reports recycling 2024? | The public metalx.com "Loan Protocol Update" page (dated Sep 8, 2024 in body) is the **2024** re-entrancy story. **It does NOT describe today's swaps drain.** Any report conflating them is wrong. | — |

**Cross-link found:** `letsgop`/`letsgopuppy` currently carry key `EOS6cRXtaxdXDZn6AvSYL1GeX4Z8XKJBtvTDDkShB9ABv9v8iHzBb` — the **same BP-controlled seizure key** now installed on `nobreed`/`sal2i4qb5byz` (`PUB_K1_6cRXtaxd…` is the K1 encoding of that same key). This means the 2024 attacker accounts and the 2026 attacker accounts share **not an attacker key, but the common post-seizure recovery key** — evidence the same BP recovery process was applied to both incidents. It does **not** imply the same human attacker.

**Also found — a June 2026 precursor probe:** account `gatedepostf` (created 2026-06-18, key-clustered with `bitgetcxpr`) deployed its **own counterfeit token contract** (self-issued fake `XPR`, `XSOL`, `LOAN`) and called `proton.swaps::depositprep{8,XPR}` then `withdraw{-10000 XPR}` **twice** on 2026-06-18 (tx `245be9b2…`, `59ea1bc5…`). This is an earlier probe of the negative-quantity / precision-mismatch surface, ~3 months before the `nobreed` drain. `gatedepostf` is **not key-linked to `nobreed`** (different keys), so common authorship is **unproven** — but the identical primitive is a strong signal the weakness was known/tested in advance. Confidence: probe existence **High**; same-actor link **Low**.

---

## 12. Protocol response & containment actions (observed on-chain)

Responders identified: `metaldev1`, `paul123`, `alvosec`, `metalcfo`, `protonnz`, and BP msig signers (`alohaeos`, `eosamsterdam`, `cryptolions`, `genereos`, etc.) — a Metallicus + block-producer coordinated response.

1. **Blocklisting** (advisory): nobreed 19:04, sal2i 19:07, unionchainpi 19:54, crymaverick 22:09, winterbloom 22:51. *Not enforced by token contracts → did not stop transfers.*
2. **Swaps patch + pause:** 21:32 setcode, 21:34 `setpaused(true)`. `globall.paused=1` verified live. **This is the hard stop that ended the bleed.**
3. **`freezeatk` msig** (proposed 22:43 by metaldev1) and multiple `recov*` msig proposals (recnobreed, recsal, recunioni, recnobown, recuniono, recwinter, reccry) by paul123 21:51–23:32.
4. **`eosio.wrap` fix (23:25):** required because earlier seizure attempts (21:59–23:13) were silent no-ops under the old `send_deferred` wrap.
5. **Key seizure (23:26:07):** msig `recovall` executed by protonnz, rotating owner+active of nobreed/sal2i4qb5byz/unionchainpi to the BP key. Verified: `nobreed` now holds key `EOS6cRXtaxdXDZn6AvSYL1GeX4Z8XKJBtvTDDkShB9ABv9v8iHzBb`.
6. **`recovall2`** proposed 23:32 (paul123) — a follow-up seizure batch, in progress at snapshot.

**Containment latency:** first blocklist to hard pause ≈ **2h30m**; drain itself lasted ≈ **18 min** (17:19–17:37). Most exfil to exchanges happened **before** the pause; most *value* was retained because the attacker left the bulk in nobreed/sal2i (later seized).

---

## 13. Remaining unknowns

1. **Exact vulnerable source line** — no verified source/decompile; root cause is behaviorally proven but not line-attributed. **(Prominently flagged.)**
2. **Deployed-WASM ↔ source match** — not performed for `proton.swaps` (no repo, no tooling).
3. **Exchange KYC ownership** — kcdeposit4in/mexcloanloan/unionchainpi are attributed by *pattern*, not by exchange confirmation. Whether funds were internally credited/withdrawn at the CEXs is off-chain.
4. **Same-actor link to `gatedepostf` (June probe)** — unproven (different keys).
5. **Human identity / IP / off-chain trail** — out of scope for on-chain forensics.
6. **Whether the 570k + 563M XPR borrow will be liquidated or written off** — a protocol governance decision, not yet on-chain.
7. **Prices for illiquid tokens (LOAN, SNIPS, MINT, STRX)** — marked from thin pools; USD figures are order-of-magnitude.

---

## 14. Recommended immediate containment

1. **Keep `proton.swaps` paused** until the `withdraw` path is fixed and audited. (Done: `paused=1`.)
2. **Sweep seized balances**: with nobreed/sal2i4qb5byz keys under BP control, move the ~1.8B XPR + all non-XPR (LOAN/SNIPS/METAL/BTC/ETH/…) to a secure recovery multisig immediately, before any dispute over key custody.
3. **Freeze/seize `unionchainpi` onward hops** (`unionchainpo`, `crymaverick`) and evaluate `gatedeposit` — funds may still be swept-able.
4. **Contact KuCoin, MEXC, and the HitBTC/OTC operators** (via official channels, by the protocol team — *not* part of this report's actions) with the deposit-account IDs and memos in §10 to attempt holds on the ≤319.5M XPR + 310k METAL that reached them.
5. **Resolve the `lending.loan` position**: the collateral ($1.946M XUSDC+XMD) exceeds the borrowed value; the protocol can seize the collateral to offset the 563.57M XPR borrow, netting the lending leg roughly whole.
6. **Enforce the blocklist at the token layer** or via account permission seizure — the current blocklist contract is advisory and was bypassed for 21 minutes.

---

## 15. Recommended permanent fixes

**`proton.swaps::withdraw` and all asset-input actions:**
1. `check(quantity.amount > 0, "must withdraw positive quantity")` on **every** element of `tokens[]` before any state mutation.
2. `check(quantity.is_valid(), "invalid quantity")` and `check(quantity.symbol == stored.symbol)` (symbol + precision match — the June `gatedepostf` probe used an `8,XPR` precision mismatch).
3. Verify the withdraw amount is `<=` the caller's *actually-deposited* balance (an invariant that a negative subtraction silently violated).
4. Reconcile deposit-table accounting against real token balances (invariant: Σ deposits ≤ contract token balance) — add an assertion or periodic checker.
5. Keep the new `setpaused` circuit-breaker; add per-action and per-amount rate limits.

**Ecosystem-level:**
6. **Fix `eosio.wrap` permanently** (done: now `send_inline`) — the deferred-transaction dependency made emergency recovery fail for 90 minutes. Pre-stage and periodically test the recovery path.
7. **Token-layer blocklist enforcement** or a standardized freeze primitive so blocklisting is effective without a full key seizure.
8. **Audit all contracts that accept caller-supplied `asset`/`extended_asset`** for the same missing `amount > 0` guard (systemic Antelope footgun).
9. **Oracle-independent sanity caps** on lending borrows relative to pool depth (defense-in-depth even though the oracle held this time).
10. **Monitor for the negative-quantity signature** in real time (a single negative `withdraw` should page on-call).

---

## 16. Evidence appendix

### 16a. Endpoints used (retrieval ~23:31–23:50 UTC 2026-09-12; head ≈ block 403,131,500; LIB ≈ 403,131,201)
- Hyperion v2 (history): `https://proton.protonuk.io`, `https://proton.eu.eosamsterdam.net`, `https://proton-api.eosiomadrid.io`
- nodeos v1 (chain/state): `https://proton.protonuk.io`, `https://proton.greymass.com` (cross-check), `https://proton.eosusa.io`, `https://api.protonnz.com`, `https://proton.eoscafeblock.com`, `https://proton.cryptolions.io`
- All returned `chain_id 384da888…f437e0`. 3 indexers independently returned the identical 142-action `nobreed` history.

### 16b. Raw response hashes (SHA-256)
- `nobreed` actions (protonuk): `256e1455cd0b2f9f4c41803625b20a242d09626f928b2c7a6136655d49acd8ec`
- `nobreed` actions (eosamsterdam): `8a7dfacaf97554e960dac41b5a55f5b5bff2d7522fcdb6bc14b414d7b553c543`
- `nobreed` actions (eosiomadrid): `18e84bc69ba355927455dac4943e42ccc2c6d1ee640adab0123d9dc5d32dd8ba`
- (Indexers differ only in field ordering/whitespace; action set is identical.)

### 16c. Contract code hashes
| Contract | Hash | Note |
|---|---|---|
| `proton.swaps` (patched, current) | `87971923f18f1008e4ae7fe99f7406d67456b351f3b5a7352aa39a1d7d73c891` | deployed 21:32:13, block 403117209 |
| `proton.swaps` (vulnerable) | `d70aad4876834970cffdbb4479bd769d0ce9088abf61e3a5daa0560316be83a9` | live during drain (from 2022-03-15) |
| `lending.loan` | `fcd04d05be5906917e4f57d3f9d9acbf5827ab96659499309bf92e2f2127e52a` | unchanged (setcode 2026-07-14) |
| `eosio.wrap` (new) | `ecb8e3a5e1841acb71067e886b1c50d647d54906b232beb725bd8ac331ad78bb` | deployed 23:25:01; `send_inline` |
| `eosio.wrap` (old) | `d9c8f99e57f0b73ba2f64710374e2606c62cbf10e4df226fe44c1954ab8de391` | `send_deferred` (recovery failed) |
| `eosio.token` | `73bccbacfdd04d1a514cc5f5c70affc51b6963b313aed78735e74e123a373878` | unchanged since 2020; no blocklist enforcement |

### 16d. Key transaction IDs
| Purpose | Tx ID | Block | UTC |
|---|---|---|---|
| Account creation | `fe5cfcdaa1b6d182062d8ca0ddd3f3f45314fda59da33127659fd7a1416f3623` | 403046356 | 11:41:41 |
| WebAuth cred + authsetup | `c3dfc3e3b05e1594d6207c417f3bb2d9e64967ab85134f8ed63c821a1be3b439` | 403046364 | 11:41:45 |
| Gas funding (kucoinrise15) | `85614099f03fe6ac7b1493c00652807df992340731ca647eaf14d68a1ad86b4f` | 403086136 | 17:13:11 |
| First probe (±1 XPR) | `bcc2dfbcf79d844c600870122f92995821ad5e156f9bbbe4b287d2501dfe2b08` | 403086898 | 17:19:32 |
| **Main XPR drain** | `1fee7e10eb0e7dbab289259d5005ab8eb3543c45c3a6e35472246ccd1ecf14c5` | 403087440 | 17:24:03 |
| enter lending markets | `97c941372dadd86063ff3cdaf6abceca878cfb9cd9dbc8519459e44001ebc51f` | 403088820 | 17:35:33 |
| borrow 570k XPR | `1a2b0223a9125b968830eecb9685e15ce94bbbd63792f10c6b45397230a51bec` | 403088829 | 17:35:37 |
| borrow 563M XPR | `29ae9dcb2200331d31165aba0a36323d2a9b4ac85327508df576e45456a1fbc7` | 403089031 | 17:37:18 |
| create sal2i4qb5byz | `c7cecd9b2a8aa2c4c7eaff3d6b7f5e1714eb8ab2ed735268e7061b9b244fe241` | 403089549 | 17:41:37 |
| swaps patch (setcode) | `3480c047fd15b8925d9800bc1f69aec862bc1cb9d8f24d9b1a988908a0321923` | 403117209 | 21:32:13 |
| setpaused(true) | `f6b187d0d858373…` | 403117521 | 21:34:49 |
| eosio.wrap setcode | `4f3f5d3371d04f3c471b7bb5b2bd185355878de600d0daaf0d6c7ee6fd02c47c` | 403130724 | 23:25:01 |
| **Key seizure (recovall)** | `141b1aeda4b97f8cfcd05ee3f1cdc8552e31c7beab8b0b77fbcac6cca3dec49d` | 403130856 | 23:26:07 |
| June probe (gatedepostf) #1 | `245be9b2a3a00bb83aec397675aea5defa303e49f29d0713da733e11e90cab56` | — | 2026-06-18 02:28:10 |
| June probe (gatedepostf) #2 | `59ea1bc5e19fbac49f7a1832f6da4b4dff952655faf0d8e44d384739d6ff3d09` | — | 2026-06-18 02:36:19 |

### 16e. Keys & accounts
- `nobreed` original key: `PUB_K1_7KPb3J2Xv7Q52SMpT6r3VMk8TsLMuPtvWsann8ARRJhQCEhmbb` (+ WebAuth eth_pubkey `03A1883938302A7DF9B79A1C7E51865A2B3903BE`, rpid `webauth.com`)
- `nobreed`/`sal2i4qb5byz`/`unionchainpi` post-seizure key: `EOS6cRXtaxdXDZn6AvSYL1GeX4Z8XKJBtvTDDkShB9ABv9v8iHzBb` = `PUB_K1_6cRXtaxdXDZn6AvSYL1GeX4Z8XKJBtvTDDkShB9ABv9vAyFX1B` (BP recovery key; same key on 2024 `letsgop`/`letsgopuppy`)
- `sal2i4qb5byz` original key: `PUB_K1_7F1kCQzqSnUCeWseZGLabKTUhuAsps74Jahgoe42o2i3JuqheD`
- Creator of `nobreed`: `wlcm.proton` (Metal X onboarding contract) — routine, not attacker-linked.
- Blocklist (46 entries) incl. nobreed, sal2i4qb5byz, unionchainpi, crymaverick, winterbloom, letsgop, letsgopuppy.

### 16f. Prices (source: on-chain `oracles` contract, read 23:43 UTC; illiquids from `proton.swaps` pools)
XPR/USD $0.00263606; XUSDC/XMD $1.00; XBTC $77,239.03; XETH $2,524.30; XLTC $53.59; XDOGE $0.084729; XADA $0.207149; XEOS ~$0.102; METAL ~$0.13; LOAN ~$0.000349; SNIPS $0.0000306; MINT ~$0.000026; STRX ~$0.00096.

### 16g. External sources
- Metal X — Loan Protocol Update (the **2024** re-entrancy incident; `letsgop`/`letsgopuppy`): https://metalx.com/news/loan-protocol-update
- Metal X news index (no Sep-12-2026 swaps notice published at snapshot): https://metalx.com/news
- Metal X app (live price reference): https://app.metalx.com/
- No official Metallicus/XPR Network/BP public statement about **this** `proton.swaps` drain was found published at report time (searched metalx.com, docs.metalx.com, general web). **On-chain BP response is unambiguous; a public post-mortem had not yet appeared.**

### 16h. Distinguishing the four required conclusions
- **What happened:** `proton.swaps` drained of ~$9.4M in 14 assets, 17:19–17:37 UTC, by `nobreed`. *(High, on-chain)*
- **How:** negative-amount `withdraw` credited an internal balance never deposited; paired positive `withdraw` paid out real tokens. *(High, on-chain trace)*
- **Why the contract permitted it:** deployed `withdraw` lacked an `amount > 0` / valid-asset guard on caller input. *(Medium-High, inferred — deployed source not matched to WASM)*
- **How much / where:** ~$9.4M gross + 563.57M XPR borrowed; ~85% of moved XPR + ~all non-XPR frozen via key seizure; ≤319.5M XPR + 310k METAL reached exchange/OTC deposits. *(High for on-chain balances; Medium for exchange attribution)*
- **Unproven:** exact source line; WASM-source match; exchange KYC ownership; same-actor link to June `gatedepostf` probe; off-chain identity.

*End of internal evidence report. Not published; no external parties contacted.*
