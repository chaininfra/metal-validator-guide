import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";

/**
 * XPR-003 — Withdrawal without funded balance. CRITICAL.
 * A recipient receives protocol withdrawals while no corresponding deposits or
 * legitimate credits are visible within retained history.
 *
 * We fire on the actual inline payout transfer FROM a monitored protocol TO an
 * account, when that account has no observed deposit into that protocol.
 * NOTE: this is "no deposit observed within retained history", NOT proven zero.
 */
export function xpr003(ctx: RuleContext): RuleHit[] {
  const { event: e, state } = ctx;
  // Payout transfer from a monitored AMM/protocol to a user.
  if (e.action !== "transfer" || !e.asset || !e.to || !e.from) return [];
  const protocol = e.from;
  const isProtocolSource = protocol === "proton.swaps";
  if (!isProtocolSource) return [];
  if (e.asset.rawAmount <= 0n) return [];
  // ignore protocol-internal moves
  if (e.to === protocol) return [];

  if (state.hasDeposit(e.to, protocol)) return [];

  return [
    {
      ruleId: "XPR-003",
      title: "Withdrawal without funded balance",
      severity: "CRITICAL",
      scoreKey: "withdrawalWithoutDeposit",
      detail: `${e.to} received ${e.asset.formatted} from ${protocol} but NO deposit into ${protocol} was observed within retained history (not a proof of zero balance). Possible balance conjured by an accounting bug.`,
      evidenceSeqs: [e.globalSequence.toString()],
      account: e.to,
      protocol,
      data: { received: e.asset.formatted, from: protocol, note: "no-deposit-observed" },
    },
  ];
}
