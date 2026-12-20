import type { Asset } from "../types/events";

/**
 * Parse an Antelope asset string like "-1526084924.3129 XPR" or "0.28420309 XBTC"
 * into a signed bigint base-unit representation. Precision is derived from the
 * number of fractional digits. Sign is preserved exactly.
 *
 * Also accepts integer-only quantities like "-10000 XPR" (precision 0).
 *
 * @param tokenContract the contract account holding the token (e.g. "eosio.token")
 */
export function parseAsset(quantity: string, tokenContract: string): Asset {
  const trimmed = quantity.trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?\s+([A-Z]{1,7})$/.exec(trimmed);
  if (!m) {
    throw new Error(`Unparseable asset quantity: ${JSON.stringify(quantity)}`);
  }
  const sign = m[1] === "-" ? -1n : 1n;
  const intPart = m[2] as string;
  const fracPart = m[3] ?? "";
  const symbol = m[4] as string;
  const precision = fracPart.length;
  const digits = intPart + fracPart; // concatenated integer of magnitude
  const magnitude = BigInt(digits);
  const rawAmount = sign * magnitude;
  return {
    rawAmount,
    precision,
    symbol,
    tokenContract,
    formatted: formatAsset(rawAmount, precision, symbol),
  };
}

/** Format a signed base-unit bigint back into a canonical asset string. */
export function formatAsset(rawAmount: bigint, precision: number, symbol: string): string {
  const neg = rawAmount < 0n;
  const mag = neg ? -rawAmount : rawAmount;
  let s: string;
  if (precision === 0) {
    s = mag.toString();
  } else {
    const str = mag.toString().padStart(precision + 1, "0");
    const cut = str.length - precision;
    s = `${str.slice(0, cut)}.${str.slice(cut)}`;
  }
  return `${neg ? "-" : ""}${s} ${symbol}`;
}

/**
 * Extract symbol precision + code from an Antelope "extended symbol" style
 * "4,XPR" (precision,code). Returns [precision, code].
 */
export function parseSymbolSpec(sym: string): { precision: number; code: string } {
  const m = /^(\d+),([A-Z]{1,7})$/.exec(sym.trim());
  if (!m) throw new Error(`Unparseable symbol spec: ${JSON.stringify(sym)}`);
  return { precision: Number(m[1]), code: m[2] as string };
}

/** True if the asset moves a strictly-positive amount. */
export function isPositive(a: Asset): boolean {
  return a.rawAmount > 0n;
}

/** True if the asset amount is zero or negative (non-positive). */
export function isNonPositive(a: Asset): boolean {
  return a.rawAmount <= 0n;
}

/** Absolute value of a bigint (helper; never used to hide the sign in events). */
export function abs(n: bigint): bigint {
  return n < 0n ? -n : n;
}
