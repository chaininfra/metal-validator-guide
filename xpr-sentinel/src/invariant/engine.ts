import type { Config } from "../config";
import type { RuleHit } from "../types/incidents";
import { formatAsset } from "../util/asset";
import type { ReserveEntry } from "./adapters/swaps";

export interface BalanceEntry {
  tokenContract: string;
  symbol: string;
  precision: number;
  rawAmount: bigint;
}

export interface DivergenceResult {
  hits: RuleHit[];
  divergences: Array<{
    token: string;
    reported: string;
    actual: string;
    shortfallBaseUnits: string;
    shortfallPct: number | null;
  }>;
}

/**
 * XPR-004 — Contract accounting divergence. CRITICAL.
 * Invariant: reported protocol reserve <= actual contract token balance + tolerance.
 * Alerts on negative solvency margin (reported > actual beyond tolerance).
 *
 * Operates on snapshots (periodic in live mode; single-shot in replay). Because
 * historical on-chain balance snapshots may be unavailable, callers must state
 * the provenance of `actual` (live balance read vs derived from action stream).
 */
export function checkAccounting(
  protocol: string,
  reported: Map<string, ReserveEntry>,
  actual: Map<string, BalanceEntry>,
  cfg: Config,
  actualProvenance: string,
): DivergenceResult {
  const tolPct = cfg.detection.accounting.tolerancePct;
  const tolAbs = BigInt(cfg.detection.accounting.toleranceAbsoluteBaseUnits || "0");
  const hits: RuleHit[] = [];
  const divergences: DivergenceResult["divergences"] = [];

  for (const [key, rep] of reported) {
    const act = actual.get(key);
    const actualRaw = act?.rawAmount ?? 0n;
    // solvency margin = actual - reported ; negative => insolvent
    const margin = actualRaw - rep.rawAmount;
    const tolFromPct = (rep.rawAmount * BigInt(Math.round(tolPct * 100))) / 10000n;
    const tolerance = tolFromPct > tolAbs ? tolFromPct : tolAbs;
    if (margin < -tolerance) {
      const shortfall = -margin;
      const pct = rep.rawAmount > 0n ? Number((shortfall * 1000000n) / rep.rawAmount) / 10000 : null;
      divergences.push({
        token: key,
        reported: formatAsset(rep.rawAmount, rep.precision, rep.symbol),
        actual: formatAsset(actualRaw, rep.precision, rep.symbol),
        shortfallBaseUnits: shortfall.toString(),
        shortfallPct: pct,
      });
      hits.push({
        ruleId: "XPR-004",
        title: "Contract accounting divergence",
        severity: "CRITICAL",
        scoreKey: "accountingDivergence",
        detail: `${protocol} reports reserve ${formatAsset(rep.rawAmount, rep.precision, rep.symbol)} but actual contract balance is ${formatAsset(actualRaw, rep.precision, rep.symbol)} (shortfall ${shortfall.toString()} base units${pct !== null ? `, ${pct.toFixed(2)}%` : ""}). Solvency margin negative. Actual provenance: ${actualProvenance}.`,
        evidenceSeqs: [],
        account: protocol,
        protocol,
        data: { token: key, reported: rep.rawAmount.toString(), actual: actualRaw.toString(), provenance: actualProvenance },
      });
    }
  }
  return { hits, divergences };
}
