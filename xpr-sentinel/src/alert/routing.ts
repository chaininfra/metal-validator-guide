/**
 * Evidence-aware Telegram routing policy (versioned, reason-coded).
 *
 * We ALWAYS ingest and persist every detection. This policy governs ONLY whether a
 * detection is delivered to Telegram *immediately*. Suppressed detections are persisted
 * and remain fully auditable; an optional digest (disabled by default) can batch them.
 *
 * Confidence alone never sets severity or delivery — evidence strength, category and
 * potential impact do. Every decision returns a stable reason code and the policy version
 * so suppressions/downgrades are observable, reversible and testable.
 */

export const ROUTING_POLICY_VERSION = "2026-09-14.1";

export interface RoutingResult {
  deliverNow: boolean;
  reasonCode: string;
  policyVersion: string;
}

export interface ProtocolRoutingInput {
  category: "protocol";
  severity: string;
  /** hard protocol invariant fired (accounting divergence, pool drain, negative/non-positive, probe-to-drain, withdraw-without-deposit). */
  hasProtocolInvariant: boolean;
  /** account/governance security event (setcode/setabi, permission/key change, blocklist bypass, msig/producer governance). */
  isAccountOrGovernanceSecurity: boolean;
  /** distinct independent scoring/rule signals contributing. */
  independentSignalCount: number;
  /** MEDIUM protocol event judged actionable (invariant/governance touched). */
  actionable: boolean;
}

export interface ScamRoutingInput {
  category: "scam";
  severity: string;
  knownMaliciousDomain: boolean;
  deceptiveUrl: boolean;
  impersonation: boolean;
  credentialOrWalletRequest: boolean;
  coordinatedDistribution: boolean;
  recipientThresholdMet: boolean;
  materialValueMismatch: boolean;
  independentSignalCount: number;
}

export type RoutingInput = ProtocolRoutingInput | ScamRoutingInput;

export function decideDelivery(input: RoutingInput): RoutingResult {
  const v = ROUTING_POLICY_VERSION;
  const R = (deliverNow: boolean, reasonCode: string): RoutingResult => ({ deliverNow, reasonCode, policyVersion: v });

  // CRITICAL always delivers immediately (both categories).
  if (input.severity === "CRITICAL") return R(true, "critical_immediate");

  if (input.category === "protocol") {
    if (input.severity === "HIGH") {
      if (input.hasProtocolInvariant || input.isAccountOrGovernanceSecurity || input.independentSignalCount >= 2) {
        return R(true, "high_protocol_supported");
      }
      return R(false, "high_protocol_unsupported");
    }
    if (input.severity === "MEDIUM") {
      if ((input.isAccountOrGovernanceSecurity || input.hasProtocolInvariant) && input.actionable) {
        return R(true, "medium_protocol_actionable");
      }
      return R(false, "medium_protocol_not_actionable");
    }
    return R(false, "protocol_informational");
  }

  // scam / token category
  const hardPhishing = input.knownMaliciousDomain || input.credentialOrWalletRequest || input.impersonation;
  if (input.severity === "HIGH") {
    if (hardPhishing || input.independentSignalCount >= 2) return R(true, "high_scam_supported");
    return R(false, "high_scam_insufficient_signals");
  }
  if (input.severity === "MEDIUM") {
    const realEvidence =
      hardPhishing ||
      input.deceptiveUrl ||
      input.coordinatedDistribution ||
      input.recipientThresholdMet ||
      input.materialValueMismatch;
    if (realEvidence) return R(true, "medium_scam_evidence");
    return R(false, "medium_scam_no_evidence");
  }
  return R(false, "scam_low_or_insufficient");
}

/** Protocol rules that assert a hard invariant / impossible state (never suppressed by trusted context). */
export const INVARIANT_RULE_IDS = new Set(["XPR-001", "XPR-002", "XPR-003", "XPR-004", "XPR-005", "XPR-008"]);
/** Protocol rules that are account/governance/permission/contract-code security events. */
export const GOVERNANCE_RULE_IDS = new Set(["XPR-010", "XPR-011"]);
