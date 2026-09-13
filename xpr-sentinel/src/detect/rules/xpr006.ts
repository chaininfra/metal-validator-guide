import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";
import { tokenKey } from "../state";

/**
 * XPR-006 — Multi-asset drain. HIGH.
 * One account withdraws >= N (default 3) distinct assets from the same protocol
 * within the multi-asset window.
 */
export function xpr006(ctx: RuleContext): RuleHit[] {
  const { event: e, state, config } = ctx;
  if (e.contract !== "proton.swaps" || e.action !== "withdraw" || !e.asset) return [];
  if (e.asset.rawAmount <= 0n) return [];
  const account = e.authorization[0]?.actor ?? "unknown";
  const tk = tokenKey(e.asset.tokenContract, e.asset.symbol, e.asset.precision);
  void tk;

  const distinct = state.recentWithdrawTokenKeys(
    account,
    e.contract,
    config.detection.windows.multiAssetWindowSec,
    ctx.nowMs,
  );
  if (distinct.size < config.detection.multiAssetMinDistinct) return [];

  return [
    {
      ruleId: "XPR-006",
      title: "Multi-asset drain",
      severity: "HIGH",
      scoreKey: "multiAsset",
      detail: `${account} withdrew ${distinct.size} distinct assets from ${e.contract} within ${config.detection.windows.multiAssetWindowSec}s: ${[...distinct].map((k) => k.split(":")[1]).join(", ")}.`,
      evidenceSeqs: [e.globalSequence.toString()],
      account,
      protocol: e.contract,
      data: { distinctAssets: distinct.size, symbols: [...distinct].map((k) => k.split(":")[1]) },
    },
  ];
}
