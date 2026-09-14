export type CampaignClassification =
  | "confirmed-malicious"
  | "high-confidence-phishing"
  | "suspicious"
  | "unverified-token"
  | "likely-legitimate-campaign"
  | "insufficient-evidence";

export type CampaignSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "INFORMATIONAL";

export interface SampleTx {
  trxId: string;
  blockNum: number;
  time: string;
  recipient: string;
  quantity: string;
}

export interface Campaign {
  id: string;
  chainId: string;
  sender: string;
  tokenContract: string;
  symbol: string;
  precision: number;
  representativeQuantity: string;
  memoFingerprint: string;
  normalizedMemoCore: string;
  sampleMemoOriginal: string;
  /** SHA-256 of the ORIGINAL memo (pre-sanitization) for evidence integrity. */
  sampleMemoHash: string;
  domains: string[];
  primaryDomain: string | null;
  defangedDomains: string[];
  recipientCount: number;
  transferCount: number;
  totalRawAmount: string; // bigint as string
  medianRawAmount: string;
  firstSeen: string;
  lastSeen: string;
  transfersPerMinute: number;
  /** True when there are too few transfers / too short a window to compute a meaningful rate. */
  rateInsufficientSample: boolean;
  /** How the noLiquidity indicator was decided, with source + observation time (auditable). */
  liquidityEvidence?: { hasMarket: boolean; source: string; observedAt: string } | null;
  rewardPromiseUsd: number | null;
  rewardPromiseText: string | null;
  classification: CampaignClassification;
  severity: CampaignSeverity;
  score: number;
  confidence: number;
  scoreBreakdown: Record<string, number>;
  reasons: string[];
  signals: string[];
  domainVerdict: string | null;
  domainReputation: unknown;
  symbolStatus: string;
  sampleTransactions: SampleTx[];
  resurgence?: { dormantSec: number; previousLastSeen: string };
  clusterDomainCampaigns?: string[];
  clusterMemoCampaigns?: string[];
  /** Trace-based attribution for the representative (first) transfer of this campaign. */
  initiatorAttribution?: import("../detect/attribution").Attribution;
  /** Action ordinal of the representative transfer (for enrichment lookups). */
  firstActionOrdinal?: number;
}

export interface ScamSignal {
  campaign: Campaign;
  kind: "NEW" | "ESCALATION" | "RESURGENCE" | "UPDATE";
  reason: string;
}

export type WalletDisplayState =
  | "verified"
  | "unverified"
  | "likely-spam"
  | "suspected-phishing"
  | "confirmed-malicious";

export interface WalletWarning {
  displayState: WalletDisplayState;
  title: string;
  message: string;
  /** advisory only; never auto-deployed. */
  advisory: true;
}
