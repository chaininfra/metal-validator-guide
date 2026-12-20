import { describe, it, expect } from "vitest";
import { NotificationGateway } from "../src/alert/gateway";
import { decideDelivery } from "../src/alert/routing";
import { ScamEngine } from "../src/scam/engine";
import { MemoryStore } from "../src/store/memory";
import { Metrics } from "../src/api/metrics";
import { Logger } from "../src/util/logger";
import type { AlertSignal } from "../src/detect/engine";
import type { Incident, Severity } from "../src/types/incidents";
import { cfg, evt, withAsset } from "./helpers";

// ---------- harness ----------
function harness(mutate?: (c: ReturnType<typeof cfg>) => void) {
  const c = cfg(); // production defaults: env=production, alertMode=production, alertsEnabled=true
  mutate?.(c);
  const store = new MemoryStore();
  const metrics = new Metrics();
  let sends = 0;
  let failN = 0;
  const gateway = new NotificationGateway({
    cfg: c, store, metrics, logger: new Logger("error"),
    deliverProtocol: async (_s, allow) => { if (!allow) return false; if (failN > 0) { failN--; throw new Error("net fail"); } sends++; return true; },
    deliverScam: async () => { if (failN > 0) { failN--; throw new Error("net fail"); } sends++; return true; },
  });
  const scam = new ScamEngine(c, metrics, new Logger("error"));
  scam.setRecorder((cm, kind) => gateway.handleScam(cm, kind).then(() => undefined));
  return { c, store, metrics, gateway, scam, telegram: () => sends, failNext: (n: number) => { failN = n; }, store2: () => new NotificationGateway({ cfg: c, store, metrics, deliverProtocol: async (_s, a) => (a ? (sends++, true) : false), deliverScam: async () => (sends++, true) }) };
}

let idc = 0;
function protoSignal(severity: Severity, ruleIds: string[], opts?: { kind?: AlertSignal["kind"]; trx?: string }): AlertSignal {
  const now = "2026-09-13T07:00:00.000Z";
  const inc: Incident = {
    id: "INC-" + (++idc), chainId: "cid", account: "acctx", protocol: "lending.loan", severity, score: 100,
    status: "TENTATIVE", createdAt: now, updatedAt: now, ruleIds,
    hits: ruleIds.map((r) => ({ ruleId: r, title: r, severity, scoreKey: null, detail: "d", evidenceSeqs: [], account: "acctx", protocol: "lending.loan" })),
    scoreBreakdown: Object.fromEntries(ruleIds.map((r) => [r, 50])), actionKeys: [],
    firstBlockNum: 1, firstTrxId: opts?.trx ?? "tx" + idc, firstDetectionTime: now, ingestionEndpoint: "x", keyEvents: [],
  };
  return { incident: inc, triggerEvent: null, kind: opts?.kind ?? "NEW", reason: "test" };
}

