import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NotificationGateway } from "../src/alert/gateway";
import { ScamEngine } from "../src/scam/engine";
import { MemoryStore } from "../src/store/memory";
import { Metrics } from "../src/api/metrics";
import { Logger } from "../src/util/logger";
import { formatTelegramAlert } from "../src/alert/format";
import { enrichDetectionAttribution } from "../src/detect/enrich";
import type { TraceAction, Attribution } from "../src/detect/attribution";
import type { DetectionRecord } from "../src/store/types";
import { cfg, evt, withAsset } from "./helpers";

const fx = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/alcor-swap-b9be824f.json"), "utf8"));
const ALCOR_TRACE: TraceAction[] = fx.trace;

function harness(mutate?: (c: ReturnType<typeof cfg>) => void) {
  const c = cfg();
  mutate?.(c);
  const store = new MemoryStore();
  const metrics = new Metrics();
  let sends = 0;
  const gateway = new NotificationGateway({
    cfg: c, store, metrics, logger: new Logger("error"),
    deliverProtocol: async (_s, a) => (a ? (sends++, true) : false),
    deliverScam: async () => (sends++, true),
  });
  const scam = new ScamEngine(c, metrics, new Logger("error"));
  scam.setRecorder((cm, kind) => gateway.handleScam(cm, kind).then(() => undefined));
  return { c, store, gateway, scam, telegram: () => sends };
}

