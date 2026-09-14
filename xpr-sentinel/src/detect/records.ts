/**
 * Adapters that turn a protocol AlertSignal or a scam Campaign into a durable,
 * append-only DetectionRecord + a routing input. Idempotency keys are
 * source-independent (derived from on-chain coordinates + decision shape), so
 * SHIP/Hyperion overlap, reconnects and restarts cannot create duplicate
 * detections or duplicate Telegram messages.
 */
import type { Config } from "../config";
import type { AlertSignal } from "./engine";
import type { DetectionRecord } from "../store/types";
import type { Campaign } from "../scam/types";
import { sha256Hex } from "../util/hash";
import {
  decideDelivery, INVARIANT_RULE_IDS, GOVERNANCE_RULE_IDS,
  type ProtocolRoutingInput, type ScamRoutingInput,
} from "../alert/routing";
import type { ServiceScopeRegistry, ServiceScope } from "../alert/scope";

/** Scope + fund-flow context supplied by the gateway so routing can separate operational
 *  responsibility (scope) from technical severity, and escalate cross-scope exploit flows. */
export interface RoutingContext {
  scope: ServiceScopeRegistry;
  /** true if the account belongs to a flagged high-confidence exploit cluster (e.g. nobreed). */
  isFlaggedCluster: (account: string | null | undefined) => boolean;
}

/** Ruleset + policy version stamped onto every detection (all rules share the ruleset version). */
export const RULESET_VERSION = "2026-09-14.1";

export function ruleVersionsFor(ruleIds: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of ruleIds) out[id] = RULESET_VERSION;
  return out;
}

function shortHash(s: string): string {
  return sha256Hex(s).slice(0, 12);
}

export interface DetectionDraft {
  record: DetectionRecord;
  deliverNow: boolean;
  reasonCode: string;
}

/** Build a protocol detection record + routing decision from an emitted AlertSignal. */
export function protocolDraft(signal: AlertSignal, _cfg: Config, ctx?: RoutingContext): DetectionDraft {
  const inc = signal.incident;
  const trig = signal.triggerEvent;
  const ruleIds = [...inc.ruleIds].sort();
  const hasInvariant = ruleIds.some((r) => INVARIANT_RULE_IDS.has(r));
  const isGovSecurity = ruleIds.some((r) => GOVERNANCE_RULE_IDS.has(r));
  const independentSignalCount = Object.keys(inc.scoreBreakdown).length || ruleIds.length;

  const scope: ServiceScope | undefined = ctx?.scope.mostCoreScope([inc.account, inc.protocol, trig?.from, trig?.to]);
  const crossScope = !!ctx && [inc.account, trig?.from, trig?.to].some((a) => ctx.isFlaggedCluster(a));

  const routingInput: ProtocolRoutingInput = {
    category: "protocol",
    severity: inc.severity,
    hasProtocolInvariant: hasInvariant,
    isAccountOrGovernanceSecurity: isGovSecurity,
    independentSignalCount,
    actionable: hasInvariant || isGovSecurity,
    scope,
    crossScopeEscalation: crossScope,
    // invariant/governance on core infra (network system OR Metallicus-operated) is systemic
    systemicImpact: (hasInvariant || isGovSecurity) && (scope === "core_network" || scope === "core_metallicus"),
  };
  const decision = decideDelivery(routingInput);

  const anchorTrx = trig?.trxId ?? inc.firstTrxId;
  const id = `det:${inc.chainId}:protocol:${inc.account}:${signal.kind}:${inc.severity}:${shortHash(ruleIds.join(","))}:${anchorTrx}`;
  const token = trig?.asset ? { contract: trig.asset.tokenContract, symbol: trig.asset.symbol, precision: trig.asset.precision } : null;

  const record: DetectionRecord = {
    id,
    chainId: inc.chainId,
    category: "protocol",
    subjectId: inc.id,
    campaignKey: null,
    signalKind: signal.kind,
    detectedAt: trig?.blockTime ?? inc.firstDetectionTime,
    blockNum: trig?.blockNum ?? inc.firstBlockNum,
    trxId: anchorTrx,
    actionOrdinal: trig?.actionOrdinal ?? null,
    globalSequence: trig?.globalSequence ?? null,
    account: inc.account,
    contract: trig?.contract ?? inc.protocol,
    action: trig?.action ?? null,
    token,
    ruleIds,
    ruleVersions: ruleVersionsFor(ruleIds),
    severity: inc.severity,
    classification: inc.status, // TENTATIVE|IRREVERSIBLE
    confidence: null,
    score: inc.score,
    scoreBreakdown: inc.scoreBreakdown,
    signals: inc.hits.map((h) => `${h.ruleId}:${h.title}`),
    routingDecision: decision.deliverNow ? "delivered" : "persist_only",
    routingReason: decision.reasonCode,
    routingPolicyVersion: decision.policyVersion,
    recipientCount: null,
    eventCount: inc.hits.length,
    dedupOf: null,
    supersedes: null,
    evidence: { hits: inc.hits, scoreBreakdown: inc.scoreBreakdown, keyEvents: inc.keyEvents, reason: signal.reason, serviceScope: scope ?? "core_metallicus", crossScopeEscalation: crossScope },
    sourceEvent: trig ?? { firstTrxId: inc.firstTrxId, firstBlockNum: inc.firstBlockNum },
    attribution: (trig?.attribution as Record<string, unknown> | undefined) ?? null,
  };
  return { record, deliverNow: decision.deliverNow, reasonCode: decision.reasonCode };
}

