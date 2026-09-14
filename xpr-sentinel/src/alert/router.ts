import type { Config } from "../config";
import type { DetectionState } from "../detect/state";
import type { AlertSignal } from "../detect/engine";
import type { AlertSink } from "./sinks/types";
import { ConsoleSink } from "./sinks/console";
import { JsonLogSink } from "./sinks/jsonlog";
import { WebhookSink, SlackSink, TelegramSink, PagerDutySink } from "./sinks/webhook";
import { buildAlertPayload, type AlertPayload } from "./payload";
import { Logger } from "../util/logger";

export interface AlertMetrics {
  incAlert(severity: string): void;
  incWebhookFailure(sink: string): void;
  inc?(name: string, labels?: Record<string, string>): void;
}

const LOCAL_SINKS = new Set(["console", "jsonlog"]);

export class AlertRouter {
  private sinks: AlertSink[] = [];
  private log: Logger;
  /** last-sent signature per incident to avoid duplicate identical alerts. */
  private lastSig = new Map<string, string>();
  // rate limiting (network delivery only)
  private deliveryTimes: number[] = [];
  private perIncident = new Map<string, number[]>();

  private shadow: boolean;
  constructor(private cfg: Config, private state: DetectionState, private metrics?: AlertMetrics, logger?: Logger) {
    this.log = (logger ?? new Logger()).child("alert");
    const retry = cfg.alerts.retry;
    this.shadow = cfg.pilot.env === "shadow" || cfg.pilot.alertMode === "test";
    if (cfg.alerts.console) this.sinks.push(new ConsoleSink());
    if (cfg.alerts.jsonLog) this.sinks.push(new JsonLogSink());
    if (this.shadow) {
      // SHADOW/TEST: wire ONLY the operator-designated TEST destination(s). PagerDuty is
      // inherently production paging and is NEVER wired in shadow mode. Slack/Telegram/webhook
      // are permitted as the single pilot test channel (operator points them at a test channel).
      if (cfg.pilot.testAlertWebhookUrl) this.sinks.push(new WebhookSink(cfg.pilot.testAlertWebhookUrl, retry));
      if (cfg.alerts.slackWebhookUrl) this.sinks.push(new SlackSink(cfg.alerts.slackWebhookUrl, retry));
      if (cfg.alerts.telegram.botToken && cfg.alerts.telegram.chatId) {
        this.sinks.push(new TelegramSink(cfg.alerts.telegram.botToken, cfg.alerts.telegram.chatId, retry));
      }
      // PagerDuty intentionally excluded in shadow mode.
      this.log.info("alert router in SHADOW/TEST mode — PagerDuty disabled; test destinations only", { sinks: this.sinks.map((s) => s.name) });
    } else {
      if (cfg.alerts.webhookUrl) this.sinks.push(new WebhookSink(cfg.alerts.webhookUrl, retry));
      if (cfg.alerts.slackWebhookUrl) this.sinks.push(new SlackSink(cfg.alerts.slackWebhookUrl, retry));
      if (cfg.alerts.telegram.botToken && cfg.alerts.telegram.chatId) {
        this.sinks.push(new TelegramSink(cfg.alerts.telegram.botToken, cfg.alerts.telegram.chatId, retry));
      }
      if (cfg.alerts.pagerduty.routingKey) this.sinks.push(new PagerDutySink(cfg.alerts.pagerduty.routingKey, retry));
    }
  }

  sinkNames(): string[] {
    return this.sinks.map((s) => s.name);
  }

  /** Global kill switch: when alerts are disabled, NO external delivery occurs. */
  private alertsEnabled(): boolean {
    return this.cfg.pilot.alertsEnabled !== false;
  }

  /** Sliding-window rate limit for NETWORK delivery (local sinks + evidence unaffected). */
  private rateLimited(incidentId: string, nowMs: number): boolean {
    const rl = this.cfg.alerts.rateLimit;
    if (!rl) return false;
    this.deliveryTimes = this.deliveryTimes.filter((t) => t >= nowMs - 60_000);
    if (this.deliveryTimes.length >= rl.maxPerMinute) return true;
    const arr = (this.perIncident.get(incidentId) ?? []).filter((t) => t >= nowMs - 3_600_000);
    this.perIncident.set(incidentId, arr);
    if (arr.length >= rl.maxPerIncidentPerHour) return true;
    return false;
  }
  private recordDelivery(incidentId: string, nowMs: number) {
    this.deliveryTimes.push(nowMs);
    const arr = this.perIncident.get(incidentId) ?? [];
    arr.push(nowMs);
    this.perIncident.set(incidentId, arr);
  }

  /** Route one alert signal to all configured sinks; returns the payload sent. */
  async route(signal: AlertSignal): Promise<AlertPayload> {
    const { payload } = await this.deliver(signal);
    return payload;
  }

  /**
   * Deliver a signal to local sinks (always, for audit) and network sinks (when permitted).
   * `opts.allowNetwork` lets an upstream evidence-aware gate veto network delivery; the
   * router's own kill-switch / dedup / rate-limit remain as secondary gates. Returns whether
   * a network sink actually delivered (for durable notification bookkeeping upstream).
   */
  async deliver(signal: AlertSignal, opts?: { allowNetwork?: boolean }): Promise<{ payload: AlertPayload; deliveredNetwork: boolean }> {
    const payload = buildAlertPayload(signal.incident, signal.triggerEvent, signal.kind, signal.reason, this.state, this.cfg);
    if (this.shadow) payload.reason = `[SHADOW] ${payload.reason}`;
    const sig = `${payload.severity}|${payload.status}|${payload.triggeredRules.join(",")}|${payload.signalKind}`;
    const prev = this.lastSig.get(payload.incidentId);
    this.lastSig.set(payload.incidentId, sig);
    this.metrics?.incAlert(payload.severity);

    const nowMs = Date.now();
    const killed = !this.alertsEnabled();
    const deduped = prev === sig;
    const gateAllows = opts?.allowNetwork !== false; // default true (backward compatible)
    // network delivery gate (upstream policy, kill switch, dedup, rate limit). Local sinks + evidence unaffected.
    let networkAllowed = gateAllows && !killed && !deduped;
    if (networkAllowed && this.rateLimited(payload.incidentId, nowMs)) {
      networkAllowed = false;
      this.metrics?.inc?.("xpr_sentinel_alerts_rate_limited_total");
      this.log.warn("alert network delivery rate-limited (local audit + evidence preserved)", { incidentId: payload.incidentId });
    }
    if (killed) this.metrics?.inc?.("xpr_sentinel_alerts_suppressed_total", { reason: "kill_switch" });

    let deliveredNetwork = false;
    await Promise.all(
      this.sinks.map(async (s) => {
        const isLocal = LOCAL_SINKS.has(s.name);
        if (!isLocal && !networkAllowed) return; // suppressed/deduped/rate-limited/policy network sink
        try {
          await s.send(payload);
          if (!isLocal) deliveredNetwork = true;
        } catch (e) {
          this.metrics?.incWebhookFailure(s.name);
          this.log.warn("alert sink failed", { sink: s.name, error: String(e) });
        }
      }),
    );
    if (deliveredNetwork) this.recordDelivery(payload.incidentId, nowMs);
    return { payload, deliveredNetwork };
  }
}
