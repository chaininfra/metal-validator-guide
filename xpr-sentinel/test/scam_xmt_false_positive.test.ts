import { describe, it, expect } from "vitest";
import { ScamEngine } from "../src/scam/engine";
import { TrustedRegistry } from "../src/scam/registry";
import { Metrics } from "../src/api/metrics";
import { Logger } from "../src/util/logger";
import { cfg, evt, withAsset } from "./helpers";

// Regression suite for the XMT (metallicus / xtokens) false-positive:
// a single 720.00000000 XMT transfer, 1 recipient, no URL, was classified MEDIUM
// "unverified-token" (confidence 0.28) with signals {unverified token, no liquidity}.
// A verified, liquid token moved once to one recipient with no phishing evidence
// must NOT produce a scam/phishing campaign alert.

function scamEngine(mutate?: (c: ReturnType<typeof cfg>) => void) {
  const c = cfg();
  mutate?.(c);
  return new ScamEngine(c, new Metrics(), new Logger("error"));
}

const T0 = Date.parse("2026-09-13T00:00:00.000Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();

function xmtTransfer(to: string, t: string, memo = "") {
  return evt({ contract: "xtokens", action: "transfer", actor: "metallicus", from: "metallicus", to, memo, blockTime: t, asset: withAsset("720.00000000 XMT", "xtokens") });
}

function captureStdout(fn: () => Promise<void>): Promise<string> {
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: (s: unknown) => boolean }).write = (s: unknown) => { chunks.push(String(s)); return true; };
  return fn().finally(() => { (process.stdout as unknown as { write: typeof orig }).write = orig; }).then(() => chunks.join(""));
}

describe("XMT false-positive regression", () => {
  it("the exact XMT event (verified, liquid token; 1 recipient; no URL) produces NO campaign alert", async () => {
    const e = scamEngine();
    // XMT is now in the trusted registry; a no-memo transfer of a trusted token is not even a candidate.
    const sigs = await e.ingest(xmtTransfer("somebody", at(0)));
    expect(sigs).toEqual([]);
    expect(e.listCampaigns(10, 0).length).toBe(0);
  });

  it("XMT with a benign memo is candidate-considered but stays INFORMATIONAL (not a phishing campaign)", async () => {
    const e = scamEngine();
    const sigs = await e.ingest(xmtTransfer("somebody", at(0), "thanks for using Metal"));
    expect(sigs).toEqual([]);
    const c = e.listCampaigns(10, 0)[0]!;
    expect(c.symbolStatus).toBe("TRUSTED");
    expect(c.severity).toBe("INFORMATIONAL");
    expect(["insufficient-evidence", "likely-legitimate-campaign"]).toContain(c.classification);
  });

  it("an UNKNOWN illiquid token moved once with no phishing evidence is suppressed (reproduces score 35 / conf 0.28, now INFORMATIONAL)", async () => {
    const e = scamEngine();
    // authoritative liquidity data loaded, and this token has no market -> noLiquidity legitimately true
    e.setLiquidityTokens(new Set<string>(), { source: "test:proton.swaps.pools", observedAt: at(0) });
    const sigs = await e.ingest(evt({ contract: "ghost.tkn", action: "transfer", actor: "ghostissuer", from: "ghostissuer", to: "v1", memo: "you received GHOST", blockTime: at(0), asset: withAsset("1000000.0000 GHOST", "ghost.tkn") }));
    expect(sigs).toEqual([]); // never alerted
    const c = e.listCampaigns(10, 0)[0]!;
    expect(c.symbolStatus).toBe("UNKNOWN");
    expect(c.classification).toBe("unverified-token"); // a risk indicator, not a campaign
    expect(c.severity).toBe("INFORMATIONAL");
    expect(c.score).toBe(35); // newUnverifiedToken(20) + noLiquidity(15)
    expect(c.confidence).toBeCloseTo(0.28, 2);
  });

  it("never asserts noLiquidity when authoritative liquidity data has not loaded", async () => {
    const e = scamEngine(); // liquidity NOT loaded
    await e.ingest(evt({ contract: "ghost.tkn", action: "transfer", actor: "ghostissuer", from: "ghostissuer", to: "v1", memo: "you received GHOST", blockTime: at(0), asset: withAsset("1000000.0000 GHOST", "ghost.tkn") }));
    const c = e.listCampaigns(10, 0)[0]!;
    expect(c.signals).not.toContain("No meaningful liquidity");
    expect(c.liquidityEvidence?.source).toBe("liquidity-source-unavailable");
  });
});

