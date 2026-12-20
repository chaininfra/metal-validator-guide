import { describe, it, expect } from "vitest";
import { extractUrls, isValidHostCandidate } from "../src/scam/text";

function domains(memo: string): string[] {
  return extractUrls(memo).map((u) => u.domain);
}

describe("strict URL/domain extraction — rejects non-domains", () => {
  it("decimal values are never domains (the production regression: 0.0000)", () => {
    expect(domains("swapexactin#4652#ammu#0.0000 RC@coinroyale25#0")).toEqual([]);
    for (const s of ["0.0000", "10.50", "1000.00000000", "0.7443", "116923126.84", "58.0778"]) {
      expect(isValidHostCandidate(s)).toBe(false);
      expect(domains(`amount ${s} settled`)).toEqual([]);
    }
  });

  it("token quantities and asset strings are not domains", () => {
    expect(domains("0.7443 XPR@eosio.token")).toEqual([]);
    expect(domains("265.2197 RC@coinroyale25")).toEqual([]);
    expect(domains("116923126.84 BANK@tokencreate")).toEqual([]);
  });

  it("version numbers and IP-like malformed strings are rejected", () => {
    expect(isValidHostCandidate("2.14.0")).toBe(false);
    expect(isValidHostCandidate("1.2.3")).toBe(false);
    expect(isValidHostCandidate("999.999.999.999")).toBe(false);
    expect(isValidHostCandidate("10.50")).toBe(false);
  });

  it("bare account names and punctuation fragments are not domains", () => {
    expect(domains("swap.alcor deposit")).toEqual([]); // "alcor" is not a public suffix
    expect(isValidHostCandidate("swap.alcor")).toBe(false);
    expect(isValidHostCandidate("coinroyale25")).toBe(false);
    expect(domains("#4652#ammu#0")).toEqual([]);
  });
});

describe("strict URL/domain extraction — accepts real domains/URLs/IPs", () => {
  it("valid registrable domains (listed public suffix)", () => {
    expect(domains("visit qrcodedynamic.com/qckoomb now")).toEqual(["qrcodedynamic.com"]);
    expect(isValidHostCandidate("example.com")).toBe(true);
    expect(isValidHostCandidate("evil-airdrop.click")).toBe(true);
  });
  it("subdomains resolve to their registrable host", () => {
    expect(domains("login.secure.example.co.uk/x")).toEqual(["login.secure.example.co.uk"]);
  });
  it("explicit http(s) URLs and defanged variants", () => {
    expect(domains("go to https://claim-xpr.click/airdrop")).toEqual(["claim-xpr.click"]);
    expect(domains("hxxp://evil[.]site/x")).toEqual(["evil.site"]);
  });
  it("www. hosts", () => {
    expect(domains("see www.metalx.com/help")).toEqual(["www.metalx.com"]);
  });
  it("punycode / IDNA labels", () => {
    expect(isValidHostCandidate("xn--80ak6aa92e.com")).toBe(true);
  });
  it("syntactically valid IPv4 / IPv6", () => {
    expect(isValidHostCandidate("192.168.0.1")).toBe(true);
    expect(isValidHostCandidate("2001:db8::1")).toBe(true);
  });
  it("phishing URL embedded in a memo is still extracted", () => {
    expect(domains("🔔 Claim your $10,000 $XPR airdrop on  qrcodedynamic.com/qckoomb/ ✅")).toContain("qrcodedynamic.com");
  });
});

describe("property/fuzz — random decimals & quantities never become domains", () => {
  it("1000 random decimal strings never parse to a domain", () => {
    let mulberry = 123456789 >>> 0;
    const rand = () => { mulberry = (mulberry + 0x6D2B79F5) >>> 0; let t = mulberry; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    for (let i = 0; i < 1000; i++) {
      const intPart = Math.floor(rand() * 1e9).toString();
      const decLen = 1 + Math.floor(rand() * 8);
      const frac = Array.from({ length: decLen }, () => Math.floor(rand() * 10)).join("");
      const dec = `${intPart}.${frac}`;
      expect(isValidHostCandidate(dec)).toBe(false);
      expect(domains(`settle ${dec} XPR`)).toEqual([]);
    }
  });
  it("random dotted account-like tokens without a real suffix are rejected", () => {
    for (const s of ["a.b", "x.y.z", "swap.alcor", "eosio.token", "loan.token", "proton.swaps"]) {
      expect(isValidHostCandidate(s)).toBe(false);
    }
  });
});
