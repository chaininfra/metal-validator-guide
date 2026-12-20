/**
 * Service-scope registry — versioned classification of accounts/contracts by VERIFIED
 * operational responsibility, NOT by account-name appearance.
 *
 *   core_network          — XPR Network system/protocol contracts (eosio, eosio.token, …).
 *   core_metallicus       — Metallicus-operated products (Metal X, bridge, Metal Dollar) whose
 *                           ownership is supported by first-party product documentation.
 *   ecosystem_third_party — third-party apps identified from observed on-chain behavior
 *                           (e.g. Alcor DEX, arbitrage routers); ownership NOT independently verified.
 *   general_chain         — ordinary chain accounts (baseline/correlation).
 *   unknown               — not yet classified (default).
 *
 * core_network and core_metallicus share the same immediate paging priority; the split only
 * keeps the OWNERSHIP LABELS accurate (system-level vs Metallicus-operated).
 *
 * Scope separates OPERATIONAL RESPONSIBILITY from technical severity and from the routing
 * decision. Changing scope never stops ingestion, persistence, baselining or fund-flow
 * correlation — it only affects whether the Metallicus-focused Telegram channel is paged.
 */

export type ServiceScope = "core_network" | "core_metallicus" | "ecosystem_third_party" | "general_chain" | "unknown";

export interface ScopeEntry {
  account: string;
  scope: ServiceScope;
  evidence: string; // why this classification holds
  source: string;   // where the evidence comes from
  reviewer: string;
  reviewedAt: string; // UTC date
}

export const SERVICE_SCOPE_VERSION = "2026-09-14.2";

/**
 * Default registry.
 *  - core_network: XPR Network system/protocol contracts.
 *  - core_metallicus: Metallicus-operated products, per first-party (Metal X) product docs.
 *  - ecosystem_third_party: identified from observed on-chain behavior only; ownership NOT verified.
 * Everything else defaults to unknown. Ownership is never assumed from account name alone.
 */
export const DEFAULT_SCOPE_REGISTRY: ScopeEntry[] = [
  // ---- XPR Network system / protocol contracts (system-level, not a Metallicus product claim) ----
  ...([
    ["eosio", "XPR Network system contract (chain governance/accounts)"],
    ["eosio.token", "XPR Network native-token (XPR) system contract"],
    ["eosio.msig", "XPR Network multisig system contract"],
    ["eosio.wrap", "XPR Network privileged wrap system contract"],
    ["blocklist", "XPR Network system-level blocklist contract"],
    ["webauthn", "XPR Network system-level WebAuthn contract"],
  ] as [string, string][]).map(([account, evidence]) => ({
    account, scope: "core_network" as ServiceScope, evidence,
    source: "XPR Network protocol (system contracts)",
    reviewer: "sentinel-maintainer", reviewedAt: "2026-09-14",
  })),
  // ---- Metallicus-operated products (ownership per first-party Metal X product documentation) ----
  ...([
    ["proton.swaps", "Metal X AMM"],
    ["lending.loan", "Metal X lending"],
    ["loan.token", "Metal X LOAN token"],
    ["xtokens", "Metal bridged-token contract (issues verified Metal tokens, e.g. XMT)"],
    ["xmd.token", "Metal Dollar (XMD)"],
    ["metallicus", "Metallicus operator account"],
  ] as [string, string][]).map(([account, evidence]) => ({
    account, scope: "core_metallicus" as ServiceScope, evidence,
    source: "Metal X / Metallicus first-party product documentation (metalx.com / docs.metalx.com)",
    reviewer: "sentinel-maintainer", reviewedAt: "2026-09-14",
  })),
  // ---- third-party ecosystem: OBSERVED behavior only; ownership NOT independently verified ----
  ...([
    ["swap.alcor", "Alcor DEX router — identified from observed on-chain behavior (swap.alcor::logswap, 'Swap tokenOut - Pool ID #…' memos); ownership not independently verified"],
    ["alcordexmain", "Alcor DEX account (third-party) — ownership not independently verified"],
    ["xminers", "observed third-party arbitrage/mining router (xminers::mine/step/finish routing); classification from on-chain behavior only — ownership NOT verified"],
  ] as [string, string][]).map(([account, evidence]) => ({
    account, scope: "ecosystem_third_party" as ServiceScope, evidence,
    source: "on-chain behavior observation (read-only); NOT authoritative ownership proof",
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
  /** The most core-relevant scope among several involved accounts (core_* > third_party > general > unknown).
   *  core_network and core_metallicus share the top rank (same paging priority; different ownership label). */
  mostCoreScope(accounts: Array<string | null | undefined>): ServiceScope {
    const rank: Record<ServiceScope, number> = { core_network: 3, core_metallicus: 3, ecosystem_third_party: 2, general_chain: 1, unknown: 0 };
    let best: ServiceScope = "unknown";
    for (const a of accounts) { const s = this.scopeFor(a); if (rank[s] > rank[best]) best = s; }
    return best;
  }
  /** True for either core scope (both get the full immediate-paging policy). */
  static isCore(scope: ServiceScope): boolean {
    return scope === "core_network" || scope === "core_metallicus";
  }
}
