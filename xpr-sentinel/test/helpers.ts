import { loadConfig, type Config } from "../src/config";
import type { NormalizedEvent } from "../src/types/events";
import { parseAsset } from "../src/util/asset";

export function cfg(): Config {
  const c = loadConfig();
  c.alerts.console = false;
  c.alerts.jsonLog = false;
  c.evidence.enabled = false;
  return c;
}

let seq = 1000n;
export function evt(partial: Partial<NormalizedEvent> & { contract: string; action: string; actor?: string }): NormalizedEvent {
  const gs = seq++;
  const e: NormalizedEvent = {
    chainId: "cid",
    blockNum: partial.blockNum ?? 400000000,
    blockId: "blk",
    blockTime: partial.blockTime ?? "2026-09-12T17:24:03.000Z",
    libStatus: "TENTATIVE",
    trxId: partial.trxId ?? "tx" + gs.toString(),
    globalSequence: partial.globalSequence ?? gs,
    actionOrdinal: partial.actionOrdinal ?? 1,
    creatorActionOrdinal: partial.creatorActionOrdinal ?? 0,
    kind: partial.creatorActionOrdinal && partial.creatorActionOrdinal > 0 ? "INLINE" : "TOP_LEVEL",
    contract: partial.contract,
    action: partial.action,
    authorization: partial.authorization ?? [{ actor: partial.actor ?? "acct1", permission: "active" }],
    receiver: partial.receiver ?? partial.contract,
    data: partial.data ?? {},
    ingestionEndpoint: "test",
    firstSeen: partial.blockTime ?? "2026-09-12T17:24:03.000Z",
    rawActionHash: "h",
    raw: {},
  };
  if (partial.asset) e.asset = partial.asset;
  if (partial.from) e.from = partial.from;
  if (partial.to) e.to = partial.to;
  if (partial.memo !== undefined) e.memo = partial.memo;
  return e;
}

export function withAsset(quantity: string, tokenContract: string) {
  return parseAsset(quantity, tokenContract);
}
