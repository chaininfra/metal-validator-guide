import type { NormalizedEvent } from "../types/events";
import { abs } from "../util/asset";

export interface AccountState {
  account: string;
  createdAt?: number; // epoch ms
  firstSeen: number; // epoch ms
  actionCount: number;
  hasFinancialActivity: boolean;
  /** protocols this account has deposited into: protocol -> set of tokenKey. */
  depositsByProtocol: Map<string, Set<string>>;
  /** assets received: list of { tokenKey, rawAmount, from, tMs, sourceProtocol? }. */
  received: ReceivedAsset[];
  permissionChangedAtMs?: number;
  createdIntermediateAccounts: string[];
}

export interface ReceivedAsset {
  tokenKey: string;
  symbol: string;
  tokenContract: string;
  rawAmount: bigint;
  from: string;
  tMs: number;
  /** protocol the funds came from, if the sender is a monitored protocol contract. */
  sourceProtocol?: string;
  /** whether the source was a critically-flagged incident account/contract. */
  fromFlagged?: boolean;
}

/** A recent signed withdraw record for negative/positive pair + escalation detection. */
export interface WithdrawRecord {
  account: string;
  protocol: string;
  tokenKey: string;
  rawAmount: bigint;
  tMs: number;
  event: NormalizedEvent;
}

/** Outflow sample for rapid-drain windows. */
interface OutflowSample {
  tMs: number;
  rawAmount: bigint; // positive magnitude leaving the pool
}

export function tokenKey(tokenContract: string, symbol: string, precision: number): string {
  return `${tokenContract}:${symbol}:${precision}`;
}

/** Provides account creation time (age). Pluggable for live vs replay/fixture. */
export interface AccountInfoProvider {
  getCreatedAtMs(account: string): number | undefined;
}

/** Provides a pool/reserve baseline for a token, for rapid-drain % math. */
export interface ReserveProvider {
  /** total reserve (base units) of a token symbol across a protocol, if known. */
  getReserveBaseUnits(protocol: string, tokenContract: string, symbol: string): bigint | undefined;
}

export class DetectionState {
  accounts = new Map<string, AccountState>();
  blocklisted = new Set<string>();
  blocklistAddedAtMs = new Map<string, number>();
  /** accounts that have a CRITICAL protocol incident (source of "stolen" funds). */
  flaggedAccounts = new Set<string>();
  /** protocol contracts that have suffered a critical incident. */
  flaggedProtocols = new Set<string>();

  private recentWithdraws = new Map<string, WithdrawRecord[]>(); // key: account|protocol|tokenKey
  private outflows = new Map<string, OutflowSample[]>(); // key: protocol|tokenKey

  constructor(
    private accountInfo?: AccountInfoProvider,
    private reserves?: ReserveProvider,
    private windowsSec = { pairWindowSec: 120, multiAssetWindowSec: 300, probeEscalationWindowSec: 900, downstreamLendingWindowSec: 1800 },
  ) {}

  setReserveProvider(rp: ReserveProvider) {
    this.reserves = rp;
  }
  setAccountInfoProvider(ap: AccountInfoProvider) {
    this.accountInfo = ap;
  }

  getReserve(protocol: string, tokenContract: string, symbol: string): bigint | undefined {
    return this.reserves?.getReserveBaseUnits(protocol, tokenContract, symbol);
  }

  account(name: string, firstSeenMs: number): AccountState {
    let a = this.accounts.get(name);
    if (!a) {
      a = {
        account: name,
        firstSeen: firstSeenMs,
        actionCount: 0,
        hasFinancialActivity: false,
        depositsByProtocol: new Map(),
        received: [],
        createdIntermediateAccounts: [],
      };
      const created = this.accountInfo?.getCreatedAtMs(name);
      if (created !== undefined) a.createdAt = created;
      this.accounts.set(name, a);
    }
    return a;
  }

  recordCreation(newAccount: string, createdAtMs: number) {
    const a = this.account(newAccount, createdAtMs);
    a.createdAt = createdAtMs;
  }

  recordDeposit(account: string, protocol: string, tk: string, tMs: number) {
    const a = this.account(account, tMs);
    let set = a.depositsByProtocol.get(protocol);
    if (!set) {
      set = new Set();
      a.depositsByProtocol.set(protocol, set);
    }
    set.add(tk);
  }

  hasDeposit(account: string, protocol: string): boolean {
    const a = this.accounts.get(account);
    if (!a) return false;
    const set = a.depositsByProtocol.get(protocol);
    return !!set && set.size > 0;
  }

  recordReceived(account: string, r: ReceivedAsset) {
    const a = this.account(account, r.tMs);
    a.received.push(r);
    // keep bounded
    const cutoff = r.tMs - this.windowsSec.downstreamLendingWindowSec * 1000 * 4;
    a.received = a.received.filter((x) => x.tMs >= cutoff);
  }

  recordWithdraw(rec: WithdrawRecord) {
    const key = `${rec.account}|${rec.protocol}|${rec.tokenKey}`;
    const arr = this.recentWithdraws.get(key) ?? [];
    arr.push(rec);
    const cutoff = rec.tMs - this.windowsSec.probeEscalationWindowSec * 1000;
    this.recentWithdraws.set(key, arr.filter((x) => x.tMs >= cutoff));
  }

  recentWithdrawsFor(account: string, protocol: string, tokenKey: string): WithdrawRecord[] {
    return this.recentWithdraws.get(`${account}|${protocol}|${tokenKey}`) ?? [];
  }

  /** All recent withdraws by an account across token keys within a window (for multi-asset). */
  recentWithdrawTokenKeys(account: string, protocol: string, withinSec: number, nowMs: number): Set<string> {
    const out = new Set<string>();
    for (const [key, arr] of this.recentWithdraws) {
      const [acc, proto] = key.split("|");
      if (acc !== account || proto !== protocol) continue;
      for (const r of arr) {
        if (r.tMs >= nowMs - withinSec * 1000 && r.rawAmount > 0n) out.add(r.tokenKey);
      }
    }
    return out;
  }

  recordOutflow(protocol: string, tk: string, magnitude: bigint, tMs: number) {
    const key = `${protocol}|${tk}`;
    const arr = this.outflows.get(key) ?? [];
    arr.push({ tMs, rawAmount: abs(magnitude) });
    const cutoff = tMs - 5 * 60 * 1000; // keep 5 minutes
    this.outflows.set(key, arr.filter((x) => x.tMs >= cutoff));
  }

  outflowWithin(protocol: string, tk: string, windowMs: number, nowMs: number): bigint {
    const arr = this.outflows.get(`${protocol}|${tk}`) ?? [];
    let sum = 0n;
    for (const s of arr) if (s.tMs >= nowMs - windowMs) sum += s.rawAmount;
    return sum;
  }

  markFlaggedAccount(account: string) {
    this.flaggedAccounts.add(account);
  }
  markFlaggedProtocol(contract: string) {
    this.flaggedProtocols.add(contract);
  }
}

export function msOf(e: NormalizedEvent): number {
  return Date.parse(e.blockTime);
}
