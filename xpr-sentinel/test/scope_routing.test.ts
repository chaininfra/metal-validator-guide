import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NotificationGateway } from "../src/alert/gateway";
import { ScamEngine } from "../src/scam/engine";
import { MemoryStore } from "../src/store/memory";
import { Metrics } from "../src/api/metrics";
import { Logger } from "../src/util/logger";
import { ServiceScopeRegistry } from "../src/alert/scope";
import { attributeAction, type TraceAction } from "../src/detect/attribution";
import { cfg, evt, withAsset } from "./helpers";

const fx = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/alcor-swapin-41a1c16e.json"), "utf8"));
const TRACE: TraceAction[] = fx.trace;

function harness(flagged: string[] = []) {
  const c = cfg();
  const store = new MemoryStore();
  const metrics = new Metrics();
  let sends = 0;
  const flaggedSet = new Set(flagged);
  const gateway = new NotificationGateway({
    cfg: c, store, metrics, logger: new Logger("error"),
    routingContext: { scope: new ServiceScopeRegistry(), isFlaggedCluster: (a) => !!a && flaggedSet.has(a) },
    deliverProtocol: async (_s, a) => (a ? (sends++, true) : false),
    deliverScam: async () => (sends++, true),
  });
  const scam = new ScamEngine(c, metrics, new Logger("error"));
  scam.setRecorder((cm, kind) => gateway.handleScam(cm, kind).then(() => undefined));
  return { c, store, gateway, scam, telegram: () => sends, flag: (a: string) => flaggedSet.add(a) };
}

const T0 = Date.parse("2026-09-14T00:18:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

// The exact production transfer: ammu -> swap.alcor 0.7443 XPR, Alcor swap-input memo with "0.0000".
function alcorSwapIn(t: string) {
  const e = evt({ contract: "eosio.token", action: "transfer", actor: "ammu", from: "ammu", to: "swap.alcor", memo: "swapexactin#4652#ammu#0.0000 RC@coinroyale25#0", blockTime: t, actionOrdinal: 6, creatorActionOrdinal: 3, asset: withAsset("0.7443 XPR", "eosio.token") });
  e.trace = TRACE;
  return e;
}

describe("1+2+3. the 0.0000 false-domain regression", () => {
  it("the exact ammu→swap.alcor swap-input does NOT page Telegram, and extracts no domain", async () => {
    const h = harness();
    await h.scam.ingest(alcorSwapIn(at(0)));
    await h.scam.ingest(alcorSwapIn(at(0))); // the tx contains the transfer twice (ord 6 + ord 9)
    expect(h.telegram()).toBe(0);
    const dets = await h.store.listDetections({ category: "scam" });
    expect(dets.length).toBeGreaterThanOrEqual(1);
    const d = dets[0]!;
    expect(d.severity).toBe("INFORMATIONAL");           // 2 events / 1 recipient / no domain -> not a campaign
    expect(d.routingDecision).toBe("persist_only");     // persisted + available for correlation
    expect(d.signals.join(",")).not.toMatch(/External claim URL|Untrusted domain/);
    const attr = d.attribution as any;
    // Full SHIP trace resolves the initiator to the ROOT (xminers::mine, ammk), not ammu or swap.alcor
    const a = attributeAction(TRACE, 6, { from: "ammu", to: "swap.alcor" });
    expect(a.rootContract).toBe("xminers");
    expect(a.initiator).toBe("ammk@active");
    expect(attr.initiator ?? a.initiator).toBe("ammk@active");
  });
});

describe("6. attribution of this transfer (inline under xminers, not a direct ammu transfer)", () => {
  it("initiator is the root authorizer ammk@active; from=ammu is NOT the initiator", () => {
    const a = attributeAction(TRACE, 6, { from: "ammu", to: "swap.alcor" });
    expect(a.method).toBe("contract-generated inline action");
    expect(a.initiator).toBe("ammk@active");
    expect(a.transferFrom).toBe("ammu");
    expect(a.transferTo).toBe("swap.alcor");
  });
  it("a genuinely direct root-authorized transfer attributes to its own authorizer", () => {
    const direct: TraceAction[] = [{ actionOrdinal: 1, creatorActionOrdinal: 0, account: "eosio.token", name: "transfer", receiver: "eosio.token", authorization: [{ actor: "alice", permission: "active" }] }];
    const a = attributeAction(direct, 1, { from: "alice", to: "bob" });
    expect(a.method).toBe("direct root authorization");
    expect(a.initiator).toBe("alice@active");
  });
});

describe("4. genuine phishing routed through Alcor still pages", () => {
  it("a real phishing URL + reward on a swap.alcor-linked transfer is delivered regardless of scope", async () => {
    const h = harness();
    await h.scam.ingest(evt({ contract: "coinroyale25", action: "transfer", actor: "swap.alcor", from: "swap.alcor", to: "victim", memo: "Claim your $10,000 airdrop at claim-xpr.click/go", blockTime: at(0), asset: withAsset("1000.0000 RC", "coinroyale25") }));
    expect(h.telegram()).toBe(1); // genuine phishing (users targeted) overrides third-party scope
  });
});

describe("5. cross-scope escalation — funds from a core exploit routed through Alcor", () => {
  it("an Alcor transfer involving a flagged exploit account (nobreed) still alerts", async () => {
    const h = harness(["nobreed"]);
    // nobreed sends a token through the Alcor router; low intrinsic scam evidence, but cross-scope
    await h.scam.ingest(evt({ contract: "coinroyale25", action: "transfer", actor: "nobreed", from: "nobreed", to: "swap.alcor", memo: "deposit", blockTime: at(0), asset: withAsset("500.0000 RC", "coinroyale25") }));
    await h.scam.ingest(evt({ contract: "coinroyale25", action: "transfer", actor: "nobreed", from: "nobreed", to: "swap.alcor", memo: "deposit", blockTime: at(60), asset: withAsset("500.0000 RC", "coinroyale25") }));
    expect(h.telegram()).toBeGreaterThanOrEqual(1); // cross_scope_core_impact
    const dets = await h.store.listDetections({ category: "scam" });
    expect(dets.some((d) => d.routingReason === "cross_scope_core_impact")).toBe(true);
  });
});

describe("7. correlated URL-derived signals are not counted as independent", () => {
  it("one URL contributes one domain signal, not three", async () => {
    const h = harness();
    await h.scam.ingest(evt({ contract: "ghost.tkn", action: "transfer", actor: "scammer", from: "scammer", to: "v1", memo: "visit evil-airdrop.click now", blockTime: at(0), asset: withAsset("1.0000 GHOST", "ghost.tkn") }));
    const d = (await h.store.listDetections({ category: "scam" }))[0]!;
    const domainSignals = d.signals.filter((s) => /External claim URL|Untrusted domain|Known-malicious domain/.test(s));
    expect(domainSignals.length).toBeLessThanOrEqual(1); // deduplicated by artifact
  });
});
