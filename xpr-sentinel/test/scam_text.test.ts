import { describe, it, expect } from "vitest";
import {
  extractUrls, defangDomain, defangUrl, normalizeUnicode, isPunycodeOrConfusable,
  isShortener, extractRewardPromise, detectLures, requestsWalletConnectOrCredentials,
  memoFingerprint, memoFingerprintCore, memoSimilarity,
} from "../src/scam/text";

describe("URL extraction & defang", () => {
  it("extracts a schemeless domain with path from an emoji memo", () => {
    const urls = extractUrls("🔔 Claim your $10,000 worth of $XPR airdrop on qrcodedynamic.com/qckoomb/ ✅");
    expect(urls.length).toBe(1);
    expect(urls[0]!.domain).toBe("qrcodedynamic.com");
    expect(urls[0]!.path).toBe("/qckoomb/");
    expect(urls[0]!.hadScheme).toBe(false);
  });
  it("extracts full https URLs", () => {
    const urls = extractUrls("go to https://claim.example.io/x?ref=9 now");
    expect(urls[0]!.domain).toBe("claim.example.io");
  });
  it("re-extracts already-defanged domains", () => {
    const urls = extractUrls("visit qrcodedynamic[.]com/abc");
    expect(urls[0]!.domain).toBe("qrcodedynamic.com");
  });
  it("defangs domains and urls", () => {
    expect(defangDomain("qrcodedynamic.com")).toBe("qrcodedynamic[.]com");
    expect(defangUrl("https://a.b.com/x")).toContain("hxxp");
    expect(defangUrl("https://a.b.com/x")).toContain("[.]");
  });
});

describe("unicode & punycode", () => {
  it("strips zero-width and NFKC-normalizes", () => {
    const s = normalizeUnicode("x​y﻿z");
    expect(s).toBe("xyz");
  });
  it("detects punycode and homoglyph domains", () => {
    expect(isPunycodeOrConfusable("xn--80ak6aa92e.com")).toBe(true);
    expect(isPunycodeOrConfusable("аpple.com")).toBe(true); // cyrillic a
    expect(isPunycodeOrConfusable("apple.com")).toBe(false);
  });
  it("detects shorteners", () => {
    expect(isShortener("bit.ly")).toBe(true);
    expect(isShortener("qrcodedynamic.com")).toBe(false);
  });
});

describe("reward & lures", () => {
  it("extracts $10,000", () => {
    expect(extractRewardPromise("Claim your $10,000 worth of $XPR").usd).toBe(10000);
  });
  it("extracts $1.5m and 10k", () => {
    expect(extractRewardPromise("win $1.5m today").usd).toBe(1_500_000);
    expect(extractRewardPromise("get $10k bonus").usd).toBe(10_000);
  });
  it("detects lure keywords and credential requests", () => {
    expect(detectLures("Claim your airdrop, verify and connect wallet")).toEqual(expect.arrayContaining(["claim", "airdrop", "verify", "connect-wallet"]));
    expect(requestsWalletConnectOrCredentials("enter your seed phrase to claim")).toBe(true);
    expect(requestsWalletConnectOrCredentials("just a normal memo")).toBe(false);
  });
});

describe("memo fingerprint & fuzzy match", () => {
  const base = "🔔 Claim your $10,000 worth of $XPR airdrop on qrcodedynamic.com/qckoomb/ ✅";
  it("is stable across emoji/case/referral-code changes", () => {
    const v1 = memoFingerprint(base);
    const v2 = memoFingerprint("Claim your $10,000 worth of $XPR airdrop on qrcodedynamic.com/DIFFERENTREF/"); // path differs
    const v3 = memoFingerprint(base.toUpperCase().replace("🔔", "").replace("✅", "!!!"));
    expect(v1).toBe(v2);
    expect(v1).toBe(v3);
  });
  it("differs for a genuinely different memo", () => {
    expect(memoFingerprint(base)).not.toBe(memoFingerprint("thanks for using our dex, here is your swap receipt"));
  });
  it("fuzzy similarity high for near-identical, low for different", () => {
    expect(memoSimilarity(base, base.replace("🔔", "").toUpperCase())).toBeGreaterThan(0.9);
    expect(memoSimilarity(base, "completely unrelated transfer note")).toBeLessThan(0.3);
    expect(memoFingerprintCore(base)).toContain("qrcodedynamic.com");
  });
});