const T0 = Date.parse("2026-09-13T00:00:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

// ---------- routing policy unit ----------
describe("routing policy (versioned, reason-coded)", () => {
  it("CRITICAL always delivers immediately", () => {
    expect(decideDelivery({ category: "protocol", severity: "CRITICAL", hasProtocolInvariant: false, isAccountOrGovernanceSecurity: false, independentSignalCount: 1, actionable: false }).deliverNow).toBe(true);
  });
  it("HIGH protocol delivers only when supported (invariant / governance / >=2 signals)", () => {
    expect(decideDelivery({ category: "protocol", severity: "HIGH", hasProtocolInvariant: true, isAccountOrGovernanceSecurity: false, independentSignalCount: 1, actionable: false }).deliverNow).toBe(true);
    expect(decideDelivery({ category: "protocol", severity: "HIGH", hasProtocolInvariant: false, isAccountOrGovernanceSecurity: false, independentSignalCount: 1, actionable: false }).deliverNow).toBe(false);
  });
  it("MEDIUM scam delivers only with real evidence, not on confidence/risk-indicators alone", () => {
    const base = { category: "scam" as const, severity: "MEDIUM", knownMaliciousDomain: false, deceptiveUrl: false, impersonation: false, credentialOrWalletRequest: false, coordinatedDistribution: false, recipientThresholdMet: false, materialValueMismatch: false, independentSignalCount: 1 };
    expect(decideDelivery(base).deliverNow).toBe(false);
    expect(decideDelivery({ ...base, deceptiveUrl: true }).deliverNow).toBe(true);
  });
});

// ---------- protocol acceptance gates ----------
describe("protocol routing + persistence", () => {
  it("nobreed-style CRITICAL negative-withdraw delivers immediately and is persisted", async () => {
    const h = harness();
    const r = await h.gateway.handleProtocol(protoSignal("CRITICAL", ["XPR-001"]));
    expect(r.delivered).toBe(true);
    expect(r.persisted).toBe(true);
    expect(h.telegram()).toBe(1);
    const dets = await h.store.listDetections({ category: "protocol" });
    expect(dets[0]!.routingDecision).toBe("delivered");
  });

  it("governance / contract-code (XPR-011) HIGH delivers (never suppressed by context)", async () => {
    const h = harness();
    const r = await h.gateway.handleProtocol(protoSignal("HIGH", ["XPR-011"]));
    expect(r.delivered).toBe(true);
  });

  it("unsupported HIGH (single non-invariant signal) is persisted but NOT delivered", async () => {
    const h = harness();
    const r = await h.gateway.handleProtocol(protoSignal("HIGH", ["XPR-007"])); // fresh-account behavioral, single signal
    expect(r.delivered).toBe(false);
    expect(r.routingDecision).toBe("persist_only");
    const dets = await h.store.listDetections({ routingDecision: "persist_only" });
    expect(dets.length).toBe(1); // searchable/auditable
  });

  it("SHIP/Hyperion overlap → one detection and one notification", async () => {
    const h = harness();
    const sig = protoSignal("CRITICAL", ["XPR-001"], { trx: "sameTrx" });
    await h.gateway.handleProtocol(sig);
    await h.gateway.handleProtocol(sig); // same detection id (overlap)
    expect(h.telegram()).toBe(1);
    expect((await h.store.listDetections({})).length).toBe(1);
  });

  it("restart/reconnect does not resend a delivered alert", async () => {
    const h = harness();
    const sig = protoSignal("CRITICAL", ["XPR-001"], { trx: "restartTrx" });
    await h.gateway.handleProtocol(sig);
    expect(h.telegram()).toBe(1);
    const g2 = h.store2(); // new gateway, SAME store (simulated restart, fresh memory)
    await g2.handleProtocol(sig);
    expect(h.telegram()).toBe(1); // durable notification ledger prevents resend
  });

  it("notification failure is recorded and retried safely without duplicates", async () => {
    const h = harness();
    h.failNext(1); // first delivery throws
    const sig = protoSignal("CRITICAL", ["XPR-001"], { trx: "retryTrx" });
    const r1 = await h.gateway.handleProtocol(sig);            // attempt 1 fails
    const id = r1.detectionId;
    expect((await h.store.getNotification(id, "telegram"))?.status).toBe("failed");
    await h.gateway.handleProtocol(sig);                       // retry succeeds (same detection id)
    expect((await h.store.getNotification(id, "telegram"))?.status).toBe("delivered");
    expect(h.telegram()).toBe(1); // exactly one successful send, no duplicate
  });
});

// ---------- scam acceptance gates (real engine + gateway) ----------
describe("scam routing + persistence (evidence-aware)", () => {
  it("corrected XMT (verified, liquid; 1 recipient; no URL) is persisted but NOT sent to Telegram", async () => {
    const h = harness();
    await h.scam.ingest(evt({ contract: "xtokens", action: "transfer", actor: "metallicus", from: "metallicus", to: "u1", memo: "thanks for using Metal", blockTime: at(0), asset: withAsset("720.00000000 XMT", "xtokens") }));
    expect(h.telegram()).toBe(0);
    const dets = await h.store.listDetections({ category: "scam" });
    expect(dets.length).toBeGreaterThanOrEqual(1);
    expect(dets[0]!.severity).toBe("INFORMATIONAL");
    expect(dets[0]!.routingDecision).toBe("persist_only");
  });

  it("xprdrops-style bait delivers immediate high-confidence phishing on the FIRST transfer", async () => {
    const h = harness();
    await h.scam.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "xprdrops", from: "xprdrops", to: "v1", memo: "🔔 Claim your $10,000 worth of $XPR airdrop on qrcodedynamic.com/qckoomb/ ✅", blockTime: at(0), asset: withAsset("1.0000 XPR", "eosio.token") }));
    expect(h.telegram()).toBe(1);
    const dets = await h.store.listDetections({ category: "scam" });
    expect(dets.some((d) => d.classification === "high-confidence-phishing" && d.routingDecision === "delivered")).toBe(true);
  });

  it("cross-contract counterfeit XMT is delivered (impersonation is hard evidence)", async () => {
    const h = harness();
    await h.scam.ingest(evt({ contract: "fake.token", action: "transfer", actor: "impostor", from: "impostor", to: "v1", memo: "XMT bonus", blockTime: at(0), asset: withAsset("720.00000000 XMT", "fake.token") }));
    expect(h.telegram()).toBe(1);
  });

  it("a TRUSTED token carrying a phishing URL still alerts", async () => {
    const h = harness();
    await h.scam.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "scammer2", from: "scammer2", to: "v1", memo: "Claim your $10,000 airdrop on qrcodedynamic.com/x/", blockTime: at(0), asset: withAsset("1.0000 XPR", "eosio.token") }));
    expect(h.telegram()).toBe(1);
  });

  it("expected lending/DEX/bridge activity (trusted tokens, no memo) creates NO campaign spam", async () => {
    const h = harness();
    // trusted-token transfers with no memo are not candidates -> no campaigns, no Telegram
    await h.scam.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "lending.loan", from: "lending.loan", to: "borrower1", blockTime: at(0), asset: withAsset("500.0000 XPR", "eosio.token") }));
    await h.scam.ingest(evt({ contract: "xtokens", action: "transfer", actor: "someuser", from: "someuser", to: "proton.swaps", blockTime: at(1), asset: withAsset("10.00000000 XMT", "xtokens") }));
    await h.scam.ingest(evt({ contract: "xmd.token", action: "transfer", actor: "metallicus", from: "metallicus", to: "u9", blockTime: at(2), asset: withAsset("100.000000 XMD", "xmd.token") }));
    expect(h.telegram()).toBe(0);
    expect((await h.store.listDetections({ category: "scam" })).length).toBe(0);
  });

  it("scam SHIP/Hyperion overlap on the same campaign state → one detection, one send", async () => {
    const h = harness();
    // Build one campaign snapshot (no recorder), then hand the SAME state to the gateway twice
    // (as the two sources would): the source-independent detection id dedups it.
    const plain = new ScamEngine(h.c, new Metrics(), new Logger("error"));
    await plain.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "xprdrops", from: "xprdrops", to: "v1", memo: "🔔 Claim your $10,000 worth of $XPR airdrop on qrcodedynamic.com/qckoomb/ ✅", blockTime: at(0), asset: withAsset("1.0000 XPR", "eosio.token") }));
    const camp = plain.listCampaigns(1, 0)[0]!;
    await h.gateway.handleScam(camp, "NEW");
    await h.gateway.handleScam(camp, "NEW"); // overlap / restart replay of identical state
    expect(h.telegram()).toBe(1);
    expect((await h.store.listDetections({ category: "scam" })).length).toBe(1);
  });
});
