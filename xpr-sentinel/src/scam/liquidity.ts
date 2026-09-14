/**
 * On-chain liquidity/market source for the `noLiquidity` risk indicator.
 *
 * Reads the AMM pools table (Metal X: `proton.swaps`) read-only from a configured
 * RPC endpoint and builds the set of token identities (contract:symbol:precision)
 * that have an active market with a non-dust reserve. This is authoritative on-chain
 * market data, captured with a source + observation timestamp for auditability.
 *
 * SECURITY: only the operator-configured RPC endpoint is queried. No token-supplied
 * URL is ever fetched (no SSRF surface). Read-only — no table writes, no signing.
 */
import { getTableRows } from "../chain/client";

export interface LiquiditySnapshot {
  /** token identities with a market: `${contract}:${symbol}:${precision}`. */
  tokens: Set<string>;
  source: string;
  observedAt: string;
  poolCount: number;
  activePoolCount: number;
}

/** Parse an Antelope asset string like "9793.1576 XPR" into symbol/precision/raw amount. */
export function parseAssetQuantity(q: string): { symbol: string; precision: number; raw: bigint } | null {
  const m = /^(\d+)(?:\.(\d+))?\s+([A-Z]{1,7})$/.exec(q.trim());
  if (!m) return null;
  const whole = m[1]!;
  const frac = m[2] ?? "";
  const symbol = m[3]!;
  const precision = frac.length;
  const raw = BigInt(whole + frac);
  return { symbol, precision, raw };
}

/** tokenKey exactly as the scam engine keys tokens: contract:symbol:precision. */
export function tokenKey(contract: string, symbol: string, precision: number): string {
  return `${contract}:${symbol}:${precision}`;
}

/**
 * Fetch the set of tokens with an active market from the AMM pools table.
 * Paginates the table; only pools flagged active with a reserve >= minReserveRaw
 * on that leg contribute the leg's token.
 */
export async function fetchLiquidTokens(
  endpointUrl: string,
  swapContract: string,
  minReserveRaw: bigint = 1n,
  timeoutMs = 15000,
): Promise<LiquiditySnapshot> {
  const tokens = new Set<string>();
  let lowerBound: string | undefined = undefined;
  let poolCount = 0;
  let activePoolCount = 0;
  for (let page = 0; page < 40; page++) {
    const res: any = await getTableRows(
      endpointUrl,
      { code: swapContract, scope: swapContract, table: "pools", limit: 500, lower_bound: lowerBound },
      timeoutMs,
    );
    const rows: any[] = res?.rows ?? [];
    for (const p of rows) {
      poolCount += 1;
      const active = p.active === 1 || p.active === true;
      if (!active) continue;
      activePoolCount += 1;
      for (const side of ["pool1", "pool2"] as const) {
        const leg = p[side];
        if (!leg || typeof leg.quantity !== "string" || typeof leg.contract !== "string") continue;
        const parsed = parseAssetQuantity(leg.quantity);
        if (!parsed) continue;
        if (parsed.raw < minReserveRaw) continue;
        tokens.add(tokenKey(leg.contract, parsed.symbol, parsed.precision));
      }
    }
    if (!res?.more || !res?.next_key) break;
    lowerBound = String(res.next_key);
  }
  return { tokens, source: `${swapContract}.pools@${endpointUrl}`, observedAt: new Date().toISOString(), poolCount, activePoolCount };
}

/**
 * Union liquidity across multiple AMM/DEX pool contracts. Each contract is queried
 * independently; a contract that fails to load is SKIPPED (its tokens remain "unknown"),
 * never treated as "no liquidity". Returns the union plus which sources succeeded/failed,
 * so a partial failure downgrades to "liquidity unknown" for the missing venue only.
 */
export async function fetchLiquidTokensMulti(
  endpointUrl: string,
  contracts: string[],
  minReserveRaw: bigint = 1n,
  timeoutMs = 15000,
): Promise<LiquiditySnapshot & { sourcesOk: string[]; sourcesFailed: string[] }> {
  const tokens = new Set<string>();
  const sourcesOk: string[] = [];
  const sourcesFailed: string[] = [];
  let poolCount = 0;
  let activePoolCount = 0;
  for (const c of contracts) {
    try {
      const snap = await fetchLiquidTokens(endpointUrl, c, minReserveRaw, timeoutMs);
      for (const t of snap.tokens) tokens.add(t);
      poolCount += snap.poolCount;
      activePoolCount += snap.activePoolCount;
      sourcesOk.push(c);
    } catch {
      sourcesFailed.push(c); // liquidity for this venue is UNKNOWN, not "none"
    }
  }
  return {
    tokens,
    source: `pools@${endpointUrl}[${sourcesOk.join(",") || "none"}]`,
    observedAt: new Date().toISOString(),
    poolCount,
    activePoolCount,
    sourcesOk,
    sourcesFailed,
  };
}
