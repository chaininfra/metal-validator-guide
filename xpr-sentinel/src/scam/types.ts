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
