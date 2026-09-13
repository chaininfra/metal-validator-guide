import { parseAsset } from "../../util/asset";
import type { ReserveProvider } from "../../detect/state";

export interface ReserveEntry {
  tokenContract: string;
  symbol: string;
  precision: number;
  rawAmount: bigint;
}

interface PoolRow {
  pool1: { quantity: string; contract: string };
  pool2: { quantity: string; contract: string };
}

/**
 * Aggregate reported reserves from the proton.swaps `pools` table by summing
 * both sides across all pools per (tokenContract, symbol). This is the
 * protocol's REPORTED reserve. Document limitation: at incident time this is a
 * snapshot; historical per-block snapshots may be unavailable.
 */
export function aggregatePoolReserves(rows: PoolRow[]): Map<string, ReserveEntry> {
  const map = new Map<string, ReserveEntry>();
  const add = (side: { quantity: string; contract: string }) => {
    const a = parseAsset(side.quantity, side.contract);
    const key = `${a.tokenContract}:${a.symbol}`;
    const cur = map.get(key);
    if (cur) cur.rawAmount += a.rawAmount;
    else map.set(key, { tokenContract: a.tokenContract, symbol: a.symbol, precision: a.precision, rawAmount: a.rawAmount });
  };
  for (const r of rows) {
    if (r.pool1?.quantity) add(r.pool1);
    if (r.pool2?.quantity) add(r.pool2);
  }
  return map;
}

/** Build a ReserveProvider for a protocol from an aggregated reserve map. */
export function reserveProviderFrom(protocol: string, reserves: Map<string, ReserveEntry>): ReserveProvider {
  return {
    getReserveBaseUnits(p: string, tokenContract: string, symbol: string): bigint | undefined {
      if (p !== protocol) return undefined;
      return reserves.get(`${tokenContract}:${symbol}`)?.rawAmount;
    },
  };
}
