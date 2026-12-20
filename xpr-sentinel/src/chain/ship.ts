/**
 * Genuine Antelope State-History (SHIP) WebSocket client.
 *
 * Protocol: on connect the server sends the SHIP ABI (JSON text). We then send
 * `get_status_request_v0`, verify the chain id, and send `get_blocks_request_v0`
 * with fetch_traces=true and fetch_deltas=false (chain-state-history is not
 * enabled on the source). Each `get_blocks_result_v0` carries `traces` bytes that
 * we decode as `transaction_trace[]`, flatten to action traces, optionally decode
 * action data with the contract ABI (raw hex fallback), and hand to a callback.
 *
 * READ-ONLY: this negotiates and reads a history stream. It never signs or
 * broadcasts transactions. Only three tiny control requests are framed.
 *
 * NOTE: activation requires the ChainInfra SSH tunnel (Protondr). Trace/struct
 * layout is validated against live frames once the tunnel is up; primitives and
 * request framing are unit-tested against known Antelope encodings.
 */
import { AbiDeserializer, ByteReader, type Abi } from "./antelope";
import { Logger } from "../util/logger";

export interface ShipBlockPosition {
  block_num: number;
  block_id: string;
}
export interface ShipActionEvent {
  trxId: string;
  globalSequence: string;
  actionOrdinal: number;
  creatorActionOrdinal: number;
  receiver: string;
  account: string;
  name: string;
  authorization: Array<{ actor: string; permission: string }>;
  dataHex: string;
  decoded?: Record<string, unknown>;
  blockNum: number;
  blockId: string;
  blockTime?: string;
}
export interface ShipBlock {
  thisBlock: ShipBlockPosition;
  prevBlock: ShipBlockPosition | null;
  head: number;
  lib: number;
  actions: ShipActionEvent[];
}

/** Minimal writer for the 3 SHIP control requests (varuint32/uint32/bool). */
class ByteWriter {
  private parts: number[] = [];
  u8(v: number) { this.parts.push(v & 0xff); }
  u32(v: number) { this.u8(v); this.u8(v >>> 8); this.u8(v >>> 16); this.u8(v >>> 24); }
  varuint32(v: number) { let n = v >>> 0; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; this.u8(b); } while (n); }
  bool(b: boolean) { this.u8(b ? 1 : 0); }
  bytes(): Uint8Array { return Uint8Array.from(this.parts); }
}

export interface ShipOptions {
  url: string;
  chainId: string;
  startBlock: number;
  fetchDeltas?: boolean;
  maxMessagesInFlight?: number;
}
export interface ShipCallbacks {
  onBlock: (b: ShipBlock) => Promise<void> | void;
  onStatus?: (chainIdOk: boolean, head: number, lib: number, traceBegin: number, traceEnd: number) => void;
  getContractAbi?: (account: string) => Abi | undefined;
  onError?: (err: unknown) => void;
}

export class ShipClient {
  private ws: WebSocket | null = null;
  private abi: AbiDeserializer | null = null;
  private log: Logger;
  private gotAbi = false;
  private lastAckedFromStart = false;
  private closed = false;
  reconnects = 0;
  connected = false;

  constructor(private opts: ShipOptions, private cb: ShipCallbacks, logger?: Logger) {
    this.log = (logger ?? new Logger()).child("ship");
  }

  /** Build the request variant frame: [get_status_request_v0, get_blocks_request_v0, get_blocks_ack_request_v0]. */
  private statusRequest(): Uint8Array {
    const w = new ByteWriter();
    w.varuint32(0); // get_status_request_v0 (no fields)
    return w.bytes();
  }
  private blocksRequest(start: number): Uint8Array {
    const w = new ByteWriter();
    w.varuint32(1); // get_blocks_request_v0
    w.u32(start >>> 0); // start_block_num
    w.u32(0xffffffff); // end_block_num (open-ended)
    w.u32(this.opts.maxMessagesInFlight ?? 10); // max_messages_in_flight
    w.varuint32(0); // have_positions: empty
    w.bool(false); // irreversible_only
    w.bool(false); // fetch_block
    w.bool(true); // fetch_traces
    w.bool(!!this.opts.fetchDeltas); // fetch_deltas (false: chain-state-history off)
    return w.bytes();
  }
  private ackRequest(n: number): Uint8Array {
    const w = new ByteWriter();
    w.varuint32(2); // get_blocks_ack_request_v0
    w.u32(n >>> 0); // num_messages
    return w.bytes();
  }

  start(): void {
    this.closed = false;
    this.open();
  }
  stop(): void {
    this.closed = true;
    this.connected = false;
    try { this.ws?.close(); } catch { /* ignore */ }
  }

  /**
   * Resolve the WebSocket constructor from the runtime global. Read via
   * `globalThis` (never the bare identifier) so a runtime without it yields
   * `undefined` instead of a ReferenceError. Requires Node >= 22.4 (global
   * WebSocket). If absent, SHIP stays disabled and Hyperion keeps running.
   */
  private wsCtor(): typeof WebSocket {
    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (typeof WS !== "function") {
      throw new Error("global WebSocket unavailable (need Node >= 22.4); SHIP cannot start");
    }
    return WS;
  }

