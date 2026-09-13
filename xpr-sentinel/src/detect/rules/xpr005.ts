import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";
import { tokenKey } from "../state";

/**
 * XPR-005 — Rapid pool drain. CRITICAL.
 * >1% of a monitored asset reserve exits in 1 minute, or >5% in 5 minutes,
 * or an absolute configurable token threshold is exceeded.
 *
 * Token-unit detection works without price feeds. Reserve baseline comes from
 * the ReserveProvider (live pools table / seeded fixture). If reserve is
 * unknown, only the absolute-threshold path can fire, and the alert says so.
 */
export function xpr005(ctx: RuleContext): RuleHit[] {
  const { event: e, state, config } = ctx;
  if (e.action !== "transfer" || !e.asset || !e.from) return [];
  const protocol = e.from;
  if (protocol !== "proton.swaps" && protocol !== "lending.loan") return [];
  if (e.asset.rawAmount <= 0n) return [];
  if (e.to === protocol) return [];

  const tk = tokenKey(e.asset.tokenContract, e.asset.symbol, e.asset.precision);
  state.recordOutflow(protocol, tk, e.asset.rawAmount, ctx.nowMs);

  const oneMin = state.outflowWithin(protocol, tk, 60_000, ctx.nowMs);
  const fiveMin = state.outflowWithin(protocol, tk, 300_000, ctx.nowMs);
  const reserve = state.getReserve(protocol, e.asset.tokenContract, e.asset.symbol);
  const absCfg = config.detection.poolDrain.absoluteUnitThresholds[e.asset.symbol];
  const absLimit = absCfg ? BigInt(absCfg) : undefined;

  const hits: RuleHit[] = [];
  if (reserve && reserve > 0n) {
    const pctOneMin = pct(oneMin, reserve);
    const pctFiveMin = pct(fiveMin, reserve);
    if (pctOneMin >= config.detection.poolDrain.pctOneMin) {
      hits.push(mk(e, protocol, `${pctOneMin.toFixed(2)}% of ${e.asset.symbol} reserve left ${protocol} within 1 minute (${oneMin.toString()} / ${reserve.toString()} base units).`, { window: "1m", pct: pctOneMin, outflow: oneMin.toString(), reserve: reserve.toString() }));
    } else if (pctFiveMin >= config.detection.poolDrain.pctFiveMin) {
      hits.push(mk(e, protocol, `${pctFiveMin.toFixed(2)}% of ${e.asset.symbol} reserve left ${protocol} within 5 minutes.`, { window: "5m", pct: pctFiveMin, outflow: fiveMin.toString(), reserve: reserve.toString() }));
    }
  } else if (absLimit && oneMin >= absLimit) {
    hits.push(mk(e, protocol, `${e.asset.symbol} outflow ${oneMin.toString()} base units exceeded absolute threshold ${absLimit.toString()} (reserve baseline unknown; percentage not computed).`, { window: "1m", outflow: oneMin.toString(), reserveKnown: false }));
  }
  return hits;
}

function mk(e: RuleContext["event"], protocol: string, detail: string, data: Record<string, unknown>): RuleHit {
  return {
    ruleId: "XPR-005",
    title: "Rapid pool drain",
    severity: "CRITICAL",
    scoreKey: "poolDrainOneMin",
    detail,
    evidenceSeqs: [e.globalSequence.toString()],
    account: e.to ?? "unknown",
    protocol,
    data,
  };
}

function pct(part: bigint, whole: bigint): number {
  const scaled = (part * 1000000n) / whole;
  return Number(scaled) / 10000;
}
