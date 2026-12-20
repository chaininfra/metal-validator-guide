import type { Config } from "../config";
import type { CampaignClassification, CampaignSeverity } from "./types";

export interface CampaignSignalFlags {
  externalClaimUrl: boolean;
  recipients10in10m: boolean;
  recipients50in1h: boolean;
  identicalMemo: boolean;
  rewardMismatch: boolean;
  untrustedDomain: boolean;
  knownMaliciousDomain: boolean;
  walletConnectOrCredential: boolean;
  trustedSymbolImpersonation: boolean;
  newUnverifiedToken: boolean;
  noLiquidity: boolean;
  unicodeConfusable: boolean;
  allowlistedSender: boolean;
  verifiedCampaign: boolean;
}

export interface ScoreOutput {
  score: number;
  breakdown: Record<string, number>;
  reasons: string[];
  signals: string[];
}

export function computeCampaignScore(flags: CampaignSignalFlags, cfg: Config): ScoreOutput {
  const w = cfg.scam.weights;
  const breakdown: Record<string, number> = {};
  const reasons: string[] = [];
  const signals: string[] = [];
  let score = 0;
  const add = (on: boolean, key: keyof typeof w, reason: string) => {
    if (!on) return;
    const val = (w as Record<string, number>)[key] as number;
    breakdown[key] = val;
    score += val;
    reasons.push(reason);
    if (val > 0) signals.push(reason);
  };
  // Domain-derived signals ("URL present", "untrusted domain", "malicious domain") all stem
  // from ONE underlying URL artifact — they are correlated, not independent. Contribute the
  // STRONGEST applicable weight ONCE (deduplicated by artifact) rather than stacking three.
  const domainGroup: Array<[boolean, keyof typeof w, string]> = [
    [flags.knownMaliciousDomain, "knownMaliciousDomain", "Known-malicious domain (reputation)"],
    [flags.externalClaimUrl, "externalClaimUrl", "External claim URL"],
    [flags.untrustedDomain, "untrustedDomain", "Untrusted domain"],
  ];
  const firedDomain = domainGroup.filter(([on]) => on);
  if (firedDomain.length) {
    let best = firedDomain[0]!;
    for (const d of firedDomain) if (((w as Record<string, number>)[d[1]] ?? 0) > ((w as Record<string, number>)[best[1]] ?? 0)) best = d;
    const val = (w as Record<string, number>)[best[1]] as number;
    breakdown[best[1]] = val;
    score += val;
    reasons.push(best[2]);
    if (val > 0) signals.push(best[2]);
  }
  add(flags.recipients10in10m, "recipients10in10m", "10+ unique recipients in 10 minutes");
  add(flags.recipients50in1h, "recipients50in1h", "50+ unique recipients in one hour");
  add(flags.identicalMemo, "identicalMemo", "Identical/near-identical memo");
  add(flags.rewardMismatch, "rewardMismatch", "Reward grossly exceeds transfer value");
  add(flags.walletConnectOrCredential, "walletConnectOrCredential", "Wallet-connect or credential request");
  add(flags.trustedSymbolImpersonation, "trustedSymbolImpersonation", "Trusted-symbol impersonation");
  add(flags.newUnverifiedToken, "newUnverifiedToken", "New/unverified token contract");
  add(flags.noLiquidity, "noLiquidity", "No meaningful liquidity");
  add(flags.unicodeConfusable, "unicodeConfusable", "Unicode/confusable impersonation");
  add(flags.allowlistedSender, "allowlistedSender", "Official allowlisted sender (mitigating)");
  add(flags.verifiedCampaign, "verifiedCampaign", "Verified legitimate campaign (mitigating)");
  return { score, breakdown, reasons, signals };
}

/**
 * Whether the flags carry genuine campaign/phishing evidence, as opposed to mere
 * risk indicators. Per policy: an unverified token and/or no liquidity are risk
 * indicators ONLY — never sufficient on their own to declare a scam/phishing
 * campaign. Real evidence is one of: a URL/domain to a non-official site, a
 * material reward/value mismatch, coordinated mass distribution, repeated
 * distribution of an identical memo across recipients, symbol impersonation,
 * unicode/confusable tricks, a known-malicious domain, or a wallet-connect /
 * credential request.
 */
export function hasCampaignEvidence(flags: CampaignSignalFlags, recipientCount: number, tokenTrusted = false): boolean {
  // Independent malicious indicators — sufficient on their own.
  const maliciousIndicator =
    flags.knownMaliciousDomain ||
    flags.walletConnectOrCredential ||
    flags.trustedSymbolImpersonation ||
    flags.unicodeConfusable ||
    flags.untrustedDomain ||
    flags.rewardMismatch;
  // Distribution-shape signals (mass / repeated identical memo). For a TRUSTED token these are
  // EXPECTED protocol behavior (e.g. a DEX swap-output memo repeated to many users) and are NOT
  // campaign evidence unless combined with an independent malicious indicator above.
  const distribution =
    flags.recipients10in10m ||
    flags.recipients50in1h ||
    (flags.identicalMemo && recipientCount >= 2);
  return maliciousIndicator || (distribution && !tokenTrusted);
}

export function classifyCampaign(
  score: number,
  flags: CampaignSignalFlags,
  tokenUnknown: boolean,
  recipientCount: number,
  cfg: Config,
  tokenTrusted = false,
): { classification: CampaignClassification; severity: CampaignSeverity; confidence: number } {
  const t = cfg.scam.thresholds;
  const confidence = Math.max(0.05, Math.min(0.99, score / 125));

  // Hard detections that a "known/official sender" context must NEVER bypass.
  const hardPhishing =
    flags.knownMaliciousDomain ||
    flags.walletConnectOrCredential ||
    flags.trustedSymbolImpersonation ||
    flags.unicodeConfusable;

  // Mitigations: an allowlisted / verified-legitimate sender lowers concern, but only
  // when no hard phishing detection fired. It never suppresses impersonation, malicious
  // domains, wallet-connect/credential requests, or confusable tricks.
  if ((flags.allowlistedSender || flags.verifiedCampaign) && !hardPhishing) {
    return { classification: "likely-legitimate-campaign", severity: "INFORMATIONAL", confidence };
  }

  // Risk indicators alone (unverified token / no liquidity, low score, no campaign
  // evidence) are informational — NOT a scam/phishing campaign alert.
  if (!flags.knownMaliciousDomain && !hasCampaignEvidence(flags, recipientCount, tokenTrusted)) {
    const classification: CampaignClassification = tokenUnknown ? "unverified-token" : "insufficient-evidence";
    return { classification, severity: "INFORMATIONAL", confidence };
  }

  let classification: CampaignClassification;
  let severity: CampaignSeverity;
  if (flags.knownMaliciousDomain) {
    classification = "confirmed-malicious"; severity = "CRITICAL";
  } else if (score >= t.high) {
    classification = "high-confidence-phishing"; severity = "HIGH";
  } else if (score >= t.suspicious) {
    classification = "suspicious"; severity = "HIGH";
  } else if (score >= t.unverified) {
    classification = "suspicious"; severity = "MEDIUM";
  } else {
    classification = "insufficient-evidence"; severity = "INFORMATIONAL";
  }

  return { classification, severity, confidence };
}
