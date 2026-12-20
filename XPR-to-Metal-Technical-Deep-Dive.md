# XPR Network → Metal Blockchain (A-Chain) Technical Deep Dive

**Date:** May 2026
**Scope:** MetalGo v1.13.5 · PulseVM · A-Chain Architecture · Validator Economics

---

## Table of Contents

1. [What is MetalGo?](#1-what-is-metalgo)
2. [The Fortuna Upgrade](#2-the-fortuna-upgrade)
3. [What Metallicus Changed on AvalancheGo v1.13.5](#3-what-metallicus-changed-on-avalanchego-v1135)
4. [v1.13.5 is an Avalanche Upstream Upgrade](#4-v1135-is-an-avalanche-upstream-upgrade)
5. [What is A-Chain / PulseVM?](#5-what-is-a-chain--pulsevm)
6. [A-Chain Components Explained Simply](#6-a-chain-components-explained-simply)
7. [Block Producer Changes: nodeos → MetalGo + PulseVM](#7-block-producer-changes-nodeos--metalgo--pulsevm)
8. [The Top 21 and bpay/vpay Structure](#8-the-top-21-and-bpayvpay-structure)
9. [L1 Validators — No Delegation, No MetalGo Rewards](#9-l1-validators--no-delegation-no-metalgo-rewards)
10. [How Much METAL to Keep a Node Active](#10-how-much-metal-to-keep-a-node-active)
11. [Will Users Still Be Able to Stake XPR?](#11-will-users-still-be-able-to-stake-xpr)
12. [Does the Current Metal Upgrade Support PulseVM Subnets?](#12-does-the-current-metal-upgrade-support-pulsevm-subnets)
13. [The Mandatory Validator Upgrade Prediction](#13-the-mandatory-validator-upgrade-prediction)
14. [Explorer Separation — A-Chain vs C-Chain vs Metal](#14-explorer-separation--a-chain-vs-c-chain-vs-metal)
15. [PulseVM Production Readiness Audit](#15-pulsevm-production-readiness-audit)

---

## 1. What is MetalGo?

MetalGo (`github.com/MetalBlockchain/metalgo`) is the full node implementation for Metal blockchain. It is a **production fork of AvalancheGo** maintained by Metallicus, tracking upstream Ava Labs releases and applying Metal-specific patches on top.

**Current version:** v1.13.5 | **Go version:** 1.23.9 | **Fork base:** AvalancheGo v1.13.5

### The Chain Model

| Chain | VM | Purpose |
|---|---|---|
| P-Chain | PlatformVM | Validators, subnets, staking |
| X-Chain | AVM | Asset transfers |
| C-Chain | Coreth (EVM) | Ethereum-compatible smart contracts |
| A-Chain | PulseVM | XPR Network (coming) |

All chains use **Snowman++** — Snowman linear consensus wrapped by ProposerVM for time-slot leader rotation. BLS aggregate signatures secure validator voting.

---

## 2. The Fortuna Upgrade

### Activation Times

| Network | Time | Status |
|---|---|---|
| Tahoe (testnet) | April 1, 2026 15:00 UTC | ✅ Already active |
| Mainnet | May 25, 2026 15:00 UTC | Pending |

### How It Works

Every upgrade uses one simple check:

```go
func (c *Config) IsFortunaActivated(t time.Time) bool {
    return !t.Before(c.FortunaTime)
}
```

Block timestamp `>= FortunaTime` → upgrade active. No block heights — Metal uses wall-clock timestamps.

### What Fortuna Changes

**1. Network Peer Compatibility (most critical)**
After May 25 any node below v1.13.0 gets disconnected from the network. Miss the upgrade deadline and your node stops participating in consensus.

**2. C-Chain Gas Model (ACP-176)**
C-Chain switches to a new gas model post-Fortuna. Before: `cortina.GasLimit`. After: `acp176.MinMaxCapacity`. Lives inside `MetalBlockchain/coreth`.

**3. FortunaTime propagated to plugin VMs**
Serialized via protobuf and passed to PulseVM/Coreth at startup so each VM can apply its own Fortuna-gated behavior.

**What Fortuna does NOT change:** subnet features, block producer selection, staking mechanics. Zero new L1 features.

---

## 3. What Metallicus Changed on AvalancheGo v1.13.5

Six categories of changes applied on top of the upstream merge:

### 1. Swapped the EVM Dependency
```
- github.com/ava-labs/coreth v0.15.4-rc.3
+ github.com/MetalBlockchain/coreth v0.15.4-rc.3
+ github.com/MetalBlockchain/libevm v1.13.14-0.3.0.rc.6
```
All EVM customizations live in Metal's own Coreth fork.

### 2. Hardcoded C-Chain Timestamp Overrides
```go
// The Banff timestamp for mainnet c-chain needs to change, no way around this
if chainParams.ID == mainnetCChainID {
    ctx.NetworkUpgrades.BanffTime = time.Date(2022, time.October, 19, ...)
}
```
Metal's C-Chain launched at different real-world timestamps than Avalanche. Without this override Coreth would reject Metal's historical blocks. A permanent fork scar.

### 3. Renamed Fuji → Tahoe, Removed All Fuji Logic
- `TahoeID = 5`, `TahoeHRP = "tahoe"` — Fuji never appears anywhere
- Removed Fuji P-chain height override hack from ProposerVM
- Changed `TestnetID` → `TahoeID` in all test fixtures

### 4. Fortuna Timestamp Shifted 14 Days
```diff
- FortunaTime: May 11, 2026  // Ava Labs default
+ FortunaTime: May 25, 2026  // Metal mainnet
```

### 5. Metal Native Asset IDs in Tests
```diff
- "assetID": "2XGxUr7VF7j1iwUp2aiGe4b6Ue2yyNghNS1SuNTNmZ77dPpXFZ"  // AVAX
+ "assetID": "vH1o1uJ2mdo382oEcjaTngKiEU92YVhAWex737ecnnaeSykXD"    // METAL
```
Different genesis block = different native asset ID hash.

### 6. Proto / Script Renames
Module paths updated `ava-labs` → `MetalBlockchain`. No protocol changes.

**Bottom line:** MetalGo's node layer is nearly identical to AvalancheGo. The real Metal-specific work lives in `MetalBlockchain/coreth`.

---

## 4. v1.13.5 is an Avalanche Upstream Upgrade

Every Metal upgrade starts as an Ava Labs release:

```
54a6d7224  merge v1.13.5    ← Ava Labs upstream
373f6fe7e  merge v1.12.2    ← Ava Labs upstream
297042c22  merge v1.12.1    ← Ava Labs upstream
07a6a60d8  merge v1.12.0    ← Ava Labs upstream
```

### What v1.13.5 Brought In From Ava Labs

| Feature | What It Is |
|---|---|
| Fortuna activation | Named and scheduled the next network upgrade |
| Simplex consensus | New BFT protocol scaffolded — not yet usable |
| ACP-118 aggregator | BLS signature aggregation for cross-subnet Warp messages |
| ConnectRPC | Replaced raw gRPC with HTTP/1.1 compatible RPC |
| Canoto serialization | New serialization framework |
| Go 1.22 → 1.23 | Language version upgrade |
| Prometheus 1.16 → 1.22 | Metrics library upgrade |
| Dead code removal | Elastic subnets deprecated, old static APIs removed |

Metal's roadmap is Avalanche's roadmap with Metal-specific additions layered on top. The A-Chain mandatory validator bundling is the one thing Metallicus adds themselves — it will not come from Ava Labs upstream.

---

## 5. What is A-Chain / PulseVM?

### Think of Metal Blockchain Like a City

Metal is a city with different districts. P-Chain is City Hall. X-Chain is the stock exchange. C-Chain is the tech district running Ethereum apps. **A-Chain is a brand new district — XPR Network moving inside Metal as its own neighborhood.**

PulseVM is the building code for that district. It defines how blocks get built, how transactions work, how smart contracts run, and how accounts are structured. It runs as a separate process alongside MetalGo, communicating over gRPC.

### What Makes A-Chain Different From C-Chain

**C-Chain** speaks Ethereum. Solidity contracts, `0x...` addresses, gas fees, MetaMask — all works natively.

**A-Chain** speaks EOS/XPR. WebAssembly contracts, human-readable account names, CPU and NET bandwidth instead of gas. A completely different world running side by side.

**PulseVM's big innovation over original EOS:** Deterministic CPU billing. EOS measures CPU by wall-clock time — subjective, different on every machine. PulseVM counts exact WASM instructions instead. Same transaction = same cost on every node worldwide.

---

## 6. A-Chain Components Explained Simply

**Accounts**
Human-readable names up to 12 characters — `alice`, `metalteam1`, `exchange.xpr`. Every account has permissions and keys. No hex addresses.

**WASM Smart Contracts**
Written in C++ or Rust, compiled to WebAssembly, deployed to an account. More efficient than EVM bytecode for complex logic.

**The System Contract (`eosio`)**
The brain of A-Chain. Manages block producers, vote counting, staking rewards, resource allocation, account creation. Everything important runs through it.

**Block Producers (BPs)**
Known, accountable entities who produce blocks. Currently XPR has 21 active BPs in a round-robin schedule.

**CPU and NET Resources**
No gas like Ethereum. Each account has CPU and NET bandwidth allocated based on how much XPR they stake. Heavy users stake more to get more bandwidth. Recharges over time.

**Block Log + State History**
Every block stored in an append-only log. State snapshots allow rewinding to any point in time. This powers the A-Chain explorer.

---

## 7. Block Producer Changes: nodeos → MetalGo + PulseVM

### How It Works Today (XPR Native Chain)

```
Users stake XPR → vote for up to 4 BPs
        ↓
eosio.system tallies votes
        ↓
Top 21 by stake-weight = active producer schedule
        ↓
Round-robin block production (~6 second slots)
```

### How It Works on Metal as a Subnet

```
Validators register on P-Chain as L1 validators
        ↓
Metal's ProposerVM (Snowman++) assigns time slots
        ↓
Slot winner proposes block
        ↓
Snowman consensus finalizes it
        ↓
PulseVM executes transactions inside the block
```

### What XPR BPs Need to Do

Current XPR BPs running `nodeos` must:

1. Stand up a Metal validator node — run `metalgo`
2. Register on the P-Chain as an L1 validator for the PulseVM subnet
3. Run `pulsevm` as a sidecar plugin alongside metalgo
4. Retire `nodeos` once migration is complete

They don't have to be existing Metal validators. Any node operator can register as a subnet L1 validator by depositing a METAL balance on the P-Chain. Existing Metal validators are the natural first set since the infrastructure is already in place.

---

## 8. The Top 21 and bpay/vpay Structure

### Does the Top 21 Still Exist?

The structure is defined in PulseVM's system contract ABI — but **not yet enforced in code.**

All the familiar reward fields are present in the ABI:
- `eosio_global_state` → `pervote_bucket`, `perblock_bucket`, `total_unpaid_blocks`
- `eosio_global_state4` → `continuous_rate`, `inflation_pay_factor`, `votepay_factor`
- `producer_info` → `total_votes`, `unpaid_blocks`, `last_claim_time`
- `producer_info2` → `votepay_share`, `last_votepay_share_update`
- Actions → `claimrewards`, `regproducer`, `voteproducer`

### The bpay/vpay Split

| Reward | Who Gets It | Source |
|---|---|---|
| **`eosio.bpay`** | All BPs who produced blocks | Per-block inflation bucket |
| **`eosio.vpay`** | **Top 21 active producers only** | Per-vote bucket, proportional to vote weight |

Top 21 earn both. Standby (22+) only earn bpay when they produce.

### The Problem: Schedule is Frozen

```rust
pulse_assert(self.schedule_version == 0, ...)?;  // hardcoded forever
pulse_assert(self.new_producers.is_none(), ...)?; // hardcoded forever
```

Block producer validation only checks if the account exists — not if they are authorized:

```rust
pulse_assert(db.is_account(self.producer.as_u64()), ...)?;
// Missing: is this producer in the active top 21?
// Missing: is this producer a registered L1 validator on P-Chain?
```

The reward split logic in the system contract WASM does not need to change. What needs to be built is the bridge between the system contract's active producer list and `verify_block` — so that a standby BP's block gets rejected at the protocol level.

---

## 9. L1 Validators — No Delegation, No MetalGo Rewards

### Three Completely Separate Validator Types in Metal

```
1. Primary Network Validator
   → Stake METAL (min 2,000)
   → Users CAN delegate METAL to them
   → Earn METAL staking rewards

2. Permissionless Subnet Validator (pre-Etna, being phased out)
   → Stake the subnet token
   → Users CAN delegate
   → Earn subnet token rewards

3. L1 Subnet Validator (post-Etna — what PulseVM uses)
   → Pay a METAL balance (no lockup)
   → NO delegation possible
   → NO rewards from MetalGo
   → Earn only from inside the subnet (XPR block rewards)
```

**Voting for a BP on A-Chain does not make you a delegator on Metal Blockchain.** Completely separate systems. A-Chain votes live in the XPR system contract, visible only on the A-Chain explorer.

### Does the L1 Fee Burn METAL?

Yes. The METAL balance deposited by an L1 validator is consumed by per-second fees. When a validator deactivates, remaining balance is returned to the owner. The fees consumed are removed from the UTXO set and never redistributed — **effectively burned.**

Metal's total supply cap: **666,666,666 METAL** (hardcoded in genesis).

---

## 10. How Much METAL to Keep a Node Active

### The Fee Formula (from mainnet genesis)

```go
ValidatorFeeConfig: fee.Config{
    Capacity: 20_000,                        // max L1 validators across all of Metal
    Target:   10_000,                        // price stays at floor below this
    MinPrice: 512 * NanoAvax,                // 512 nAVAX per second at minimum
    ExcessConversionConstant: 1_246_488_515, // price doubles every 1 day over target
}
```

### Cost at Today's Network Conditions

Metal is well below 10,000 L1 validators so the price sits at the floor:

| Period | Cost in METAL |
|---|---|
| Per day | ~0.044 METAL |
| Per month | ~1.33 METAL |
| Per year | ~16.15 METAL |

### Recommended Balance Buffer

| Buffer | METAL Needed | Runway |
|---|---|---|
| Tight | 2 METAL | ~1.5 months |
| Comfortable | 6 METAL | ~4.5 months |
| Responsible | 12 METAL | ~9 months |
| Conservative | 20 METAL | ~15 months |

If the balance cannot cover the next second, the node is **automatically deactivated with no grace period.** Set up automated top-up monitoring via `IncreaseL1ValidatorBalanceTx`.

For 21 PulseVM validators: **~28 METAL/month total** across the whole network at today's prices.

### Compared to the Old Primary Network Model

| | Primary Network | L1 Subnet (PulseVM) |
|---|---|---|
| Upfront | **2,000 METAL locked** | ~0 upfront |
| Ongoing | None (stake returned) | ~1.33 METAL/month |
| Risk | Capital locked for months | Balance drains silently if not monitored |

---

## 11. Will Users Still Be Able to Stake XPR?

**Yes — but what staking does changes.**

The "stake XPR, vote for BPs" experience lives entirely inside PulseVM in the `eosio.system` contract. It survives the migration unchanged at the UX level.

### Two Completely Separate Staking Systems

| Layer | Token | Explorer | Rewards | Purpose |
|---|---|---|---|---|
| Metal P-Chain | METAL | Metal explorer | METAL rewards | Secures Metal network |
| A-Chain (PulseVM) | XPR | A-Chain explorer | XPR rewards | Governs A-Chain BPs |

### What Changes for XPR Stakers

| Purpose | Today | On Metal |
|---|---|---|
| Vote for block producers | Yes | Yes — survives in system contract |
| Earn staking rewards | Yes (from BP inflation) | Needs redesign |
| Governance votes | Yes | Yes — unchanged |
| Resource allocation (CPU/NET) | Yes | Yes — unchanged |

### The Open Design Question — Who Pays the METAL Cost?

Three options:

1. **BPs pay it themselves** — cost of doing business, covered by XPR earnings
2. **Subnet treasury pays it** — XPR Foundation holds a METAL reserve and tops up balances on behalf of validators
3. **Protocol pays it** — portion of XPR block rewards auto-converts to METAL via cross-chain mechanism

Option 2 is simplest to launch with. Option 3 is the cleanest long-term design.

---

## 12. Does the Current Metal Upgrade Support PulseVM Subnets?

### Yes — And It Has Been Ready Since Etna (February 2025)

Every transaction type needed to deploy PulseVM was gated behind `IsEtnaActivated`. Etna activated on Metal mainnet **February 25, 2025.**

```
CreateSubnetTx              ✅ live since Etna
ConvertSubnetToL1Tx         ✅ live since Etna
RegisterL1ValidatorTx       ✅ live since Etna
SetL1ValidatorWeightTx      ✅ live since Etna
IncreaseL1ValidatorBalance  ✅ live since Etna
DisableL1ValidatorTx        ✅ live since Etna
```

**The blocker is not Metal — it is PulseVM's own production readiness.**

### Upgrade Timeline for Subnets

| Upgrade | When | Adds for PulseVM |
|---|---|---|
| **Etna** | Feb 2025 ✅ | All L1 subnet mechanics — already live |
| **v1.13.5 / Fortuna** | May 25, 2026 | Nothing new for subnets |
| **Granite** | Unscheduled | Simplex consensus (better fit for PulseVM's BP model) |

Granite is worth watching. When Simplex gets wired in, PulseVM could swap from probabilistic Snowman to a deterministic BFT consensus model that fits the round-robin BP schedule much better.

---

## 13. The Mandatory Validator Upgrade Prediction

### Why a Separate Validator Set Defeats the Purpose

If A-Chain has 21 separate node operators who each staked a small METAL balance, A-Chain security equals only those 21 nodes. That is not meaningfully different from running XPR standalone. The entire value of the migration — inheriting Metal's full validator security — is lost.

### What the Upgrade Would Look Like

A future MetalGo release (Metallicus-specific, not Ava Labs upstream) will hardcode A-Chain's subnet ID as a mandatory tracked subnet:

```go
// What a future node.go would look like
const AChainSubnetID = ids.FromStringOrPanic("...metal-a-chain-subnet-id...")

func (n *Node) initTrackedSubnets() {
    n.Config.TrackedSubnets.Add(AChainSubnetID) // mandatory, not optional
}
```

Combined with a mandatory upgrade deadline — the same pattern used for Fortuna — every Metal validator who upgrades automatically becomes an A-Chain validator. Miss the deadline, get kicked from the network.

Currently `--track-subnets` is a fully optional CLI flag. There is no concept of mandatory subnets in the codebase today.

### Why This is the Only Design That Makes Sense

```
Today:
  Metal validators → opt-in to A-Chain manually
  A-Chain security = those few nodes only
  Migration barely worth it

After mandatory upgrade:
  All Metal validators → automatically validate A-Chain
  A-Chain inherits Metal's full network security
  METAL stakers indirectly secure XPR
  Migration is actually worth it
```

---

## 14. Explorer Separation — A-Chain, C-Chain, and Metal

### How It Works

```
explorer.metalblockchain.org
  └── P-Chain  → Metal validators, METAL staking
  └── X-Chain  → Asset transfers
  └── C-Chain  → metalscan.io (EVM — already has its own explorer)
  └── A-Chain  → A-Chain dedicated explorer (XPR txs, voting, staking, contracts)
```

### Key Points

- **A-Chain staking is invisible to the Metal main explorer.** Voting for a BP on A-Chain shows up on the A-Chain explorer only.
- **Metal P-Chain delegation is invisible to the A-Chain explorer.** Staking METAL shows up on Metal's main explorer only.
- **They are completely separate.** Voting for a validator on A-Chain does not count as a delegator on Metal Blockchain.
- **C-Chain already works this way** — MetalScan (`metalscan.io`) is its own explorer. A-Chain follows the exact same pattern.
- Eventually clicking A-Chain on the Metal explorer redirects to the dedicated A-Chain explorer, same as clicking C-Chain goes to MetalScan.

---

## 15. PulseVM Production Readiness Audit

### Verdict: NOT Ready for Mainnet (~2–3 weeks of work needed)

The architecture is correct — gRPC plugin wiring is right, block building flow is solid, Snowman interface is fully implemented. But critical validation gaps and code fragility make it unsafe for a live network.

### What's Working

- All Snowman ChainVM methods implemented (`build_block`, `verify_block`, `accept`, `reject`, `set_preference`)
- State persistence via Chainbase (RocksDB via C++ FFI)
- 14-endpoint JSON-RPC API (`issueTx`, `getBlock`, `getAccount`, `getTableRows`, etc.)
- gRPC plugin protocol v43 — matches MetalGo requirement
- Correct shutdown handling (SIGTERM handled, SIGINT ignored per MetalGo spec)

### Blocking Issues

| # | Issue | Risk |
|---|---|---|
| 1 | Hardcoded private keys in config — all 5 nodes share same key | Critical security |
| 2 | No block signature verification | Byzantine producers can forge blocks |
| 3 | No parent block ID validation | No protection against chain splits |
| 4 | No merkle root validation | Transaction sets can be fabricated |
| 5 | 109 `.unwrap()` calls | Any can panic and crash the node with no recovery |
| 6 | No genesis validation (TODO comment) | Invalid configs pass silently |
| 7 | Zero timestamp skew tolerance | Nodes with slightly different clocks reject valid blocks |

### Recent Security Bugs (Red Flag)

These were caught late in development — reactive, not proactive:
- Null pointer dereference in `get_permission()`
- Control flow bug in `require_auth()` that could bypass authorization
- Unchecked resource delta overflows (2 separate commits)
- Path traversal in keosd wallet

### What Needs to Be Built

**Week 1 — Blockers:**
1. Rotate all hardcoded keys, implement proper key management
2. Implement block signature verification
3. Implement parent block ID + merkle root validation
4. Replace top ~20 critical `.unwrap()` calls (WASM init, DB open, block serialization)
5. Add 1-second clock skew tolerance

**Week 2 — Stability:**
6. Integration tests for block build → verify → accept flow
7. Prometheus metrics (block height, TPS, mempool depth, validator uptime)
8. Rate limiting on gossip input
9. Security audit of C++ FFI boundary (chainbase)

**Post-launch:**
10. State sync for fast validator onboarding

---

## Summary

| Topic | Key Takeaway |
|---|---|
| MetalGo | AvalancheGo fork. 6 Metal-specific patches. Real EVM work in MetalBlockchain/coreth. |
| Fortuna | Kicks v1.12.x nodes May 25. Changes C-Chain gas. Zero new subnet features. |
| v1.13.5 | Ava Labs upstream merge — Metallicus applies Metal patches on top every release. |
| A-Chain / PulseVM | XPR as Metal subnet. WASM contracts, EOS-style accounts, deterministic CPU billing. |
| Block Producers | nodeos → metalgo + pulsevm. Same BPs, new registration via P-Chain L1. |
| Top 21 | Defined in ABI, not enforced yet. verify_block wiring to system contract needed. |
| bpay / vpay | Survives unchanged. Top 21 get both, standby gets bpay only. |
| L1 Validators | No delegation, no MetalGo rewards. Earn XPR from inside PulseVM only. |
| METAL cost | ~1.33 METAL/month per validator at today's prices. Burned, not redistributed. |
| XPR staking | Survives in system contract. Purpose shifts — no longer elects BPs at protocol level. |
| Subnet readiness | Metal ready since Etna (Feb 2025). Blocker is PulseVM code quality. |
| Mandatory upgrade | Coming as Metallicus-specific release hardcoding A-Chain as mandatory tracked subnet. |
| Explorer | A-Chain gets its own explorer. Activity completely separate from Metal main explorer. |
| PulseVM audit | NOT production ready. ~2–3 weeks of focused hardening needed. |