describe("token identity — never trust by symbol alone", () => {
  it("a token sharing the XMT symbol from a DIFFERENT contract is untrusted and flagged as counterfeit", () => {
    const reg = TrustedRegistry.fromConfig(cfg());
    expect(reg.isTrusted("xtokens", "XMT", 8)).toBe(true);         // the real one
    expect(reg.isTrusted("fake.token", "XMT", 8)).toBe(false);     // impostor contract
    const c = reg.classify("fake.token", "XMT", 8);
    expect(c.status).toBe("COUNTERFEIT_SYMBOL");
    expect(c.trustedContract).toBe("xtokens");
  });

  it("a counterfeit-XMT transfer is treated as impersonation (alerts), unlike the genuine token", async () => {
    const e = scamEngine();
    const sigs = await e.ingest(evt({ contract: "fake.token", action: "transfer", actor: "impostor", from: "impostor", to: "v1", memo: "XMT bonus", blockTime: at(0), asset: withAsset("720.00000000 XMT", "fake.token") }));
    const c = e.listCampaigns(10, 0)[0]!;
    expect(c.symbolStatus).toBe("COUNTERFEIT_SYMBOL");
    expect(sigs.length).toBeGreaterThanOrEqual(1); // impersonation is genuine evidence
  });
});

describe("rate sampling", () => {
  it("one transfer cannot produce a per-minute rate (insufficient sample, not 60/min)", async () => {
    const e = scamEngine();
    await e.ingest(evt({ contract: "ghost.tkn", action: "transfer", actor: "g", from: "g", to: "v1", memo: "hi", blockTime: at(0), asset: withAsset("1.0000 GHOST", "ghost.tkn") }));
    const c = e.listCampaigns(10, 0)[0]!;
    expect(c.rateInsufficientSample).toBe(true);
    expect(c.transfersPerMinute).toBe(0);
  });

  it("computes a real rate once enough transfers span a meaningful window", async () => {
    const e = scamEngine();
    // 3 transfers over 120s -> 1.5/min
    for (let i = 0; i < 3; i++) await e.ingest(evt({ contract: "ghost.tkn", action: "transfer", actor: "g", from: "g", to: "v" + i, memo: "hi", blockTime: at(i * 60), asset: withAsset("1.0000 GHOST", "ghost.tkn") }));
    const c = e.listCampaigns(10, 0)[0]!;
    expect(c.rateInsufficientSample).toBe(false);
    expect(c.transfersPerMinute).toBeCloseTo(1.5, 3);
  });
});

describe("render hygiene", () => {
  it("renders an absent domain as 'none' (never '(null)') and a missing rate as 'insufficient sample'", async () => {
    const e = scamEngine();
    // counterfeit symbol, no URL -> emits HIGH with no domain and a single transfer
    const out = await captureStdout(async () => {
      const sigs = await e.ingest(evt({ contract: "fake.token", action: "transfer", actor: "impostor", from: "impostor", to: "v1", memo: "XMT bonus", blockTime: at(0), asset: withAsset("720.00000000 XMT", "fake.token") }));
      for (const s of sigs) await e.route(s);
    });
    expect(out).toContain("Domain: none");
    expect(out).toContain("insufficient sample");
    expect(out).not.toContain("(null)");
    expect(out).not.toMatch(/domain\s+null/i);
  });
});

describe("phishing detection still fires on genuine evidence", () => {
  it("a TRUSTED token carrying a phishing URL + reward mismatch alerts on the first transfer", async () => {
    const e = scamEngine();
    const sigs = await e.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "scammer2", from: "scammer2", to: "v1", memo: "Claim your $10,000 airdrop on qrcodedynamic.com/x/ now", blockTime: at(0), asset: withAsset("1.0000 XPR", "eosio.token") }));
    const c = e.listCampaigns(10, 0)[0]!;
    expect(c.symbolStatus).toBe("TRUSTED"); // trusted token — but still phishing
    expect(["high-confidence-phishing", "suspicious", "confirmed-malicious"]).toContain(c.classification);
    expect(sigs.length).toBeGreaterThanOrEqual(1);
  });

  it("xprdrops-style bait detects high-confidence phishing on the FIRST transfer", async () => {
    const e = scamEngine();
    const sigs = await e.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "xprdrops", from: "xprdrops", to: "v1", memo: "🔔 Claim your $10,000 worth of $XPR airdrop on qrcodedynamic.com/qckoomb/ ✅", blockTime: at(0), asset: withAsset("1.0000 XPR", "eosio.token") }));
    const c = e.listCampaigns(10, 0)[0]!;
    expect(c.classification).toBe("high-confidence-phishing");
    expect(c.primaryDomain).toBe("qrcodedynamic.com");
    expect(sigs.length).toBeGreaterThanOrEqual(1);
  });
});
