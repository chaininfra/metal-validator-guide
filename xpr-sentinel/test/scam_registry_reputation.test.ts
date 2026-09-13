import { describe, it, expect, vi } from "vitest";
import { TrustedRegistry } from "../src/scam/registry";
import { DomainReputation, isForbiddenHost } from "../src/scam/reputation";
import { cfg } from "./helpers";

describe("trusted token registry", () => {
  const reg = TrustedRegistry.fromConfig(cfg());
  it("recognizes native XPR as trusted (contract+symbol+precision)", () => {
    expect(reg.isTrusted("eosio.token", "XPR", 4)).toBe(true);
    expect(reg.classify("eosio.token", "XPR", 4).status).toBe("TRUSTED");
  });
  it("flags a counterfeit XPR from the wrong contract", () => {
    const c = reg.classify("suspicious.tkn", "XPR", 4);
    expect(c.status).toBe("COUNTERFEIT_SYMBOL");
    expect(c.trustedContract).toBe("eosio.token");
    expect(c.observedContract).toBe("suspicious.tkn");
  });
  it("flags wrong precision for a trusted symbol", () => {
    const c = reg.classify("eosio.token", "XPR", 2);
    expect(c.status).toBe("COUNTERFEIT_SYMBOL");
    expect(c.reasons.join(" ")).toMatch(/precision/);
  });
  it("treats XPRDROP as a lookalike, not native XPR", () => {
    const c = reg.classify("xprdrops", "XPRDROP", 4);
    expect(c.status).toBe("LOOKALIKE_SYMBOL");
  });
  it("unknown symbol is UNKNOWN", () => {
    expect(reg.classify("some.token", "WOOF", 4).status).toBe("UNKNOWN");
  });
});

describe("SSRF protection", () => {
  it("rejects loopback/private/link-local/metadata hosts", () => {
    for (const h of ["localhost", "127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.1", "169.254.169.254", "::1", "metadata.google.internal"]) {
      expect(isForbiddenHost(h)).toBe(true);
    }
  });
  it("allows public hostnames", () => {
    expect(isForbiddenHost("qrcodedynamic.com")).toBe(false);
    expect(isForbiddenHost("8.8.8.8")).toBe(false);
  });
});

describe("domain reputation caching & lists", () => {
  it("denylist -> known-malicious; allowlist -> allowlisted", async () => {
    const c = cfg();
    c.scam.denylistDomains = ["evil.example"];
    const rep = new DomainReputation(c);
    expect((await rep.lookup("evil.example")).verdict).toBe("known-malicious");
    expect((await rep.lookup("metalx.com")).verdict).toBe("allowlisted");
  });
  it("caches results (no repeated provider calls within TTL)", async () => {
    const c = cfg();
    c.scam.reputation.urlhausEnabled = true;
    const fetchMock = vi.fn(async () => ({ json: async () => ({ query_status: "no_results" }) }) as any);
    let now = 1_000_000;
    const rep = new DomainReputation(c, () => now, fetchMock as any);
    await rep.lookup("unknown-domain.com");
    await rep.lookup("unknown-domain.com");
    expect(fetchMock).toHaveBeenCalledTimes(1); // second served from cache
    // advance past TTL
    now += (c.scam.reputation.cacheTtlSec + 1) * 1000;
    await rep.lookup("unknown-domain.com");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("never queries providers for forbidden hosts", async () => {
    const c = cfg();
    c.scam.reputation.urlhausEnabled = true;
    const fetchMock = vi.fn(async () => ({ json: async () => ({}) }) as any);
    const rep = new DomainReputation(c, () => 1000, fetchMock as any);
    await rep.lookup("127.0.0.1");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
