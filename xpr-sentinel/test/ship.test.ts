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
