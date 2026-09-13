import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";

/**
 * XPR-009 — Stolen-fund lending correlation. HIGH.
 * Assets recently received from a critically-flagged protocol incident are
 * supplied as collateral / followed by a borrow. Describes lending.loan as
 * DOWNSTREAM activity unless independent evidence shows a lending vulnerability.
 */
export function xpr009(ctx: RuleContext): RuleHit[] {
  const { event: e, state, config } = ctx;
  if (e.contract !== "lending.loan") return [];
  const account = e.authorization[0]?.actor;
  if (!account) return [];

  // Supply is a transfer INTO lending.loan with memo "mint"; borrow is the borrow action.
  const isSupply = e.action === "transfer" && e.to === "lending.loan" && (e.memo === "mint" || true) && !!e.asset;
  const isBorrow = e.action === "borrow" && !!e.asset;
  const isEnter = e.action === "entermarkets";
  if (!isSupply && !isBorrow && !isEnter) return [];

  const a = state.accounts.get(account);
  if (!a) return [];
  const windowMs = config.detection.windows.downstreamLendingWindowSec * 1000;
  const flaggedRecv = a.received.filter((r) => r.fromFlagged && r.tMs >= ctx.nowMs - windowMs);
  if (flaggedRecv.length === 0) return [];

  const kind = isBorrow ? "borrow against" : isSupply ? "supply of" : "market entry using";
  return [
    {
      ruleId: "XPR-009",
      title: "Stolen-fund lending correlation (downstream)",
      severity: "HIGH",
      scoreKey: null,
      detail: `${account} performed ${e.contract}::${e.action} (${kind} funds) shortly after receiving assets from a critically-flagged incident (${flaggedRecv.map((r) => r.symbol).join(", ")}). Treated as DOWNSTREAM use of stolen collateral; no independent lending vulnerability asserted.`,
      evidenceSeqs: [e.globalSequence.toString()],
      account,
      protocol: e.contract,
      data: {
        downstream: true,
        upstreamSources: flaggedRecv.map((r) => ({ symbol: r.symbol, from: r.from, amount: r.rawAmount.toString() })),
      },
    },
  ];
}
