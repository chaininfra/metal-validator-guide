import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";
import { tokenKey } from "../state";
import { abs } from "../../util/asset";

/**
 * XPR-008 — Probe-to-drain escalation. CRITICAL.
 * A successful small abnormal transaction (e.g. the −1/+1 XPR probe) followed by
 * the SAME primitive at a substantially larger amount (default >= 100x).
 * Correlates the probe and the large drain into one incident.
 */
export function xpr008(ctx: RuleContext): RuleHit[] {
  const { event: e, state, config } = ctx;
  if (e.contract !== "proton.swaps" || e.action !== "withdraw" || !e.asset) return [];
  if (e.asset.rawAmount <= 0n) return [];
  const account = e.authorization[0]?.actor ?? "unknown";
  const tk = tokenKey(e.asset.tokenContract, e.asset.symbol, e.asset.precision);

  const windowMs = config.detection.windows.probeEscalationWindowSec * 1000;
  const recent = state
    .recentWithdrawsFor(account, e.contract, tk)
    .filter((r) => r.tMs >= ctx.nowMs - windowMs && r.rawAmount > 0n && r.event.globalSequence !== e.globalSequence);

  const big = abs(e.asset.rawAmount);
  const factor = BigInt(Math.floor(config.detection.probeEscalationFactor));
  const probe = recent.find((r) => r.rawAmount > 0n && big >= r.rawAmount * factor);
  if (!probe) return [];

  return [
    {
      ruleId: "XPR-008",
      title: "Probe-to-drain escalation",
      severity: "CRITICAL",
      scoreKey: "probeToDrain",
      detail: `Small successful primitive ${probe.event.asset?.formatted} escalated to ${e.asset.formatted} (>= ${config.detection.probeEscalationFactor}x) on ${e.contract}::withdraw for ${account}. Probe and drain correlated.`,
      evidenceSeqs: [probe.event.globalSequence.toString(), e.globalSequence.toString()],
      account,
      protocol: e.contract,
      data: {
        probeSeq: probe.event.globalSequence.toString(),
        probeQty: probe.event.asset?.formatted,
        drainSeq: e.globalSequence.toString(),
        drainQty: e.asset.formatted,
      },
    },
  ];
}
