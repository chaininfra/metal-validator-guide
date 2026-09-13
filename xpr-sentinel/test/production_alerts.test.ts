import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config";
import { AlertRouter, type AlertMetrics } from "../src/alert/router";
import { DetectionState } from "../src/detect/state";
import type { AlertSignal } from "../src/detect/engine";
import type { Incident } from "../src/types/incidents";

function prodCfg() {
  const c = loadConfig(); // production defaults
  c.alerts.console = false;
  c.alerts.jsonLog = false;
  c.alerts.webhookUrl = "https://example/prod-hook"; // a network sink
  return c;
}
function incident(id: string): Incident {
  const now = new Date().toISOString();
  return { id, chainId: "cid", account: "a", protocol: "proton.swaps", severity: "CRITICAL", score: 100, status: "TENTATIVE", createdAt: now, updatedAt: now, ruleIds: ["XPR-001"], hits: [], scoreBreakdown: {}, actionKeys: [], firstBlockNum: 1, firstTrxId: "t", firstDetectionTime: now, ingestionEndpoint: "x", keyEvents: [] };
}
function sig(id: string): AlertSignal {
  return { incident: incident(id), triggerEvent: null, kind: "NEW", reason: "test" };
}
class FakeSink { name = "webhook"; sent = 0; async send() { this.sent++; } }

function routerWith(c: ReturnType<typeof prodCfg>) {
  const metrics: AlertMetrics = { incAlert() {}, incWebhookFailure() {}, inc() {} };
  const r = new AlertRouter(c, new DetectionState(undefined, undefined, c.detection.windows), metrics);
  const fake = new FakeSink();
  (r as any).sinks = [fake]; // replace with a single controllable network sink
  return { r, fake };
}

describe("production alert delivery", () => {
  it("delivers to a network sink in production mode", async () => {
    const { r, fake } = routerWith(prodCfg());
    await r.route(sig("INC-1"));
    expect(fake.sent).toBe(1);
  });

  it("kill switch (ALERTS_ENABLED=false) suppresses external delivery", async () => {
    const c = prodCfg(); c.pilot.alertsEnabled = false;
    const { r, fake } = routerWith(c);
    await r.route(sig("INC-2"));
    expect(fake.sent).toBe(0);
  });

  it("rate-limits per-incident network delivery (evidence/local unaffected)", async () => {
    const c = prodCfg(); c.alerts.rateLimit = { maxPerMinute: 100, maxPerIncidentPerHour: 2 };
    const { r, fake } = routerWith(c);
    // distinct signatures for the SAME incident (vary rules) so dedup doesn't hide the rate limit
    for (let i = 0; i < 5; i++) {
      const s = sig("INC-3"); s.incident.ruleIds = ["XPR-00" + i];
      await r.route(s);
    }
    expect(fake.sent).toBe(2); // capped at maxPerIncidentPerHour
  });
});
