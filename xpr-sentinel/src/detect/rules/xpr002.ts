import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";
import { tokenKey } from "../state";

/**
 * XPR-002 — Negative/positive withdrawal pair. CRITICAL.
 * Same account, contract, tokenContract, symbol and precision submit a negative
 * withdrawal followed by an equal positive withdrawal, within a short window
 * (in the same tx or across the configured pairWindow).
 */
export function xpr002(ctx: RuleContext): RuleHit[] {
  const { event: e, state, config } = ctx;
  const actions = config.detection.nonPositiveActions[e.contract];
  const isWithdrawLike = e.contract === "proton.swaps" && e.action === "withdraw";
  if (!isWithdrawLike || !e.asset) return [];
  void actions;

  const account = e.authorization[0]?.actor ?? e.from ?? "unknown";
  const tk = tokenKey(e.asset.tokenContract, e.asset.symbol, e.asset.precision);

  // Only evaluate when we observe the POSITIVE leg; look back for a matching negative.
  if (e.asset.rawAmount <= 0n) return [];

  const windowMs = config.detection.windows.pairWindowSec * 1000;
  const recent = state.recentWithdrawsFor(account, e.contract, tk);
  const match = recent.find(
    (r) => r.rawAmount === -e.asset!.rawAmount && r.tMs >= ctx.nowMs - windowMs,
  );
  if (!match) return [];

  return [
    {
      ruleId: "XPR-002",
      title: "Negative/positive withdrawal pair",
      severity: "CRITICAL",
      scoreKey: "negPosPair",
      detail: `Matched negative withdrawal ${match.event.asset?.formatted} followed by equal positive withdrawal ${e.asset.formatted} on ${e.contract} for ${account} (token ${tk}). Signature of the negative-quantity balance-conjuring exploit.`,
      evidenceSeqs: [match.event.globalSequence.toString(), e.globalSequence.toString()],
      account,
      protocol: e.contract,
      data: {
        negativeSeq: match.event.globalSequence.toString(),
        positiveSeq: e.globalSequence.toString(),
        symbol: e.asset.symbol,
        tokenContract: e.asset.tokenContract,
        magnitude: e.asset.rawAmount.toString(),
      },
    },
  ];
}
