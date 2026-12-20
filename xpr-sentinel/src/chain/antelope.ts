/**
 * Minimal, dependency-free Antelope (EOSIO) binary deserializer, driven by an
 * ABI (the State-History ABI for SHIP messages, or a contract ABI for action
 * data). Read-only: there is NO serialization of transactions and NO signing.
 *
 * Implements only what SHIP result decoding + contract action-data decoding
 * require: the numeric/name/bytes/string/checksum primitives plus ABI structs,
 * variants, arrays (`[]`), optionals (`?`) and binary extensions (`$`).
 */

import { formatAsset } from "../util/asset";

const NAME_CHARS = ".12345abcdefghijklmnopqrstuvwxyz";

/** Decode a symbol uint64 into { precision, code } (byte0=precision, bytes1..7=ASCII code). */
export function decodeSymbol(sym: bigint): { precision: number; code: string } {
  const precision = Number(sym & 0xffn);
  let code = "";
  let v = sym >> 8n;
  for (let i = 0; i < 7; i++) {
    const c = Number(v & 0xffn);
    if (c === 0) break;
    code += String.fromCharCode(c);
    v >>= 8n;
  }
  return { precision, code };
}

/** Convert a uint64 `name` value to its string form. */
export function u64ToName(value: bigint): string {
  const chars = Array<string>(13).fill(".");
  let v = value;
  for (let i = 0; i <= 12; i++) {
    const idx = i === 0 ? Number(v & 0x0fn) : Number(v & 0x1fn);
    chars[12 - i] = NAME_CHARS[idx] as string;
    v >>= i === 0 ? 4n : 5n;
  }
  return chars.join("").replace(/\.+$/, "");
}

export class ByteReader {
  pos = 0;
  constructor(private buf: Uint8Array) {}
  get remaining(): number {
    return this.buf.length - this.pos;
  }
  u8(): number {
    if (this.pos >= this.buf.length) throw new Error("ByteReader overrun");
    return this.buf[this.pos++]!;
  }
  bytesN(n: number): Uint8Array {
    if (this.pos + n > this.buf.length) throw new Error("ByteReader overrun");
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  u16(): number {
    const a = this.u8();
    const b = this.u8();
    return a + b * 0x100;
  }
  u32(): number {
    const a = this.u8();
    const b = this.u8();
    const c = this.u8();
    const d = this.u8();
    return (a + b * 0x100 + c * 0x10000 + d * 0x1000000) >>> 0;
  }
  u64(): bigint {
    let r = 0n;
    for (let i = 0n; i < 8n; i++) r |= BigInt(this.u8()) << (8n * i);
    return r;
  }
  i64(): bigint {
    const u = this.u64();
    return u >= 1n << 63n ? u - (1n << 64n) : u;
  }
  varuint32(): number {
    let v = 0, bit = 0, b = 0;
    do {
      b = this.u8();
      v |= (b & 0x7f) << bit;
      bit += 7;
    } while (b & 0x80);
    return v >>> 0;
  }
  bytes(): Uint8Array {
    return this.bytesN(this.varuint32());
  }
  string(): string {
    return Buffer.from(this.bytes()).toString("utf8");
  }
  name(): string {
    return u64ToName(this.u64());
  }
  checksum256(): string {
    return Buffer.from(this.bytesN(32)).toString("hex");
  }
  bool(): boolean {
    return this.u8() !== 0;
  }
}

/**
 * fc::crypto::public_key = static_variant<K1(0), R1(1), WA(2)>.
 * K1/R1: 33-byte compressed key. WA: 33-byte key + user_presence(uint8) + rpid(string).
 * We only need byte-accurate consumption; the value is returned as a tagged hex string.
 */
function readPublicKey(r: ByteReader): string {
  const type = r.u8();
  if (type === 0 || type === 1) {
    const key = r.bytesN(33);
    return `PUB_${type === 0 ? "K1" : "R1"}_${Buffer.from(key).toString("hex")}`;
  }
  if (type === 2) {
    const key = r.bytesN(33);
    const userPresence = r.u8();
    const rpid = r.string();
    return `PUB_WA_${Buffer.from(key).toString("hex")}_${userPresence}_${rpid}`;
  }
  throw new Error(`unknown public_key type ${type}`);
}

/**
 * fc::crypto::signature = static_variant<K1(0), R1(1), WA(2)>.
 * K1/R1: 65-byte compact signature. WA: 65-byte sig + auth_data(bytes) + client_json(string).
 */
function readSignature(r: ByteReader): string {
  const type = r.u8();
  if (type === 0 || type === 1) {
    const sig = r.bytesN(65);
    return `SIG_${type === 0 ? "K1" : "R1"}_${Buffer.from(sig).toString("hex")}`;
  }
  if (type === 2) {
    const sig = r.bytesN(65);
    const authData = r.bytes();
    const clientJson = r.string();
    return `SIG_WA_${Buffer.from(sig).toString("hex")}_${Buffer.from(authData).toString("hex")}_${clientJson}`;
  }
  throw new Error(`unknown signature type ${type}`);
}

export interface Abi {
  version?: string;
  types?: Array<{ new_type_name: string; type: string }>;
  structs?: Array<{ name: string; base: string; fields: Array<{ name: string; type: string }> }>;
  variants?: Array<{ name: string; types: string[] }>;
  actions?: Array<{ name: string; type: string }>;
}

export class AbiDeserializer {
  private aliases = new Map<string, string>();
  private structs = new Map<string, { base: string; fields: Array<{ name: string; type: string }> }>();
  private variants = new Map<string, string[]>();