/** Highest configured recipient threshold crossed (stable idempotency bucket for growing campaigns). */
function recipientBucket(recipientCount: number, cfg: Config): number {
  const ths = cfg.scam.campaignUpdateRecipientThresholds ?? [];
  let hi = 0;
  for (const t of ths) if (recipientCount >= t) hi = Math.max(hi, t);
  return hi;
}

/** Meaningful recipient threshold for treating a scam campaign as coordinated distribution. */
function meaningfulRecipientThreshold(cfg: Config): number {
  const ths = cfg.scam.campaignUpdateRecipientThresholds ?? [];
  return ths.length ? Math.min(...ths) : cfg.scam.windows.tenMinRecipients;
}

/** Build a scam detection record + routing decision from a campaign at a given signal kind. */
export function scamDraft(c: Campaign, kind: string, cfg: Config, ctx?: RoutingContext): DetectionDraft {
  const sigset = [...c.signals].sort();
  const impersonation = c.symbolStatus === "COUNTERFEIT_SYMBOL" || c.symbolStatus === "LOOKALIKE_SYMBOL"
    || sigset.some((s) => /impersonat|confusable/i.test(s));
  const deceptiveUrl = sigset.some((s) => /untrusted domain|external claim url/i.test(s)) || (!!c.primaryDomain && c.domainVerdict !== "allowlisted");
  const credentialOrWalletRequest = sigset.some((s) => /wallet-connect|credential/i.test(s));
  const coordinatedDistribution = sigset.some((s) => /recipients? in|unique recipients/i.test(s));
  const materialValueMismatch = sigset.some((s) => /reward.*exceed|value mismatch/i.test(s));
  const knownMaliciousDomain = c.domainVerdict === "known-malicious";
  const recipientThresholdMet = c.recipientCount >= meaningfulRecipientThreshold(cfg);

  const recipients = c.sampleTransactions.map((t) => t.recipient);
  const scope: ServiceScope | undefined = ctx?.scope.mostCoreScope([c.tokenContract, c.sender, ...recipients]);
  const crossScope = !!ctx && [c.sender, ...recipients].some((a) => ctx.isFlaggedCluster(a));

  const routingInput: ScamRoutingInput = {
    category: "scam",
    severity: c.severity,
    knownMaliciousDomain,
    deceptiveUrl,
    impersonation,
    credentialOrWalletRequest,
    coordinatedDistribution,
    recipientThresholdMet,
    materialValueMismatch,
    independentSignalCount: sigset.length,
    scope,
    crossScopeEscalation: crossScope,
  };
  const decision = decideDelivery(routingInput);

  const bucket = recipientBucket(c.recipientCount, cfg);
  const id = `det:${c.chainId}:scam:${c.id}:${kind}:${c.severity}:${shortHash(sigset.join("|"))}:${bucket}`;
  const first = c.sampleTransactions[0];

  const record: DetectionRecord = {
    id,
    chainId: c.chainId,
    category: "scam",
    subjectId: c.id,
    campaignKey: `${c.sender}|${c.tokenContract}:${c.symbol}:${c.precision}|${c.memoFingerprint}`,
    signalKind: kind,
    detectedAt: c.lastSeen,
    blockNum: first?.blockNum ?? null,
    trxId: first?.trxId ?? null,
    actionOrdinal: c.firstActionOrdinal ?? null,
    globalSequence: null,
    account: c.sender,
    contract: c.tokenContract,
    action: "transfer",
    token: { contract: c.tokenContract, symbol: c.symbol, precision: c.precision },
    ruleIds: [],
    ruleVersions: { scam: RULESET_VERSION },
    severity: c.severity,
    classification: c.classification,
    confidence: c.confidence,
    score: c.score,
    scoreBreakdown: c.scoreBreakdown,
    signals: c.signals,
    routingDecision: decision.deliverNow ? "delivered" : "persist_only",
    routingReason: decision.reasonCode,
    routingPolicyVersion: decision.policyVersion,
    recipientCount: c.recipientCount,
    eventCount: c.transferCount,
    dedupOf: null,
    supersedes: null,
    evidence: {
      symbolStatus: c.symbolStatus, domainVerdict: c.domainVerdict, primaryDomain: c.primaryDomain,
      defangedDomains: c.defangedDomains, rewardPromiseUsd: c.rewardPromiseUsd, scoreBreakdown: c.scoreBreakdown,
      rateInsufficientSample: c.rateInsufficientSample, transfersPerMinute: c.transfersPerMinute,
      liquidityEvidence: c.liquidityEvidence, sampleTransactions: c.sampleTransactions,
      serviceScope: scope ?? "unknown", crossScopeEscalation: crossScope,
    },
    sourceEvent: { representativeQuantity: c.representativeQuantity, sampleMemoHash: c.sampleMemoHash, firstSeen: c.firstSeen, lastSeen: c.lastSeen },
    attribution: (c.initiatorAttribution as Record<string, unknown> | undefined) ?? null,
  };
  return { record, deliverNow: decision.deliverNow, reasonCode: decision.reasonCode };
}
