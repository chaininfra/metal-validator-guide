import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";

/**
 * XPR-010 — Blocklisted account still moving funds. CRITICAL.
 * A blocklisted account continues to authorize asset transfers. Verifies the
 * blocklist is NOT effectively enforced by observing behavior post-blocklisting.
 */
export function xpr010(ctx: RuleContext): RuleHit[] {
  const { event: e, state } = ctx;
  if (e.action !== "transfer" || !e.asset) return [];
  const actor = e.authorization[0]?.actor ?? e.from;
  if (!actor) return [];
  if (!state.blocklisted.has(actor)) return [];
  // must be the actor SENDING funds (authorizing an outbound transfer)
  if (e.from !== actor) return [];
  if (e.asset.rawAmount <= 0n) return [];

  const addedMs = state.blocklistAddedAtMs.get(actor);
  if (addedMs !== undefined && ctx.nowMs < addedMs) return []; // transfer before listing

  return [
    {
      ruleId: "XPR-010",
      title: "Blocklisted account still moving funds",
      severity: "CRITICAL",
      scoreKey: "blocklistedStillMoving",
      detail: `Blocklisted account ${actor} authorized an outbound transfer of ${e.asset.formatted} to ${e.to ?? "?"} AFTER being blocklisted. Blocklist appears NOT enforced at the token layer.`,
      evidenceSeqs: [e.globalSequence.toString()],
      account: actor,
      protocol: e.contract,
      data: { to: e.to, quantity: e.asset.formatted, blocklistedAtMs: addedMs ?? null },
    },
  ];
}
