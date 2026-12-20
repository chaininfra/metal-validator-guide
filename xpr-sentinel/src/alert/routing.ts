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

export const ROUTING_POLICY_VERSION = "2026-09-14.2";

import type { ServiceScope } from "./scope";

export interface RoutingResult {
  deliverNow: boolean;
  reasonCode: string;
  policyVersion: string;
}

/** Scope + cross-scope context: separates operational responsibility from technical severity. */
export interface ScopeContext {
  scope?: ServiceScope;
  /** downstream of a core exploit cluster, threatens core contracts, or is a linked suspicious flow. */
  crossScopeEscalation?: boolean;
  /** network-wide / systemic invariant, consensus, governance or shared-infrastructure impact. */
  systemicImpact?: boolean;
  /** abnormal flow crossing a separately configured material-impact threshold. */
  materialImpact?: boolean;
}

export interface ProtocolRoutingInput extends ScopeContext {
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

export interface ScamRoutingInput extends ScopeContext {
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

/** A genuine phishing/counterfeit campaign that targets users — pages even for a third-party token. */
function scamGenuinePhishing(i: ScamRoutingInput): boolean {
  return i.knownMaliciousDomain || i.impersonation || i.credentialOrWalletRequest || i.deceptiveUrl || i.materialValueMismatch;
}

/**
 * Scope-aware delivery decision. Technical severity + evidence produce a BASE decision; the
 * service scope then decides whether the Metallicus-focused channel is actually paged.
 */
export function decideDelivery(input: RoutingInput): RoutingResult {
  const v = ROUTING_POLICY_VERSION;
  const R = (deliverNow: boolean, reasonCode: string): RoutingResult => ({ deliverNow, reasonCode, policyVersion: v });

  // Cross-scope / core-threat ALWAYS pages, regardless of where the activity originates
  // (e.g. stolen funds from a core exploit routed through a third-party DEX).
  if (input.crossScopeEscalation) return R(true, "cross_scope_core_impact");

  const base = baseDecision(input);
  // Absent scope means "not classified as third-party" → apply the full core policy (monitored
  // protocol contracts are all core; only explicitly third-party/general scope is down-routed).
  const scope: ServiceScope = input.scope ?? "core_metallicus";

  // Both core scopes (network + Metallicus-operated) get the full immediate-paging policy.
  if (scope === "core_network" || scope === "core_metallicus") return base;

  if (!base.deliverNow) return base; // already persist-only under the base policy

  // The base policy wanted to page, but this is NOT core infra. Only page when it is
  // core-relevant: systemic/material impact, or (for scam) a genuine user-targeted phishing
  // campaign. Otherwise persist for analysis/digest without paging the core channel.
  const coreRelevant = input.systemicImpact || input.materialImpact ||
    (input.category === "scam" && scamGenuinePhishing(input));
  if (coreRelevant) return R(true, `${base.reasonCode}+scope_${scope}`);
  return R(false, scope === "ecosystem_third_party" ? "third_party_non_core_activity" : "non_core_non_systemic");
}

/** Evidence + severity base decision (scope-independent). */
function baseDecision(input: RoutingInput): RoutingResult {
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
