import type { LibStatus, NormalizedEvent } from "./events";
import { attributeAction, type Attribution } from "../detect/attribution";

export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "INFORMATIONAL";

export interface RuleHit {
  ruleId: string; // e.g. "XPR-001"
  title: string;
  severity: Severity;
  /** scoring signal key (maps to config.scoring.weights). */
  scoreKey: keyof ScoreWeights | null;
  /** short human explanation for this specific hit. */
  detail: string;
  /** global_sequence(s) of the actions that triggered/support this hit. */
  evidenceSeqs: string[];
  /** the account this hit is attributed to (the suspicious actor). */
  account: string;
  /** protocol/contract context for correlation. */
  protocol: string;
  data?: Record<string, unknown>;
}

export interface ScoreWeights {
  nonPositiveInput: number;
  negPosPair: number;
  accountingDivergence: number;
  withdrawalWithoutDeposit: number;
  poolDrainOneMin: number;
  multiAsset: number;
  freshAccount: number;
  probeToDrain: number;
  immediateExchangeTransfer: number;
  blocklistedStillMoving: number;
}

export interface Incident {
  id: string;
  chainId: string;
  /** the primary suspicious account. */
  account: string;
  /** protocol correlation key (usually the exploited contract). */
  protocol: string;
  severity: Severity;
  score: number;
  status: LibStatus; // TENTATIVE until all supporting actions are irreversible
  createdAt: string; // UTC ISO, first-seen of the earliest supporting action
  updatedAt: string;
  /** distinct rule IDs contributing. */
  ruleIds: string[];
  hits: RuleHit[];
  /** contributing score signals -> points. */
  scoreBreakdown: Record<string, number>;
  /** dedup keys of all actions attached to this incident. */
  actionKeys: string[];
  /** the earliest block/tx that triggered this incident. */
  firstBlockNum: number;
  firstTrxId: string;
  firstDetectionTime: string;
  /** endpoint that first surfaced the triggering action. */
  ingestionEndpoint: string;
  /** compact snapshot of key supporting events for alerting/evidence. */
  keyEvents: SerializedEvent[];
}

/** JSON-safe serialization of a NormalizedEvent (bigint -> string). */
export interface SerializedEvent {
  blockNum: number;
  blockTime: string;
  trxId: string;
  globalSequence: string;
  actionOrdinal: number;
  creatorActionOrdinal: number;
  kind: string;
  contract: string;
  action: string;
  receiver: string;
  authorization: { actor: string; permission: string }[];
  from?: string;
  to?: string;
  memo?: string;
  asset?: { rawAmount: string; precision: number; symbol: string; tokenContract: string; formatted: string };
  libStatus: LibStatus;
  ingestionEndpoint: string;
  rawActionHash: string;
  /** Trace-based actor attribution for this action (initiator, method, confidence, root, path). */
  attribution?: Attribution;
}

export function serializeEvent(e: NormalizedEvent): SerializedEvent {
  const out: SerializedEvent = {
    blockNum: e.blockNum,
    blockTime: e.blockTime,
    trxId: e.trxId,
    globalSequence: e.globalSequence.toString(),
    actionOrdinal: e.actionOrdinal,
    creatorActionOrdinal: e.creatorActionOrdinal,
    kind: e.kind,
    contract: e.contract,
    action: e.action,
    receiver: e.receiver,
    authorization: e.authorization,
    libStatus: e.libStatus,
    ingestionEndpoint: e.ingestionEndpoint,
    rawActionHash: e.rawActionHash,
  };
  if (e.from) out.from = e.from;
  if (e.to) out.to = e.to;
  if (e.memo !== undefined) out.memo = e.memo;
  if (e.trace && e.trace.length) {
    out.attribution = attributeAction(e.trace, e.actionOrdinal, { from: e.from ?? null, to: e.to ?? null });
  }
  if (e.asset) {
    out.asset = {
      rawAmount: e.asset.rawAmount.toString(),
      precision: e.asset.precision,
      symbol: e.asset.symbol,
      tokenContract: e.asset.tokenContract,
      formatted: e.asset.formatted,
    };
  }
  return out;
}
