import type { Asset, Authorization, NormalizedEvent, ActionKind } from "../types/events";
import type { TraceAction } from "../detect/attribution";
import { parseAsset } from "../util/asset";
import { sha256Canonical } from "../util/hash";

/** Shape of a Hyperion `get_actions` action row (only the fields we rely on). */
export interface HyperionAction {
  "@timestamp"?: string;
  timestamp?: string;
  block_num: number;
  block_id?: string;
  trx_id: string;
  act: {
    account: string;
    name: string;
    authorization: Authorization[];
    data: Record<string, unknown>;
  };
  receipts?: Array<{
    receiver: string;
    global_sequence: number | string;
    recv_sequence?: number | string;
    auth_sequence?: Array<{ account: string; sequence: number | string }>;
  }>;
  global_sequence: number | string;
  action_ordinal?: number;
  creator_action_ordinal?: number;
  producer?: string;
  /** Optional full transaction trace ancestry (SHIP attaches this; Hyperion does not). */
  trace?: TraceAction[];
}

export interface DecodeContext {
  chainId: string;
  ingestionEndpoint: string;
  /** UTC ISO of first observation. */
  firstSeen: string;
  /** whether this block is at/under LIB. */
  irreversible: boolean;
  confirmationTime?: string;
}

function toBigIntSeq(v: number | string): bigint {
  return BigInt(typeof v === "number" ? Math.trunc(v).toString() : v);
}

function normalizeBlockTime(a: HyperionAction): string {
  const t = a.timestamp || a["@timestamp"] || "";
  // Hyperion timestamps often lack a trailing Z; force UTC.
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(t)) return new Date(t).toISOString();
  return new Date(t + "Z").toISOString();
}

/** Extract token movement from an action's data, always from the `quantity` string. */
export function extractTokenMovement(
  contract: string,
  action: string,
  data: Record<string, unknown>,
): { asset?: Asset; from?: string; to?: string; memo?: string; extraAssets?: Asset[] } {
  const memo = typeof data.memo === "string" ? data.memo : undefined;

  // Standard token transfer.
  if (action === "transfer" && typeof data.quantity === "string") {
    return {
      asset: parseAsset(data.quantity, contract),
      from: typeof data.from === "string" ? data.from : undefined,
      to: typeof data.to === "string" ? data.to : undefined,
      memo,
    };
  }

  // proton.swaps::withdraw / depositprep-style with tokens[] of {quantity, contract}.
  if (Array.isArray((data as any).tokens)) {
    const tokens = (data as any).tokens as Array<{ quantity?: string; contract?: string }>;
    const parsed: Asset[] = [];
    for (const t of tokens) {
      if (typeof t.quantity === "string" && typeof t.contract === "string") {
        parsed.push(parseAsset(t.quantity, t.contract));
      }
    }
    if (parsed.length > 0) {
      const owner = typeof (data as any).owner === "string" ? (data as any).owner : undefined;
      return { asset: parsed[0], extraAssets: parsed.slice(1), to: owner, memo };
    }
  }

  // lending.loan::borrow / repay with underlying: {quantity, contract}.
  const underlying = (data as any).underlying as { quantity?: string; contract?: string } | undefined;
  if (underlying && typeof underlying.quantity === "string" && typeof underlying.contract === "string") {
    return {
      asset: parseAsset(underlying.quantity, underlying.contract),
      to: typeof (data as any).borrower === "string" ? (data as any).borrower : undefined,
      memo,
    };
  }

  return { memo };
}

function classifyKind(a: HyperionAction): ActionKind {
  const creator = a.creator_action_ordinal ?? 0;
  return creator > 0 ? "INLINE" : "TOP_LEVEL";
}

/** Decode one Hyperion action row into a NormalizedEvent. */
export function decodeAction(a: HyperionAction, ctx: DecodeContext): NormalizedEvent {
  const contract = a.act.account;
  const action = a.act.name;
  const data = a.act.data ?? {};
  const primaryReceiver =
    a.receipts?.find((r) => r.receiver === contract)?.receiver ?? contract;
  const mv = extractTokenMovement(contract, action, data);

  const evt: NormalizedEvent = {
    chainId: ctx.chainId,
    blockNum: a.block_num,
    blockId: a.block_id ?? "",
    blockTime: normalizeBlockTime(a),
    libStatus: ctx.irreversible ? "IRREVERSIBLE" : "TENTATIVE",
    trxId: a.trx_id,
    globalSequence: toBigIntSeq(a.global_sequence),
    actionOrdinal: a.action_ordinal ?? 0,
    creatorActionOrdinal: a.creator_action_ordinal ?? 0,
    kind: classifyKind(a),
    contract,
    action,
    authorization: a.act.authorization ?? [],
    receiver: primaryReceiver,
    data,
    ingestionEndpoint: ctx.ingestionEndpoint,
    firstSeen: ctx.firstSeen,
    rawActionHash: sha256Canonical(a),
    raw: a,
  };
  if (mv.asset) evt.asset = mv.asset;
  if (mv.from) evt.from = mv.from;
  if (mv.to) evt.to = mv.to;
  if (mv.memo !== undefined) evt.memo = mv.memo;
  if (ctx.confirmationTime) evt.confirmationTime = ctx.confirmationTime;
  // Trace ancestry: SHIP supplies the full transaction trace; Hyperion supplies only this
  // action (a partial single-action trace — root resolvable only if it is itself top-level).
  evt.trace = a.trace ?? [{
    actionOrdinal: evt.actionOrdinal,
    creatorActionOrdinal: evt.creatorActionOrdinal,
    account: contract,
    name: action,
    receiver: primaryReceiver,
    authorization: evt.authorization,
  }];
  return evt;
}

/** Notification receipts (receiver != contract). Exposed for dedup/inspection. */
export function notificationReceivers(a: HyperionAction): string[] {
  return (a.receipts ?? []).map((r) => r.receiver).filter((r) => r !== a.act.account);
}
