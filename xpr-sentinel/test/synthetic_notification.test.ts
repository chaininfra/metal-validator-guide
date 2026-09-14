import { describe, it, expect } from "vitest";
import { NotificationGateway } from "../src/alert/gateway";
import { formatSyntheticTest } from "../src/alert/format";
import { MemoryStore } from "../src/store/memory";
import { Metrics } from "../src/api/metrics";
import { Logger } from "../src/util/logger";
import { cfg } from "./helpers";

function harness() {
  const c = cfg(); // production defaults (env=production, alertMode=production, alertsEnabled=true)
  const store = new MemoryStore();
  const metrics = new Metrics();
  let sent = 0;
  const gateway = new NotificationGateway({
    cfg: c, store, metrics, logger: new Logger("error"),
    deliverSyntheticTest: async () => { sent++; return true; },
  });
  return { c, store, metrics, gateway, sent: () => sent };
}
const tid = () => `synthtest-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

describe("synthetic notification test — cannot be mistaken for a real incident", () => {
  it("the message carries NO severity/status/contract/block/initiator/transaction", () => {
    const msg = formatSyntheticTest({ testId: "synthtest-abc", environment: "production", generatedAtUtc: "2026-09-14T22:00:00.000Z", channels: ["telegram"] });
    expect(msg).toContain("🧪 SENTINEL TEST — NO BLOCKCHAIN ACTIVITY");
    expect(msg).toContain("No transaction was observed and no response is required.");
    expect(msg).toContain("Environment: production");
    expect(msg).toContain("Test ID: synthtest-abc");
    expect(msg).toContain("Channels tested: telegram");
    // forbidden operational framing
    expect(msg).not.toMatch(/CRITICAL|HIGH|MEDIUM/);
    expect(msg).not.toMatch(/TENTATIVE|IRREVERSIBLE/);
    expect(msg).not.toMatch(/proton\.swaps|lending\.loan|eosio\.token|contract/i);
    expect(msg).not.toMatch(/Block\s*[:/]|block 0/i);
    // no attribution/tx FIELDS (labels), and no tx-hash — but the "No transaction was observed"
    // reassurance sentence is required and legitimately contains the word "transaction".
    expect(msg).not.toMatch(/^(Initiator|Transaction|Attribution|Origin|Recipient|Transfer)\s*:/mi);
    expect(msg).not.toMatch(/\b[0-9a-f]{32,}\b/i); // no transaction id / hash
    expect(msg).not.toMatch(/incident/i);
  });

  it("delivers via the real gateway path and stores a notification-TEST audit record", async () => {
    const h = harness();
    const t = tid();
    const res = await h.gateway.handleSyntheticTest({ testId: t, environment: "production", channels: ["telegram"] });
    expect(res.deliveryResult).toBe("delivered");
    expect(h.sent()).toBe(1);
    const tests = await h.store.listNotificationTests(10);
    expect(tests.map((x) => x.testId)).toContain(t);
  });

  it("NEVER creates a detection, notification-ledger row, or evidence — no correlation/lifecycle", async () => {
    const h = harness();
    const t = tid();
    await h.gateway.handleSyntheticTest({ testId: t, environment: "production", channels: ["telegram"] });
    expect(await h.store.countDetections({})).toBe(0);          // not a detection
    expect(await h.store.getDetection(t)).toBeNull();           // id is not a detection id
    expect(await h.store.getNotification(t, "telegram")).toBeNull(); // not in the detection notifications ledger
    expect((await h.store.listDetections({})).length).toBe(0);
  });

  it("does NOT touch alert/detection/severity metrics; uses only the dedicated test counter", async () => {
    const h = harness();
    await h.gateway.handleSyntheticTest({ testId: tid(), environment: "production", channels: ["telegram"] });
    const m = h.metrics.render();
    expect(m).toContain("xpr_sentinel_notification_tests_total");
    expect(m).not.toContain("xpr_sentinel_alerts_total");
    expect(m).not.toContain("xpr_sentinel_detections_persisted_total");
    expect(m).not.toContain("xpr_sentinel_routing_decisions_total");
  });

  it("rejects a non-namespaced id and CANNOT collide with real detection idempotency keys", async () => {
    const h = harness();
    // must be namespaced
    await expect(h.gateway.handleSyntheticTest({ testId: "det:cid:protocol:x", environment: "production", channels: ["telegram"] })).rejects.toThrow(/synthtest/);
    // synthetic ids are disjoint from detection ids by construction
    const t = tid();
    expect(t.startsWith("synthtest-")).toBe(true);
    expect(t.startsWith("det:")).toBe(false);
    // a synthetic test and a real detection with the same string live in SEPARATE stores:
    await h.gateway.handleSyntheticTest({ testId: t, environment: "production", channels: ["telegram"] });
    await h.store.recordDetection({
      id: t, chainId: "c", category: "scam", subjectId: "CMP-x", campaignKey: null, signalKind: "NEW",
      detectedAt: "2026-09-14T00:00:00Z", blockNum: 1, trxId: "tx", actionOrdinal: null, globalSequence: null,
      account: "a", contract: "eosio.token", action: "transfer", token: null, ruleIds: [], ruleVersions: {},
      severity: "INFORMATIONAL", classification: "x", confidence: 0, score: 0, scoreBreakdown: {}, signals: [],
      routingDecision: "persist_only", routingReason: "r", routingPolicyVersion: "v", recipientCount: 1,
      eventCount: 1, dedupOf: null, supersedes: null, evidence: {}, sourceEvent: {},
    });
    // both exist independently; the synthetic test did not become a detection and vice-versa
    expect((await h.store.listNotificationTests(10)).map((x) => x.testId)).toContain(t);
    expect(await h.store.getDetection(t)).not.toBeNull(); // separate table; no interference
  });

  it("honors shadow mode / kill switch (no production Telegram) and still records the audit", async () => {
    const shadow = harness();
    shadow.c.pilot.env = "shadow";
    const r1 = await shadow.gateway.handleSyntheticTest({ testId: tid(), environment: "shadow", channels: ["telegram"] });
    expect(r1.deliveryResult).toBe("shadow_local_only");
    expect(shadow.sent()).toBe(0);

    const killed = harness();
    killed.c.pilot.alertsEnabled = false;
    const r2 = await killed.gateway.handleSyntheticTest({ testId: tid(), environment: "production", channels: ["telegram"] });
    expect(r2.deliveryResult).toBe("suppressed_kill_switch");
    expect(killed.sent()).toBe(0);
    expect((await killed.store.listNotificationTests(10)).length).toBe(1); // audit still recorded
  });
});
