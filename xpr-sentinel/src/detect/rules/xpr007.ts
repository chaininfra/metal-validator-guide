import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";

/**
 * XPR-007 — Fresh-account protocol abuse. HIGH (never CRITICAL on freshness alone).
 * Scores an account on freshness + behavioral signals. Emits at most a HIGH hit
 * carrying the freshAccount score signal; freshness alone contributes only +20
 * and cannot by itself reach the critical threshold.
 */
export function xpr007(ctx: RuleContext): RuleHit[] {
  const { event: e, state, config } = ctx;
  const account = e.authorization[0]?.actor;
  if (!account || account === "unknown") return [];
  // only consider financial actors interacting with monitored protocols
  if (!config.monitoredContracts.includes(e.contract)) return [];

  const a = state.accounts.get(account);
  if (!a || a.createdAt === undefined) return [];
  const ageSec = (ctx.nowMs - a.createdAt) / 1000;
  const fresh = ageSec >= 0 && ageSec <= config.detection.freshAccountMaxAgeSec;
  if (!fresh) return [];

  const signals: string[] = ["created<=24h"];
  if (!state.hasDeposit(account, "proton.swaps")) signals.push("no-swaps-deposit-history");
  if (a.actionCount <= 8) signals.push("minimal-prior-activity");

  const hits: RuleHit[] = [
    {
      ruleId: "XPR-007",
      title: "Fresh-account protocol abuse (behavioral)",
      severity: "HIGH",
      scoreKey: "freshAccount",
      detail: `Account ${account} is fresh (age ${Math.round(ageSec)}s <= ${config.detection.freshAccountMaxAgeSec}s) and interacting with ${e.contract}. Signals: ${signals.join(", ")}. Freshness alone is not sufficient for CRITICAL.`,
      evidenceSeqs: [e.globalSequence.toString()],
      account,
      protocol: e.contract,
      data: { ageSec: Math.round(ageSec), signals },
    },
  ];

  // Immediate exchange-style transfer: fresh/flagged account sending an outbound
  // transfer whose memo is a bare numeric string (a deposit-tag pattern). This is
  // a behavioral signal ONLY — it is NOT proof the recipient is an exchange.
  if (
    e.action === "transfer" &&
    e.from === account &&
    e.asset &&
    e.asset.rawAmount > 0n &&
    typeof e.memo === "string" &&
    /^\d{5,}$/.test(e.memo.trim())
  ) {
    hits.push({
      ruleId: "XPR-007",
      title: "Immediate exchange-style transfer (behavioral)",
      severity: "HIGH",
      scoreKey: "immediateExchangeTransfer",
      detail: `Fresh account ${account} sent ${e.asset.formatted} to ${e.to ?? "?"} with a bare-numeric memo "${e.memo.trim()}" (deposit-tag pattern). Behavioral signal only; NOT proof the destination is an exchange.`,
      evidenceSeqs: [e.globalSequence.toString()],
      account,
      protocol: e.contract,
      data: { to: e.to, memo: e.memo.trim(), note: "deposit-tag-pattern-not-attribution" },
    });
  }
  return hits;
}
