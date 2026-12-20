import type { Config } from "../config";
import { normalizeUnicode } from "./text";

export interface TrustedToken {
  contract: string;
  symbol: string;
  precision: number;
  /**
   * On-chain issuer (from get_currency_stats) recorded as part of the verified
   * identity. On Antelope a symbol lives under a *contract* namespace, so the
   * (contract, symbol, precision) tuple is the authoritative identity and is what
   * matching uses — a counterfeit token sharing the symbol necessarily lives under
   * a different contract and is therefore NOT trusted. `issuer` documents the
   * verification and can be cross-checked by an on-chain identity probe.
   */
  issuer?: string;
  project: string;
}

export type SymbolStatus = "TRUSTED" | "COUNTERFEIT_SYMBOL" | "LOOKALIKE_SYMBOL" | "UNKNOWN";

export interface SymbolClassification {
  status: SymbolStatus;
  claimedSymbol: string;
  observedContract: string;
  observedPrecision: number;
  trustedContract?: string;
  trustedPrecision?: number;
  reasons: string[];
}

/** ASCII-fold a symbol and strip invisible chars to expose homoglyph/whitespace tricks. */
function canonicalSymbol(sym: string): string {
  return normalizeUnicode(sym).replace(/\s+/g, "").toUpperCase();
}

export class TrustedRegistry {
  private byKey = new Map<string, TrustedToken>(); // contract|SYMBOL|precision
  private bySymbol = new Map<string, TrustedToken[]>(); // canonical symbol -> trusted tokens

  constructor(trusted: TrustedToken[]) {
    for (const t of trusted) {
      this.byKey.set(`${t.contract}|${t.symbol}|${t.precision}`, t);
      const cs = canonicalSymbol(t.symbol);
      const arr = this.bySymbol.get(cs) ?? [];
      arr.push(t);
      this.bySymbol.set(cs, arr);
    }
  }

  static fromConfig(cfg: Config): TrustedRegistry {
    return new TrustedRegistry(cfg.scam.trustedTokens);
  }

  isTrusted(contract: string, symbol: string, precision: number): boolean {
    return this.byKey.has(`${contract}|${symbol}|${precision}`);
  }

  /**
   * Classify a (contract, symbol, precision) tuple against the trusted registry.
   * A symbol ALONE never establishes identity — contract + precision must match.
   */
  classify(contract: string, symbol: string, precision: number): SymbolClassification {
    const reasons: string[] = [];
    const exact = this.byKey.get(`${contract}|${symbol}|${precision}`);
    if (exact) {
      return { status: "TRUSTED", claimedSymbol: symbol, observedContract: contract, observedPrecision: precision, trustedContract: exact.contract, trustedPrecision: exact.precision, reasons: ["exact contract+symbol+precision match"] };
    }

    const cs = canonicalSymbol(symbol);
    // invisible/whitespace/homoglyph manipulation in the symbol itself
    if (cs !== symbol.toUpperCase()) reasons.push("symbol contains invisible/confusable/whitespace characters");
    if (/[^\x00-\x7f]/.test(symbol)) reasons.push("symbol contains non-ASCII homoglyph");

    // exact canonical symbol matches a trusted symbol but from the wrong contract/precision
    const trustedSameSymbol = this.bySymbol.get(cs);
    if (trustedSameSymbol && trustedSameSymbol.length > 0) {
      const t = trustedSameSymbol[0] as TrustedToken;
      const wrongContract = !trustedSameSymbol.some((x) => x.contract === contract);
      const wrongPrecision = !trustedSameSymbol.some((x) => x.precision === precision);
      if (wrongContract) reasons.push(`symbol ${symbol} impersonates trusted ${t.symbol}@${t.contract} but from contract ${contract}`);
      if (wrongPrecision) reasons.push(`precision ${precision} != trusted precision ${t.precision}`);
      return {
        status: "COUNTERFEIT_SYMBOL",
        claimedSymbol: symbol,
        observedContract: contract,
        observedPrecision: precision,
        trustedContract: t.contract,
        trustedPrecision: t.precision,
        reasons,
      };
    }

    // lookalike: canonical symbol contains or is contained by a trusted symbol
    for (const [tsym, arr] of this.bySymbol) {
      if (tsym === cs) continue;
      if ((cs.includes(tsym) && tsym.length >= 3) || (tsym.includes(cs) && cs.length >= 3)) {
        const t = arr[0] as TrustedToken;
        reasons.push(`symbol ${symbol} visually resembles trusted ${t.symbol}@${t.contract}`);
        return { status: "LOOKALIKE_SYMBOL", claimedSymbol: symbol, observedContract: contract, observedPrecision: precision, trustedContract: t.contract, trustedPrecision: t.precision, reasons };
      }
    }

    if (reasons.length === 0) reasons.push("symbol not in trusted registry");
    return { status: "UNKNOWN", claimedSymbol: symbol, observedContract: contract, observedPrecision: precision, reasons };
  }
}
