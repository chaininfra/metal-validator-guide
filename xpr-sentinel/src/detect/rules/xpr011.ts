import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";

/**
 * XPR-011 — Security-sensitive contract/permission change. HIGH.
 * Monitors setcode/setabi/updateauth/linkauth, pause/unpause, blocklist changes,
 * and multisig/recovery actions. Records old/new code hashes when available.
 *
 * Refinement to avoid onboarding noise: an updateauth on an account with NO prior
 * monitored financial activity (i.e. initial WebAuth account setup) is treated as
 * INFORMATIONAL and does not create/raise an incident. Rotations on accounts that
 * have moved funds, and all setcode/setabi/blocklist/msig actions, are HIGH.
 */
export function xpr011(ctx: RuleContext): RuleHit[] {
  const { event: e, state, config } = ctx;
  const sensitive = config.detection.securitySensitiveActions[e.contract];
  if (!sensitive || !sensitive.includes(e.action)) return [];

  const actor = e.authorization[0]?.actor ?? "unknown";

  if (e.contract === "eosio" && (e.action === "updateauth" || e.action === "linkauth" || e.action === "unlinkauth")) {
    const target = (e.data as any).account ?? actor;
    const a = state.accounts.get(target);
    const hasActivity = !!a?.hasFinancialActivity;
    if (!hasActivity) {
      // initial account setup — informational, no score/incident escalation
      return [
        {
          ruleId: "XPR-011",
          title: "Permission setup (informational)",
          severity: "INFORMATIONAL",
          scoreKey: null,
          detail: `${e.action} on ${target} with no prior financial activity (likely account setup). Recorded, not escalated.`,
          evidenceSeqs: [e.globalSequence.toString()],
          account: target,
          protocol: e.contract,
          data: { permission: (e.data as any).permission },
        },
      ];
    }
    if (a) a.permissionChangedAtMs = ctx.nowMs;
    return [
      {
        ruleId: "XPR-011",
        title: "Security-sensitive permission rotation",
        severity: "HIGH",
        scoreKey: null,
        detail: `${e.action} rotated permissions on ${target} which has prior financial activity. Possible key rotation / account takeover / recovery.`,
        evidenceSeqs: [e.globalSequence.toString()],
        account: target,
        protocol: e.contract,
        data: { permission: (e.data as any).permission },
      },
    ];
  }

  const data = e.data as any;
  const detailParts: string[] = [`${e.contract}::${e.action} authorized by ${actor}.`];
  const extra: Record<string, unknown> = {};
  if (e.action === "setcode") {
    extra.newCodeHashHint = typeof data.code === "string" ? `len:${data.code.length}` : undefined;
    detailParts.push("Contract code changed (setcode). Capture old/new code hash out-of-band.");
  }
  if (e.contract === "blocklist") {
    extra.target = data.account_name;
    detailParts.push(`Blocklist change: ${JSON.stringify(data)}.`);
  }

  return [
    {
      ruleId: "XPR-011",
      title: "Security-sensitive contract change",
      severity: "HIGH",
      scoreKey: null,
      detail: detailParts.join(" "),
      evidenceSeqs: [e.globalSequence.toString()],
      account: actor,
      protocol: e.contract,
      data: extra,
    },
  ];
}