  constructor(abi: Abi) {
    for (const t of abi.types ?? []) this.aliases.set(t.new_type_name, t.type);
    for (const s of abi.structs ?? []) this.structs.set(s.name, { base: s.base, fields: s.fields });
    for (const v of abi.variants ?? []) this.variants.set(v.name, v.types);
  }

  private resolveAlias(type: string): string {
    let t = type;
    const seen = new Set<string>();
    while (this.aliases.has(t) && !seen.has(t)) {
      seen.add(t);
      t = this.aliases.get(t)!;
    }
    return t;
  }

  /** Deserialize `type` from the reader into a plain JS value. */
  deserialize(type: string, r: ByteReader): unknown {
    // suffix handling: array [], optional ?, binary extension $
    if (type.endsWith("[]")) {
      const inner = type.slice(0, -2);
      const n = r.varuint32();
      const arr: unknown[] = [];
      for (let i = 0; i < n; i++) arr.push(this.deserialize(inner, r));
      return arr;
    }
    if (type.endsWith("?")) {
      const inner = type.slice(0, -1);
      return r.bool() ? this.deserialize(inner, r) : null;
    }
    if (type.endsWith("$")) {
      const inner = type.slice(0, -1);
      if (r.remaining <= 0) return undefined;
      return this.deserialize(inner, r);
    }
    const t = this.resolveAlias(type);

    switch (t) {
      case "bool": return r.bool();
      case "int8": { const v = r.u8(); return v >= 128 ? v - 256 : v; }
      case "uint8": return r.u8();
      case "int16": { const v = r.u16(); return v >= 32768 ? v - 65536 : v; }
      case "uint16": return r.u16();
      case "int32": { const v = r.u32(); return v | 0; }
      case "uint32": return r.u32();
      case "int64": return r.i64().toString();
      case "uint64": return r.u64().toString();
      case "varuint32": return r.varuint32();
      case "varint32": { const u = r.varuint32(); return (u >>> 1) ^ -(u & 1); }
      case "name": return r.name();
      case "bytes": return Buffer.from(r.bytes()).toString("hex");
      case "string": return r.string();
      case "checksum256": case "transaction_id": return r.checksum256();
      case "checksum160": return Buffer.from(r.bytesN(20)).toString("hex");
      case "checksum512": return Buffer.from(r.bytesN(64)).toString("hex");
      case "float32": { const b = r.bytesN(4); return new DataView(b.buffer, b.byteOffset, 4).getFloat32(0, true); }
      case "float64": { const b = r.bytesN(8); return new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, true); }
      case "float128": return Buffer.from(r.bytesN(16)).toString("hex");
      case "int128": case "uint128": return Buffer.from(r.bytesN(16)).toString("hex");
      // time_point: int64 microseconds since unix epoch; time_point_sec: uint32 seconds.
      case "time_point": { const us = r.i64(); return new Date(Number(us / 1000n)).toISOString(); }
      case "time_point_sec": { const s = r.u32(); return new Date(s * 1000).toISOString(); }
      // block_timestamp_type: uint32 slot, 500ms per slot since 2000-01-01T00:00:00Z.
      case "block_timestamp_type": { const slot = r.u32(); return new Date(946684800000 + slot * 500).toISOString(); }
      case "public_key": return readPublicKey(r);
      case "signature": return readSignature(r);
      case "symbol_code": return decodeSymbol(r.u64()).code;
      case "symbol": { const s = decodeSymbol(r.u64()); return `${s.precision},${s.code}`; }
      case "asset": {
        const amount = r.i64();
        const s = decodeSymbol(r.u64());
        return formatAsset(amount, s.precision, s.code); // e.g. "1.0000 XPR" / "-1.0000 XPR"
      }
      case "extended_asset": {
        const amount = r.i64();
        const s = decodeSymbol(r.u64());
        const contract = r.name();
        return { quantity: formatAsset(amount, s.precision, s.code), contract };
      }
      default: break;
    }

    if (this.variants.has(t)) {
      const types = this.variants.get(t)!;
      const idx = r.varuint32();
      const chosen = types[idx];
      if (chosen === undefined) throw new Error(`variant index ${idx} out of range for ${t}`);
      return { __variant: chosen, value: this.deserialize(chosen, r) };
    }
    if (this.structs.has(t)) {
      const s = this.structs.get(t)!;
      const out: Record<string, unknown> = {};
      if (s.base) Object.assign(out, this.deserialize(s.base, r) as Record<string, unknown>);
      for (const f of s.fields) out[f.name] = this.deserialize(f.type, r);
      return out;
    }
    throw new Error(`unknown ABI type: ${type} (resolved ${t})`);
  }
}
