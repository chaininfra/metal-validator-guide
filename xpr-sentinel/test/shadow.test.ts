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
  it("ships with production mode and all prohibited capabilities disabled", () => {
    const c = loadConfig();
    expect(c.pilot.env).toBe("production");
    expect(c.pilot.alertMode).toBe("production");
    expect(c.pilot.alertsEnabled).toBe(true);
    expect(c.pilot.allowTransactionBroadcast).toBe(false);
    expect(c.pilot.allowAutomatedContainment).toBe(false);
    expect(c.pilot.allowAccountBlocking).toBe(false);
    expect(c.pilot.allowContractPause).toBe(false);
    expect(c.pilot.allowAssetMovement).toBe(false);
    expect(c.pilot.domainDirectFetch).toBe(false);
    expect(shadowBanner(c)).toContain("PRODUCTION");
  });

  it("fails closed if any prohibited capability is enabled", () => {
    const a = cfg(); a.pilot.allowTransactionBroadcast = true;
    expect(() => assertSafePilot(a)).toThrow(/FAIL CLOSED/);
    const b = cfg(); b.pilot.allowAutomatedContainment = true;
    expect(() => assertSafePilot(b)).toThrow(/FAIL CLOSED/);
    const c = cfg(); c.pilot.domainDirectFetch = true;
    expect(() => assertSafePilot(c)).toThrow(/FAIL CLOSED/);
  });

  it("fails closed on the new prohibited capabilities (account-block / contract-pause / asset-move)", () => {
    for (const k of ["allowAccountBlocking","allowContractPause","allowAssetMovement"] as const) {
      const c = cfg(); (c.pilot as any)[k] = true;
      expect(() => assertSafePilot(c)).toThrow(/FAIL CLOSED/);
    }
  });

  it("permits startup with the safe defaults", () => {
    expect(() => assertSafePilot(cfg())).not.toThrow();
  });

  it("in shadow mode NEVER wires PagerDuty (production paging), but allows test Telegram/Slack/webhook", () => {
    const c = cfg(); c.pilot.env = "shadow"; c.pilot.alertMode = "test";
    c.alerts.slackWebhookUrl = "https://hooks.slack.com/services/T/B/x";
    c.alerts.pagerduty.routingKey = "R123";
    c.alerts.telegram = { botToken: "bot1:AAA", chatId: "1" };
    c.pilot.testAlertWebhookUrl = "https://test.example/hook";
    const r = new AlertRouter(c, new DetectionState(undefined, undefined, c.detection.windows));
    const names = r.sinkNames();
    // hard safety invariant: no production paging in shadow mode
    expect(names).not.toContain("pagerduty");
    // designated test destinations are permitted
    expect(names).toContain("webhook");
    expect(names).toContain("slack");
    expect(names).toContain("telegram");
  });

  it("in shadow mode with only a test Telegram configured, routes to Telegram (and not PagerDuty)", () => {
    const c = cfg(); c.pilot.env = "shadow"; c.pilot.alertMode = "test";
    c.alerts.telegram = { botToken: "bot1:AAA", chatId: "1" };
    c.alerts.pagerduty.routingKey = "R123";
    const r = new AlertRouter(c, new DetectionState(undefined, undefined, c.detection.windows));
    expect(r.sinkNames()).toContain("telegram");
    expect(r.sinkNames()).not.toContain("pagerduty");
  });

  it("in production mode wires the production sinks", () => {
    const c = cfg();
    c.pilot.env = "production"; c.pilot.alertMode = "live";
    c.alerts.slackWebhookUrl = "https://hooks.slack.com/services/T/B/x";
    const r = new AlertRouter(c, new DetectionState(undefined, undefined, c.detection.windows));
    expect(r.sinkNames()).toContain("slack");
  });
});
