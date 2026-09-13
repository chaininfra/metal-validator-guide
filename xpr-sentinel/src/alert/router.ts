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
}

export class AlertRouter {
  private sinks: AlertSink[] = [];
  private log: Logger;
  /** last-sent signature per incident to avoid duplicate identical alerts. */
  private lastSig = new Map<string, string>();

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

  /** Route one alert signal to all configured sinks; returns the payload sent. */
  async route(signal: AlertSignal): Promise<AlertPayload> {
    const payload = buildAlertPayload(signal.incident, signal.triggerEvent, signal.kind, signal.reason, this.state, this.cfg);
    if (this.shadow) payload.reason = `[SHADOW] ${payload.reason}`;
    const sig = `${payload.severity}|${payload.status}|${payload.triggeredRules.join(",")}|${payload.signalKind}`;
    const prev = this.lastSig.get(payload.incidentId);
    this.lastSig.set(payload.incidentId, sig);

    this.metrics?.incAlert(payload.severity);

    await Promise.all(
      this.sinks.map(async (s) => {
        // console/jsonlog always; network sinks deduped on identical signature
        if (s.name !== "console" && s.name !== "jsonlog" && prev === sig) return;
        try {
          await s.send(payload);
        } catch (e) {
          this.metrics?.incWebhookFailure(s.name);
          this.log.warn("alert sink failed", { sink: s.name, error: String(e) });
        }
      }),
    );
    return payload;
  }
}
