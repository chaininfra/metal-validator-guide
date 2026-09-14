/**
 * Service-scope registry — versioned classification of accounts/contracts by VERIFIED
 * operational responsibility, NOT by account-name appearance.
 *
 *   core_metallicus      — XPR system + Metallicus-operated products (Metal X, bridge, MD).
 *   ecosystem_third_party — verified third-party apps (e.g. Alcor DEX, arbitrage bots).
 *   general_chain         — ordinary chain accounts (baseline/correlation).
 *   unknown               — not yet classified (default).
 *
 * Scope separates OPERATIONAL RESPONSIBILITY from technical severity and from the routing
 * decision. Changing scope never stops ingestion, persistence, baselining or fund-flow
 * correlation — it only affects whether the Metallicus-focused Telegram channel is paged.
 */

export type ServiceScope = "core_metallicus" | "ecosystem_third_party" | "general_chain" | "unknown";

export interface ScopeEntry {
  account: string;
  scope: ServiceScope;
  evidence: string; // why this classification holds
  source: string;   // where the evidence comes from
  reviewer: string;
  reviewedAt: string; // UTC date
}

export const SERVICE_SCOPE_VERSION = "2026-09-14.1";

/**
 * Default registry. Core entries are the documented XPR system + Metallicus/Metal X product
 * contracts (also the monitored set). Third-party entries are verified from directly observed
 * on-chain behavior (Alcor `swap.alcor::logswap` + "Swap tokenOut - Pool ID #…" settlement
 * memos; `xminers::mine/step/finish` arbitrage routing). Everything else defaults to unknown.
 */
export const DEFAULT_SCOPE_REGISTRY: ScopeEntry[] = [
  // ---- core Metallicus / XPR system ----
  ...([
    ["eosio", "XPR system contract (chain governance/accounts), Metallicus-operated network"],
    ["eosio.token", "XPR native token (XPR) system contract"],
    ["eosio.msig", "XPR multisig system contract"],
    ["eosio.wrap", "XPR privileged wrap system contract"],
    ["proton.swaps", "Metal X AMM (Metallicus product)"],
    ["lending.loan", "Metal X lending (Metallicus product)"],
    ["loan.token", "Metal X LOAN token (Metallicus product)"],
    ["xtokens", "Metal bridge token contract (Metallicus product)"],
    ["xmd.token", "Metal Dollar (Metallicus product)"],
    ["blocklist", "XPR core blocklist contract"],
    ["webauthn", "XPR core WebAuthn contract"],
    ["metallicus", "Metallicus operator account"],
  ] as [string, string][]).map(([account, evidence]) => ({
    account, scope: "core_metallicus" as ServiceScope, evidence,
    source: "XPR Network / Metal X product documentation + monitored-contract set",
    reviewer: "sentinel-maintainer", reviewedAt: "2026-09-14",
  })),
  // ---- verified third-party ecosystem ----
  ...([
    ["swap.alcor", "Alcor DEX router — verified on-chain: emits swap.alcor::logswap and 'Swap tokenOut - Pool ID #…' settlement memos"],
    ["alcordexmain", "Alcor DEX main account"],
    ["xminers", "third-party arbitrage/mining router — verified on-chain: xminers::mine/step/finish multi-hop swap routing"],
  ] as [string, string][]).map(([account, evidence]) => ({
    account, scope: "ecosystem_third_party" as ServiceScope, evidence,
    source: "direct on-chain trace observation (read-only)",
    reviewer: "sentinel-maintainer", reviewedAt: "2026-09-14",
  })),
];

export class ServiceScopeRegistry {
  private byAccount = new Map<string, ScopeEntry>();
  readonly version: string;
  constructor(entries: ScopeEntry[] = DEFAULT_SCOPE_REGISTRY, version: string = SERVICE_SCOPE_VERSION) {
    for (const e of entries) this.byAccount.set(e.account, e);
    this.version = version;
  }
  scopeFor(account: string | null | undefined): ServiceScope {
    if (!account) return "unknown";
    return this.byAccount.get(account)?.scope ?? "unknown";
  }
  entryFor(account: string): ScopeEntry | undefined {
    return this.byAccount.get(account);
  }
  /** The most core-relevant scope among several involved accounts (core > third_party > general > unknown). */
  mostCoreScope(accounts: Array<string | null | undefined>): ServiceScope {
    const rank: Record<ServiceScope, number> = { core_metallicus: 3, ecosystem_third_party: 2, general_chain: 1, unknown: 0 };
    let best: ServiceScope = "unknown";
    for (const a of accounts) { const s = this.scopeFor(a); if (rank[s] > rank[best]) best = s; }
    return best;
  }
}
