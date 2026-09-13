import { describe, it, expect } from "vitest";
import { loadConfig, assertSafePilot, shadowBanner } from "../src/config";
import { AlertRouter } from "../src/alert/router";
import { DetectionState } from "../src/detect/state";

function cfg() {
  const c = loadConfig();
  c.alerts.console = false;
  c.alerts.jsonLog = false;
  return c;
}

describe("shadow-mode controls", () => {
  it("defaults to shadow + test mode", () => {
    const c = loadConfig();
    expect(c.pilot.env).toBe("shadow");
    expect(c.pilot.alertMode).toBe("test");
    expect(c.pilot.allowTransactionBroadcast).toBe(false);
    expect(c.pilot.allowAutomatedContainment).toBe(false);
    expect(c.pilot.domainDirectFetch).toBe(false);
    expect(shadowBanner(c)).toContain("SHADOW");
  });

  it("fails closed if any prohibited capability is enabled", () => {
    const a = cfg(); a.pilot.allowTransactionBroadcast = true;
    expect(() => assertSafePilot(a)).toThrow(/FAIL CLOSED/);
    const b = cfg(); b.pilot.allowAutomatedContainment = true;
    expect(() => assertSafePilot(b)).toThrow(/FAIL CLOSED/);
    const c = cfg(); c.pilot.domainDirectFetch = true;
    expect(() => assertSafePilot(c)).toThrow(/FAIL CLOSED/);
  });

  it("permits startup with the safe defaults", () => {
    expect(() => assertSafePilot(cfg())).not.toThrow();
  });

  it("in shadow/test mode never wires production responder sinks", () => {
    const c = cfg();
    // even with prod secrets configured...
    c.alerts.slackWebhookUrl = "https://hooks.slack.com/services/T/B/x";
    c.alerts.pagerduty.routingKey = "R123";
    c.alerts.telegram = { botToken: "bot1:AAA", chatId: "1" };
    c.pilot.testAlertWebhookUrl = "https://test.example/hook";
    const r = new AlertRouter(c, new DetectionState(undefined, undefined, c.detection.windows));
    const names = r.sinkNames();
    expect(names).not.toContain("slack");
    expect(names).not.toContain("pagerduty");
    expect(names).not.toContain("telegram");
    expect(names).toContain("webhook"); // the test webhook only
  });

  it("in production mode wires the production sinks", () => {
    const c = cfg();
    c.pilot.env = "production"; c.pilot.alertMode = "live";
    c.alerts.slackWebhookUrl = "https://hooks.slack.com/services/T/B/x";
    const r = new AlertRouter(c, new DetectionState(undefined, undefined, c.detection.windows));
    expect(r.sinkNames()).toContain("slack");
  });
});
