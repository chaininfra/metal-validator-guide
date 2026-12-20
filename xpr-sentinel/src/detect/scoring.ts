import type { Config } from "../config";
import type { RuleHit, Severity } from "../types/incidents";

/** Compute incident score from the DISTINCT scoring signals present in its hits. */
export function computeScore(hits: RuleHit[], cfg: Config): { score: number; breakdown: Record<string, number> } {
  const weights = cfg.scoring.weights as unknown as Record<string, number>;
  const seen = new Set<string>();
  const breakdown: Record<string, number> = {};
  let score = 0;
  for (const h of hits) {
    if (!h.scoreKey) continue;
    if (seen.has(h.scoreKey)) continue;
    seen.add(h.scoreKey);
    const w = weights[h.scoreKey] ?? 0;
    breakdown[h.scoreKey] = w;
    score += w;
  }
  return { score, breakdown };
}

export function severityForScore(score: number, cfg: Config): Severity {
  const t = cfg.scoring.thresholds;
  if (score >= t.critical) return "CRITICAL";
  if (score >= t.high) return "HIGH";
  if (score >= t.medium) return "MEDIUM";
  return "INFORMATIONAL";
}

/** Highest severity among a set of hits (used to reflect an individual rule firing). */
export function maxHitSeverity(hits: RuleHit[]): Severity {
  const order: Severity[] = ["INFORMATIONAL", "MEDIUM", "HIGH", "CRITICAL"];
  let best = 0;
  for (const h of hits) best = Math.max(best, order.indexOf(h.severity));
  return order[best] ?? "INFORMATIONAL";
}
