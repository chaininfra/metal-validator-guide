import { describe, it, expect } from "vitest";
import { AbiDeserializer, ByteReader, u64ToName, decodeSymbol, type Abi } from "../src/chain/antelope";
import { tryDecodeActionData } from "../src/chain/ship";

function hex(...b: number[]): Uint8Array {
  return Uint8Array.from(b);
}

describe("Antelope primitives (known encodings)", () => {
  it("decodes name from the canonical eosio uint64", () => {
    // "eosio" == 0x0000000000ea3055, little-endian bytes:
    expect(u64ToName(0x5530EA0000000000n)).toBe("eosio");
    const r = new ByteReader(hex(0x00, 0x00, 0x00, 0x00, 0x00, 0xea, 0x30, 0x55));
    expect(r.name()).toBe("eosio");
  });

  it("decodes varuint32 (LEB128)", () => {
    expect(new ByteReader(hex(0x00)).varuint32()).toBe(0);
    expect(new ByteReader(hex(0x80, 0x01)).varuint32()).toBe(128);
    expect(new ByteReader(hex(0xac, 0x02)).varuint32()).toBe(300);
  });

  it("decodes uint32/uint64/int64 little-endian", () => {
    expect(new ByteReader(hex(0x01, 0, 0, 0)).u32()).toBe(1);
    expect(new ByteReader(hex(0xff, 0xff, 0xff, 0xff)).u32()).toBe(4294967295);
    expect(new ByteReader(hex(0, 0, 0, 0, 0, 0, 0, 0)).u64()).toBe(0n);
    // -1 as int64 == all 0xff
    expect(new ByteReader(hex(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff)).i64()).toBe(-1n);
  });

  it("decodes a symbol uint64 into precision,code", () => {
    // symbol "4,XPR": precision=4, code bytes 'X''P''R'
    const sym = BigInt(4) | (BigInt("X".charCodeAt(0)) << 8n) | (BigInt("P".charCodeAt(0)) << 16n) | (BigInt("R".charCodeAt(0)) << 24n);
    expect(decodeSymbol(sym)).toEqual({ precision: 4, code: "XPR" });
  });
});

describe("ABI-driven deserialize (struct/variant/array/optional)", () => {
  const abi: Abi = {
    structs: [
      { name: "pair", base: "", fields: [{ name: "a", type: "name" }, { name: "b", type: "uint32" }] },
      { name: "wrap", base: "", fields: [{ name: "items", type: "pair[]" }, { name: "maybe", type: "string?" }] },
    ],
    variants: [{ name: "v", types: ["uint32", "name"] }],
  };
  it("decodes nested struct + array + optional(null)", () => {
    const der = new AbiDeserializer(abi);
    // items: [ {a:"eosio", b:7} ], maybe: null
    const bytes = hex(
      0x01, // array len 1
      0x00, 0x00, 0x00, 0x00, 0x00, 0xea, 0x30, 0x55, // name eosio
      0x07, 0, 0, 0, // uint32 7
      0x00, // optional present=false
    );
    expect(der.deserialize("wrap", new ByteReader(bytes))).toEqual({ items: [{ a: "eosio", b: 7 }], maybe: null });
  });
  it("decodes a variant by index", () => {
    const der = new AbiDeserializer(abi);
    const bytes = hex(0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0xea, 0x30, 0x55); // variant idx 1 (name) = eosio
    expect(der.deserialize("v", new ByteReader(bytes))).toEqual({ __variant: "name", value: "eosio" });
  });
});

describe("contract action-data decode (asset)", () => {
  it("decodes an eosio.token::transfer with a signed asset quantity", () => {
    const tokenAbi: Abi = {
      actions: [{ name: "transfer", type: "transfer" }],
      structs: [{ name: "transfer", base: "", fields: [
        { name: "from", type: "name" }, { name: "to", type: "name" },
        { name: "quantity", type: "asset" }, { name: "memo", type: "string" },
      ] }],
    };
    // from=eosio, to=eosio, quantity = 1.0000 XPR (amount 10000, sym 4,XPR), memo="hi"
    const amount = hex(0x10, 0x27, 0, 0, 0, 0, 0, 0); // 10000 LE int64
    const sym = hex(0x04, 0x58, 0x50, 0x52, 0x00, 0x00, 0x00, 0x00); // prec 4, "XPR"
    const nameEosio = hex(0x00, 0x00, 0x00, 0x00, 0x00, 0xea, 0x30, 0x55);
    const memo = hex(0x02, 0x68, 0x69); // len 2 "hi"
    const data = Buffer.concat([Buffer.from(nameEosio), Buffer.from(nameEosio), Buffer.from(amount), Buffer.from(sym), Buffer.from(memo)]).toString("hex");
    const decoded = tryDecodeActionData(tokenAbi, "transfer", data);
    expect(decoded).toEqual({ from: "eosio", to: "eosio", quantity: "1.0000 XPR", memo: "hi" });
  });
  it("decodes a NEGATIVE asset without absolute-valuing it", () => {
    const tokenAbi: Abi = {
      actions: [{ name: "wd", type: "wd" }],
      structs: [{ name: "wd", base: "", fields: [{ name: "quantity", type: "asset" }] }],
    };
    // amount = -10000 (two's complement int64) sym 4,XPR
    const neg = (-10000n) & ((1n << 64n) - 1n);
    const amt: number[] = [];
    let v = neg;
    for (let i = 0; i < 8; i++) { amt.push(Number(v & 0xffn)); v >>= 8n; }
    const sym = [0x04, 0x58, 0x50, 0x52, 0, 0, 0, 0];
    const data = Buffer.from([...amt, ...sym]).toString("hex");
    expect(tryDecodeActionData(tokenAbi, "wd", data)).toEqual({ quantity: "-1.0000 XPR" });
  });
  it("returns undefined for an unknown action (raw hex kept upstream)", () => {
    expect(tryDecodeActionData({ actions: [], structs: [] }, "nope", "00")).toBeUndefined();
  });
});

