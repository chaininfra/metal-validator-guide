import { describe, it, expect } from "vitest";
import { parseAsset, formatAsset, isNonPositive, isPositive, parseSymbolSpec } from "../src/util/asset";

describe("signed asset parsing", () => {
  it("parses positive with precision", () => {
    const a = parseAsset("1.0000 XPR", "eosio.token");
    expect(a.rawAmount).toBe(10000n);
    expect(a.precision).toBe(4);
    expect(a.symbol).toBe("XPR");
    expect(a.tokenContract).toBe("eosio.token");
    expect(a.formatted).toBe("1.0000 XPR");
  });

  it("preserves negative sign (never abs)", () => {
    const a = parseAsset("-1526084924.3129 XPR", "eosio.token");
    expect(a.rawAmount).toBe(-15260849243129n);
    expect(a.formatted).toBe("-1526084924.3129 XPR");
    expect(isNonPositive(a)).toBe(true);
    expect(isPositive(a)).toBe(false);
  });

  it("parses zero as non-positive", () => {
    const a = parseAsset("0.00000000 XBTC", "xtokens");
    expect(a.rawAmount).toBe(0n);
    expect(isNonPositive(a)).toBe(true);
  });

  it("handles high precision", () => {
    const a = parseAsset("12923375.63549579 METAL", "xtokens");
    expect(a.rawAmount).toBe(1292337563549579n);
    expect(a.precision).toBe(8);
  });

  it("handles integer-only quantity (precision 0)", () => {
    const a = parseAsset("-10000 XPR", "eosio.token");
    expect(a.rawAmount).toBe(-10000n);
    expect(a.precision).toBe(0);
    expect(formatAsset(a.rawAmount, 0, "XPR")).toBe("-10000 XPR");
  });

  it("does not lose precision on large int64-scale values", () => {
    // 1.526B XPR at precision 4 => 1.526e13 base units, exceeds 2^53 range concerns for float
    const a = parseAsset("1526084924.3129 XPR", "eosio.token");
    expect(typeof a.rawAmount).toBe("bigint");
    expect(a.rawAmount).toBe(15260849243129n);
    // round-trips exactly
    expect(formatAsset(a.rawAmount, a.precision, a.symbol)).toBe("1526084924.3129 XPR");
  });

  it("round-trips a huge supply without float error", () => {
    const a = parseAsset("5501282604.5705 SNIPS", "snipcoins");
    expect(formatAsset(a.rawAmount, a.precision, a.symbol)).toBe("5501282604.5705 SNIPS");
  });

  it("parses symbol spec", () => {
    expect(parseSymbolSpec("4,XPR")).toEqual({ precision: 4, code: "XPR" });
    expect(parseSymbolSpec("8,METAL")).toEqual({ precision: 8, code: "METAL" });
  });

  it("rejects garbage", () => {
    expect(() => parseAsset("not-an-asset", "x")).toThrow();
  });
});