  private open(): void {
    if (this.closed) return;
    this.gotAbi = false;
    let ws: WebSocket;
    try {
      const WS = this.wsCtor();
      ws = new WS(this.opts.url);
    } catch (err) {
      // NEVER fatal: SHIP is a supplementary low-latency source; Hyperion remains
      // the authoritative fallback. Log, count, and retry with backoff.
      this.connected = false;
      this.cb.onError?.(err);
      if (this.closed) return;
      this.reconnects += 1;
      const delay = Math.min(30000, 1000 * this.reconnects);
      this.log.error("ship ws construct failed; will retry (Hyperion unaffected)", { error: String(err), reconnects: this.reconnects, delayMs: delay });
      setTimeout(() => this.open(), delay);
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => this.log.info("ship ws open", { url: redactWsUrl(this.opts.url) });
    ws.onclose = () => {
      this.connected = false;
      if (this.closed) return;
      this.reconnects += 1;
      const delay = Math.min(30000, 1000 * this.reconnects);
      this.log.warn("ship ws closed; reconnecting", { reconnects: this.reconnects, delayMs: delay });
      setTimeout(() => this.open(), delay);
    };
    ws.onerror = (e) => {
      this.cb.onError?.(e);
    };
    ws.onmessage = (ev) => {
      void this.onMessage(ev.data).catch((err) => {
        this.log.error("ship message handling failed", { error: String(err) });
        this.cb.onError?.(err);
      });
    };
  }

  private async onMessage(data: unknown): Promise<void> {
    if (!this.gotAbi) {
      // first message is the SHIP ABI as a JSON string
      const text = typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8");
      const abiJson = JSON.parse(text) as Abi;
      this.abi = new AbiDeserializer(abiJson);
      this.gotAbi = true;
      this.log.info("ship abi negotiated", { structs: abiJson.structs?.length, variants: abiJson.variants?.length });
      this.send(this.statusRequest());
      return;
    }
    const buf = new Uint8Array(data as ArrayBuffer);
    const r = new ByteReader(buf);
    const msg = this.abi!.deserialize("result", r) as { __variant: string; value: any };
    if (msg.__variant === "get_status_result_v0") {
      const s = msg.value;
      const chainIdOk = String(s.chain_id).toLowerCase() === this.opts.chainId.toLowerCase();
      this.cb.onStatus?.(chainIdOk, num(s.head?.block_num), num(s.last_irreversible?.block_num), num(s.trace_begin_block), num(s.trace_end_block));
      if (!chainIdOk) {
        this.log.error("ship chain-id mismatch — refusing to ingest", { got: s.chain_id });
        this.stop();
        return;
      }
      this.connected = true;
      // start from max(requested start, trace_begin) to avoid asking for pruned history
      const start = Math.max(this.opts.startBlock, num(s.trace_begin_block) || this.opts.startBlock);
      this.send(this.blocksRequest(start));
      return;
    }
    if (msg.__variant === "get_blocks_result_v0") {
      await this.handleBlocksResult(msg.value);
      // acknowledge one message to keep the window flowing
      this.send(this.ackRequest(1));
      return;
    }
  }

  private async handleBlocksResult(v: any): Promise<void> {
    const head = num(v.head?.block_num);
    const lib = num(v.last_irreversible?.block_num);
    if (!v.this_block) return; // no new block in this message
    const thisBlock: ShipBlockPosition = { block_num: num(v.this_block.block_num), block_id: String(v.this_block.block_id) };
    const prevBlock: ShipBlockPosition | null = v.prev_block ? { block_num: num(v.prev_block.block_num), block_id: String(v.prev_block.block_id) } : null;

    const actions: ShipActionEvent[] = [];
    if (v.traces) {
      const traceBytes = hexToBytes(v.traces as string);
      const tr = new ByteReader(traceBytes);
      const txTraces = this.abi!.deserialize("transaction_trace[]", tr) as Array<{ __variant: string; value: any }>;
      for (const tt of txTraces) {
        const t = tt.value;
        const trxId = String(t.id);
        for (const at of (t.action_traces ?? []) as Array<{ __variant: string; value: any }>) {
          const a = at.value;
          const act = a.act;
          const ev: ShipActionEvent = {
            trxId,
            globalSequence: a.receipt?.value?.global_sequence ?? "0",
            actionOrdinal: num(a.action_ordinal),
            creatorActionOrdinal: num(a.creator_action_ordinal),
            receiver: String(a.receiver),
            account: String(act.account),
            name: String(act.name),
            authorization: (act.authorization ?? []).map((p: any) => ({ actor: String(p.actor), permission: String(p.permission) })),
            dataHex: String(act.data ?? ""),
            blockNum: thisBlock.block_num,
            blockId: thisBlock.block_id,
          };
          // best-effort action-data decode via the contract ABI (raw hex kept regardless)
          const cabi = this.cb.getContractAbi?.(ev.account);
          if (cabi) {
            const decoded = tryDecodeActionData(cabi, ev.name, ev.dataHex);
            if (decoded) ev.decoded = decoded;
          }
          actions.push(ev);
        }
      }
    }
    await this.cb.onBlock({ thisBlock, prevBlock, head, lib, actions });
  }

  private send(bytes: Uint8Array): void {
    this.ws?.send(bytes);
  }
}

function num(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") return Number(v);
  return 0;
}
function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}
function redactWsUrl(u: string): string {
  return u.replace(/\/\/[^@]*@/, "//[redacted]@");
}

/** Decode an action's data bytes using its contract ABI. Returns undefined on any failure. */
export function tryDecodeActionData(contractAbi: Abi, actionName: string, dataHex: string): Record<string, unknown> | undefined {
  try {
    const action = (contractAbi.actions ?? []).find((a) => a.name === actionName);
    if (!action) return undefined;
    const der = new AbiDeserializer(contractAbi);
    const r = new ByteReader(hexToBytes(dataHex));
    const decoded = der.deserialize(action.type, r);
    return decoded && typeof decoded === "object" ? (decoded as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
