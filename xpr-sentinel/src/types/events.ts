/**
 * Normalized on-chain event model for XPR Sentinel.
 *
 * INVARIANT: token amounts are represented as SIGNED bigint base units
 * (`rawAmount`). We never convert a negative quantity to its absolute value,
 * and we never use JS `number` for base-unit arithmetic.
 */

export type LibStatus = "TENTATIVE" | "IRREVERSIBLE";

/** A parsed Antelope asset with signed base-unit precision preserved. */
export interface Asset {
  /** Signed integer amount in base units (e.g. "-1.0000 XPR" -> -10000n at precision 4). */
  rawAmount: bigint;
  /** Token symbol precision (decimals). */
  precision: number;
  /** Token symbol code, e.g. "XPR". */
  symbol: string;
  /** Token contract account, e.g. "eosio.token". */
  tokenContract: string;
  /** Canonical formatted quantity string, e.g. "-1.0000 XPR". Sign preserved. */
  formatted: string;
}

export interface Authorization {
  actor: string;
  permission: string;
}

/** How this action relates to its transaction. */
export type ActionKind = "TOP_LEVEL" | "INLINE" | "NOTIFICATION";

export interface NormalizedEvent {
  // --- chain / block provenance ---
  chainId: string;
  blockNum: number;
  blockId: string;
  /** Block time, UTC ISO-8601 with Z. */
  blockTime: string;
  libStatus: LibStatus;

  // --- transaction / action identity ---
  trxId: string;
  /** Antelope global action-sequence; primary chain-stable dedup key. */
  globalSequence: bigint;
  actionOrdinal: number;
  creatorActionOrdinal: number;
  /** Derived: top-level (creator===0), inline (creator>0), or a notification receipt. */
  kind: ActionKind;

  // --- action ---
  contract: string;
  action: string;
  authorization: Authorization[];
  /** The receiver context of this normalized row (may differ from `contract` for notifications). */
  receiver: string;
  data: Record<string, unknown>;

  // --- token movement (present for transfer/withdraw-style actions) ---
  asset?: Asset;
  from?: string;
  to?: string;
  memo?: string;

  // --- provenance / lifecycle ---
  ingestionEndpoint: string;
  /** First time Sentinel saw this action (UTC ISO). */
  firstSeen: string;
  /** Time this action was confirmed irreversible (UTC ISO), if known. */
  confirmationTime?: string;
  /** SHA-256 over the canonical raw action JSON. */
  rawActionHash: string;
  /** The untouched raw action object, retained for evidence bundles. */
  raw: unknown;
  /**
   * Transaction trace ancestry for actor attribution. SHIP supplies the COMPLETE set of
   * the transaction's action traces; Hyperion polling supplies only this action (partial,
   * enrichable later). Used to derive the initiator from the root action's authorization.
   */
  trace?: import("../detect/attribution").TraceAction[];
}

/** Stable dedup key for an action across polls/endpoints/forks. */
export function dedupKey(e: Pick<NormalizedEvent, "trxId" | "globalSequence" | "actionOrdinal" | "receiver">): string {
  return `${e.trxId}:${e.globalSequence.toString()}:${e.actionOrdinal}:${e.receiver}`;
}