const T0 = Date.parse("2026-09-14T00:18:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

// Build a loan.token transfer FROM swap.alcor with the full Alcor trace attached (ord 18).
function alcorLoanTransfer(to: string, t: string, memo = "Swap tokenOut - Pool ID #591") {
  const e = evt({ contract: "loan.token", action: "transfer", actor: "swap.alcor", from: "swap.alcor", to, memo, blockTime: t, actionOrdinal: 18, creatorActionOrdinal: 17, asset: withAsset("5.2150 LOAN", "loan.token") });
  e.trace = ALCOR_TRACE;
  return e;
}

describe("7 + 12. expected Alcor settlement (deterministic memo, trusted token) is NOT a campaign", () => {
  it("single recipient → INFORMATIONAL, persisted, not delivered; initiator attributed to root (not swap.alcor)", async () => {
    const h = harness();
    await h.scam.ingest(alcorLoanTransfer("ammu", at(0)));
    expect(h.telegram()).toBe(0);
    const dets = await h.store.listDetections({ category: "scam" });
    expect(dets.length).toBe(1);
    const d = dets[0]!;
    expect(d.severity).toBe("INFORMATIONAL");
    expect(d.routingDecision).toBe("persist_only");
    const attr = d.attribution as unknown as Attribution;
    expect(attr.initiator).toBe("ammk@active");          // root xminers::mine, NOT swap.alcor
    expect(attr.transferFrom).toBe("swap.alcor");
    expect(attr.transferTo).toBe("ammu");
    expect(attr.rootContract).toBe("xminers");
  });

  it("many recipients with the SAME deterministic memo (trusted token, no malicious indicator) stays INFORMATIONAL", async () => {
    const h = harness();
    for (let i = 0; i < 15; i++) await h.scam.ingest(alcorLoanTransfer("user" + i, at(i * 30)));
    expect(h.telegram()).toBe(0); // expected protocol behavior, not campaign spam
    const dets = await h.store.listDetections({ category: "scam" });
    expect(dets.every((d) => d.routingDecision === "persist_only")).toBe(true);
    expect(dets.every((d) => d.severity === "INFORMATIONAL")).toBe(true);
  });
});

describe("8. Alcor-routed transfer WITH genuine phishing evidence still alerts", () => {
  it("delivers when the memo carries a deceptive URL + reward mismatch", async () => {
    const h = harness();
    const e = alcorLoanTransfer("victim", at(0), "Claim your $10,000 bonus at loan-airdrop.click/x");
    await h.scam.ingest(e);
    expect(h.telegram()).toBe(1); // hard evidence (URL/reward) overrides trusted context
  });
});

describe("13. severity/evidence policy prevents unsupported HIGH-at-low-confidence", () => {
  it("identical memo alone (1 recipient, no other signal) never reaches HIGH; stays INFORMATIONAL", async () => {
    const h = harness();
    await h.scam.ingest(alcorLoanTransfer("solo", at(0)));
    const d = (await h.store.listDetections({ category: "scam" }))[0]!;
    expect(["INFORMATIONAL"]).toContain(d.severity);
    expect(d.severity).not.toBe("HIGH");
  });
});

describe("9 + 11. structured Telegram format (synthetic; no on-chain tx needed)", () => {
  const attribution: Attribution = {
    initiator: "ammk@active", method: "contract-generated inline action", confidence: 0.85,
    rootContract: "xminers", rootAction: "mine", rootAuthorizations: ["ammk@active"], inlinePath: [1, 3, 7, 14, 17, 18],
    executingReceiver: "loan.token", transferFrom: "swap.alcor", transferTo: "ammu",
    transferAuthorizer: "swap.alcor@active", transferOrigin: "contract-generated-inline", ambiguityReason: null,
  };

  it("HIGH alert includes initiator, transfer, recipient, block, UTC, and a clickable explorer link", () => {
    const text = formatTelegramAlert({
      headline: "HIGH — Phishing campaign",
      attribution,
      origin: "xminers::mine",
      transferFrom: "swap.alcor", transferTo: "ammu",
      asset: "5.2150 LOAN@loan.token [TRUSTED]",
      recipient: "ammu",
      campaign: { events: 12, recipients: 8, windowMin: 15 },
      evidence: ["deceptive URL loan-airdrop.click", "repeated distribution"],
      confidence: 0.78, blockNum: 403309883, utc: "2026-09-14T00:18:00.500Z",
      explorerTxUrl: "https://explorer.xprnetwork.org/transaction/b9be824f",
      hasUrlEvidence: true,
    });
    expect(text).toContain("Initiator: ammk@active");
    expect(text).toContain("Attribution: contract-generated inline action");
    expect(text).toContain("Transfer: swap.alcor → ammu");
    expect(text).toContain("Recipient: ammu");
    expect(text).toContain("Block/UTC: 403309883");
    expect(text).toContain("https://explorer.xprnetwork.org/transaction/b9be824f");
    expect(text).toContain("Campaign: 12 events · 8 recipients · 15m window");
    expect(text).toContain("loan-airdrop[.]click"); // domain defanged in descriptive text
    expect(text).not.toContain("(null)");
    expect(text).toContain("Do not open the linked domain"); // URL present -> URL guidance
  });

  it("missing domain renders as none/omitted (never (null)); no URL guidance when no URL", () => {
    const text = formatTelegramAlert({
      headline: "MEDIUM — Suspicious token campaign",
      attribution: { ...attribution, method: "unresolved", initiator: null },
      transferFrom: "swap.alcor", transferTo: "ammu",
      asset: "5.2150 LOAN@loan.token [TRUSTED]",
      rate: { perMinute: 0, insufficientSample: true, events: 1, windowMin: 0 },
      evidence: ["Identical/near-identical memo"],
      hasUrlEvidence: false,
    });
    expect(text).not.toContain("(null)");
    expect(text).not.toMatch(/domain\s*null/i);
    expect(text).toContain("Initiator: unresolved");
    expect(text).toContain("Rate: insufficient sample");
    expect(text).not.toContain("Do not open the linked domain");
  });
});

describe("15. attribution enrichment does not resend an existing alert", () => {
  it("appends a linked enrichment without a new notification", async () => {
    const store = new MemoryStore();
    // a persisted detection that was delivered, with UNRESOLVED attribution (Hyperion single-action)
    const rec: DetectionRecord = {
      id: "det:test:enrich", chainId: "c", category: "scam", subjectId: "CMP-x", campaignKey: null,
      signalKind: "NEW", detectedAt: at(0), blockNum: 1, trxId: fx.trxId, actionOrdinal: 18, globalSequence: null,
      account: "swap.alcor", contract: "loan.token", action: "transfer",
      token: { contract: "loan.token", symbol: "LOAN", precision: 4 }, ruleIds: [], ruleVersions: {},
      severity: "HIGH", classification: "suspicious", confidence: 0.7, score: 70, scoreBreakdown: {}, signals: [],
      routingDecision: "delivered", routingReason: "high_scam_supported", routingPolicyVersion: "x",
      recipientCount: 1, eventCount: 1, dedupOf: null, supersedes: null, evidence: {}, sourceEvent: {},
      attribution: { method: "unresolved", initiator: null },
    };
    await store.recordDetection(rec);
    await store.beginNotification(rec.id, "telegram", 3);
    await store.completeNotification(rec.id, "telegram", "delivered");

    const resolved = await enrichDetectionAttribution(
      { store, fetchTrace: async () => ALCOR_TRACE },
      rec.id,
    );
    expect(resolved?.initiator).toBe("ammk@active");
    // enrichment appended, original detection unchanged, notification NOT re-sent
    const enr = await store.listEnrichments(rec.id);
    expect(enr.length).toBe(1);
    const det = await store.getDetection(rec.id);
    expect((det!.attribution as any).method).toBe("unresolved"); // immutable original untouched
    const notif = await store.getNotification(rec.id, "telegram");
    expect(notif!.attempts).toBe(1); // no extra send
  });
});
