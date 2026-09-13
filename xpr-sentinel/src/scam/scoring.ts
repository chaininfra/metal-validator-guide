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
  add(flags.externalClaimUrl, "externalClaimUrl", "External claim URL");
  add(flags.recipients10in10m, "recipients10in10m", "10+ unique recipients in 10 minutes");
  add(flags.recipients50in1h, "recipients50in1h", "50+ unique recipients in one hour");
  add(flags.identicalMemo, "identicalMemo", "Identical/near-identical memo");
  add(flags.rewardMismatch, "rewardMismatch", "Reward grossly exceeds transfer value");
  add(flags.untrustedDomain, "untrustedDomain", "Untrusted domain");
  add(flags.knownMaliciousDomain, "knownMaliciousDomain", "Known-malicious domain (reputation)");
  add(flags.walletConnectOrCredential, "walletConnectOrCredential", "Wallet-connect or credential request");
  add(flags.trustedSymbolImpersonation, "trustedSymbolImpersonation", "Trusted-symbol impersonation");
  add(flags.newUnverifiedToken, "newUnverifiedToken", "New/unverified token contract");
  add(flags.noLiquidity, "noLiquidity", "No meaningful liquidity");
  add(flags.unicodeConfusable, "unicodeConfusable", "Unicode/confusable impersonation");
  add(flags.allowlistedSender, "allowlistedSender", "Official allowlisted sender (mitigating)");
  add(flags.verifiedCampaign, "verifiedCampaign", "Verified legitimate campaign (mitigating)");
  return { score, breakdown, reasons, signals };
}

export function classifyCampaign(
  score: number,
  flags: CampaignSignalFlags,
  tokenUnknown: boolean,
  cfg: Config,
): { classification: CampaignClassification; severity: CampaignSeverity; confidence: number } {
  const t = cfg.scam.thresholds;
  let classification: CampaignClassification;

  if (flags.allowlistedSender || flags.verifiedCampaign) {
    classification = "likely-legitimate-campaign";
  } else if (flags.knownMaliciousDomain) {
    classification = "confirmed-malicious";
  } else if (score >= t.high) {
    classification = "high-confidence-phishing";
  } else if (score >= t.suspicious) {
    classification = "suspicious";
  } else if (score >= t.unverified) {
    classification = tokenUnknown ? "unverified-token" : "suspicious";
  } else {
    classification = "insufficient-evidence";
  }

  let severity: CampaignSeverity;
  switch (classification) {
    case "confirmed-malicious":
      severity = "CRITICAL";
      break;
    case "high-confidence-phishing":
      severity = "HIGH";
      break;
    case "suspicious":
      severity = "HIGH";
      break;
    case "unverified-token":
      severity = "MEDIUM";
      break;
    default:
      severity = "INFORMATIONAL";
  }

  const confidence = Math.max(0.05, Math.min(0.99, score / 125));
  return { classification, severity, confidence };
}