describe("Antelope time + crypto builtins (byte-accurate consumption)", () => {
  it("decodes time_point_sec (uint32 seconds) to ISO", () => {
    // 1600000000 == 0x5F5E1000 -> LE [00,10,5E,5F] -> 2020-09-13T12:26:40.000Z
    const der = new AbiDeserializer({ structs: [{ name: "s", base: "", fields: [{ name: "t", type: "time_point_sec" }] }] });
    const r = new ByteReader(hex(0x00, 0x10, 0x5e, 0x5f));
    expect(der.deserialize("s", r)).toEqual({ t: "2020-09-13T12:26:40.000Z" });
    expect(r.remaining).toBe(0);
  });

  it("decodes block_timestamp_type (uint32 slot, 500ms since 2000-01-01Z)", () => {
    const der = new AbiDeserializer({ structs: [{ name: "s", base: "", fields: [{ name: "t", type: "block_timestamp_type" }] }] });
    // slot 2 -> +1000ms -> 2000-01-01T00:00:01.000Z
    expect(der.deserialize("s", new ByteReader(hex(0x02, 0, 0, 0)))).toEqual({ t: "2000-01-01T00:00:01.000Z" });
  });

  it("decodes time_point (int64 microseconds) to ISO", () => {
    const der = new AbiDeserializer({ structs: [{ name: "s", base: "", fields: [{ name: "t", type: "time_point" }] }] });
    // 1_600_000_000_000_000 us == 1600000000000 ms -> 2020-09-13T12:26:40.000Z
    const us = 1600000000000000n;
    const b: number[] = []; let v = us; for (let i = 0; i < 8; i++) { b.push(Number(v & 0xffn)); v >>= 8n; }
    expect(der.deserialize("s", new ByteReader(hex(...b)))).toEqual({ t: "2020-09-13T12:26:40.000Z" });
  });

  it("consumes a K1 signature (65 bytes) with exact alignment", () => {
    const der = new AbiDeserializer({ structs: [{ name: "s", base: "", fields: [{ name: "sig", type: "signature" }, { name: "tail", type: "uint32" }] }] });
    const sig = new Array(65).fill(0x11);
    const r = new ByteReader(hex(0x00, ...sig, 0x07, 0, 0, 0)); // type K1, 65 bytes, tail=7
    const out = der.deserialize("s", r) as { sig: string; tail: number };
    expect(out.sig).toBe("SIG_K1_" + "11".repeat(65));
    expect(out.tail).toBe(7);
    expect(r.remaining).toBe(0);
  });

  it("consumes a WebAuthn (WA) signature (sig + auth_data + client_json) with exact alignment", () => {
    const der = new AbiDeserializer({ structs: [{ name: "s", base: "", fields: [{ name: "sig", type: "signature" }, { name: "tail", type: "uint8" }] }] });
    const sig = new Array(65).fill(0xaa);
    // type WA(2), 65-byte sig, auth_data bytes len2 [bb,cc], client_json "abc", tail=9
    const r = new ByteReader(hex(0x02, ...sig, 0x02, 0xbb, 0xcc, 0x03, 0x61, 0x62, 0x63, 0x09));
    const out = der.deserialize("s", r) as { sig: string; tail: number };
    expect(out.sig).toBe("SIG_WA_" + "aa".repeat(65) + "_bbcc_abc");
    expect(out.tail).toBe(9);
    expect(r.remaining).toBe(0);
  });

  it("decodes a partial_transaction_v0-shaped struct (expiration=time_point_sec, signatures[])", () => {
    // mimic the exact field chain that broke live SHIP: variant -> struct with time_point_sec + signature[]
    const abi: Abi = {
      variants: [{ name: "partial_transaction", types: ["partial_transaction_v0"] }],
      structs: [{ name: "partial_transaction_v0", base: "", fields: [
        { name: "expiration", type: "time_point_sec" },
        { name: "ref_block_num", type: "uint16" },
        { name: "ref_block_prefix", type: "uint32" },
        { name: "max_net_usage_words", type: "varuint32" },
        { name: "max_cpu_usage_ms", type: "uint8" },
        { name: "delay_sec", type: "varuint32" },
        { name: "signatures", type: "signature[]" },
      ] }],
    };
    const der = new AbiDeserializer(abi);
    const sig = new Array(65).fill(0x22);
    const r = new ByteReader(hex(
      0x00,                    // variant index 0 = partial_transaction_v0
      0x00, 0x10, 0x5e, 0x5f,  // expiration = 2020-09-13T12:26:40Z
      0x0a, 0x00,              // ref_block_num = 10
      0x01, 0x00, 0x00, 0x00,  // ref_block_prefix = 1
      0x00,                    // max_net_usage_words = 0
      0x00,                    // max_cpu_usage_ms = 0
      0x00,                    // delay_sec = 0
      0x01, 0x00, ...sig,      // signatures: len 1, K1 sig
    ));
    const out = der.deserialize("partial_transaction", r) as { __variant: string; value: any };
    expect(out.__variant).toBe("partial_transaction_v0");
    expect(out.value.expiration).toBe("2020-09-13T12:26:40.000Z");
    expect(out.value.signatures).toEqual(["SIG_K1_" + "22".repeat(65)]);
    expect(r.remaining).toBe(0);
  });
});
