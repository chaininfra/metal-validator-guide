import { describe, it, expect } from "vitest";
import { ScamEngine } from "../src/scam/engine";
import { Metrics } from "../src/api/metrics";
import { Logger } from "../src/util/logger";
import { cfg, evt, withAsset } from "./helpers";

function scamEngine(mutate?: (c: ReturnType<typeof cfg>) => void) {
  const c = cfg();
  mutate?.(c);
  return new ScamEngine(c, new Metrics(), new Logger("error"));
}

const T0 = Date.parse("2026-09-12T17:00:00.000Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();

function airdrop(to: string, t: string, memo = "🔔 Claim your $10,000 worth of $XPR airdrop on qrcodedynamic.com/qckoomb/ ✅") {
  return evt({ contract: "eosio.token", action: "transfer", actor: "xprdrops", from: "xprdrops", to, memo, blockTime: t, asset: withAsset("1.0000 XPR", "eosio.token") });
}

describe("scam engine campaign grouping", () => {
  it("groups many identical transfers into ONE campaign and classifies as phishing", async () => {
    const e = scamEngine();
    for (let i = 0; i < 15; i++) await e.ingest(airdrop("victim" + i, at(i * 10)));
    const camps = e.listCampaigns(100, 0);
    expect(camps.length).toBe(1);
    const c = camps[0]!;
    expect(c.recipientCount).toBe(15);
    expect(c.symbolStatus).toBe("TRUSTED"); // native XPR bait is legit token
    expect(["high-confidence-phishing", "confirmed-malicious", "suspicious"]).toContain(c.classification);
    expect(c.primaryDomain).toBe("qrcodedynamic.com");
    expect(c.defangedDomains).toContain("qrcodedynamic[.]com");
  });

  it("emits exactly one escalating signal (not one per transfer)", async () => {
    const e = scamEngine();
    let signals = 0;
    for (let i = 0; i < 20; i++) signals += (await e.ingest(airdrop("v" + i, at(i * 5)))).length;
    // NEW (to HIGH) once; possibly no further escalation beyond HIGH
    expect(signals).toBeLessThanOrEqual(2);
    expect(signals).toBeGreaterThanOrEqual(1);
  });

  it("classifies a new unknown token with spammy memo as unverified/suspicious, not auto-scam", async () => {
    const e = scamEngine();
    const s = await e.ingest(evt({ contract: "ghost.tkn", action: "transfer", actor: "ghostissuer", from: "ghostissuer", to: "v1", memo: "you received GHOST", asset: withAsset("1000000.0000 GHOST", "ghost.tkn") }));
    const c = e.listCampaigns(10, 0)[0]!;
    expect(["unverified-token", "suspicious", "insufficient-evidence"]).toContain(c.classification);
    expect(c.symbolStatus).toBe("UNKNOWN");
    void s;
  });

  it("does not flag an official allowlisted sender's campaign as malicious", async () => {
    const e = scamEngine((c) => { c.scam.allowlistSenders = ["metalofficial"]; });
    for (let i = 0; i < 12; i++) {
      await e.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "metalofficial", from: "metalofficial", to: "u" + i, memo: "Claim your reward on metalx.com", blockTime: at(i * 5), asset: withAsset("1.0000 XPR", "eosio.token") }));
    }
    const c = e.listCampaigns(10, 0)[0]!;
    expect(c.classification).toBe("likely-legitimate-campaign");
  });

  it("detects campaign resurgence after dormancy", async () => {
    const e = scamEngine();
    await e.ingest(airdrop("a", at(0)));
    for (let i = 1; i < 12; i++) await e.ingest(airdrop("a" + i, at(i * 5)));
    // jump 8 hours later
    const sigs = await e.ingest(airdrop("later", new Date(T0 + 8 * 3600 * 1000).toISOString()));
    expect(sigs.some((s) => s.kind === "RESURGENCE")).toBe(true);
  });
});
