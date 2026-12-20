/**
 * NotificationGateway — the single junction where every detection is DURABLY PERSISTED
 * (append-only) BEFORE any notification routing, and where evidence-aware Telegram
 * delivery is decided and executed idempotently.
 *
 * Guarantees:
 *  - Every detection (delivered or suppressed) is written to `detections` first.
 *  - Idempotent by source-independent detection id: SHIP/Hyperion overlap, reconnects and
 *    restarts cannot create duplicate detections.
 *  - Telegram delivery is guarded by the durable `notifications` ledger, so a delivered
 *    alert is never re-sent after a restart; failures are recorded and retried safely.
 *  - Kill switch and shadow mode suppress network delivery but never persistence.
 */
import type { Config } from "../config";
import type { Store } from "../store/types";
import type { Metrics } from "../api/metrics";
import type { AlertSignal } from "../detect/engine";
import type { Campaign } from "../scam/types";
import { Logger } from "../util/logger";
import { protocolDraft, scamDraft, type DetectionDraft, type RoutingContext } from "../detect/records";
import { formatSyntheticTest } from "./format";

export interface GatewayResult {
  detectionId: string;
  persisted: boolean;
  deduped: boolean;
  delivered: boolean;
  routingDecision: string;
  reasonCode: string;
}

export interface GatewayDeps {
  cfg: Config;
  store: Store;
  metrics: Metrics;
  logger?: Logger;
  /** Deliver a protocol signal; allowNetwork gates network sinks. Returns whether a network sink delivered. */
  deliverProtocol?: (signal: AlertSignal, allowNetwork: boolean) => Promise<boolean>;
  /** Deliver a scam campaign to Telegram. Returns whether delivery succeeded. */
  deliverScam?: (c: Campaign) => Promise<boolean>;
  /** Best-effort attribution enrichment for a newly-persisted detection (no re-notification). */
  enrichAttribution?: (detectionId: string) => Promise<void>;
  /** Service-scope + fund-flow context: separates operational responsibility from severity. */
  routingContext?: RoutingContext;
  /** Deliver a SYNTHETIC connectivity-test message (real Telegram sink). Returns success. */
  deliverSyntheticTest?: (msg: string) => Promise<boolean>;
}

const TELEGRAM_CHANNEL = "telegram";

export class NotificationGateway {
  private log: Logger;
  constructor(private d: GatewayDeps) {
    this.log = (d.logger ?? new Logger()).child("gateway");
  }

  private shadow(): boolean {
    return this.d.cfg.pilot.env === "shadow" || this.d.cfg.pilot.alertMode === "test";
  }
  private killed(): boolean {
    return this.d.cfg.pilot.alertsEnabled === false;
  }

  async handleProtocol(signal: AlertSignal): Promise<GatewayResult> {
    const draft = protocolDraft(signal, this.d.cfg, this.d.routingContext);
    return this.finalize(draft, "protocol", (allowNetwork) =>
      this.d.deliverProtocol ? this.d.deliverProtocol(signal, allowNetwork) : Promise.resolve(false),
    );
  }

  /**
   * SYNTHETIC connectivity test. Exercises the real Telegram sink + persists a
   * notification-TEST audit record — but is NOT a detection: it never creates a detection
   * row, never enters correlation, never affects severity metrics, never writes evidence,
   * never has a lifecycle, and never uses a real account/contract identity. Its id is
   * namespaced ('synthtest-…') and cannot collide with detection ids ('det:…').
   */
  async handleSyntheticTest(input: { testId: string; environment: string; channels: string[] }): Promise<{ testId: string; delivered: boolean; deliveryResult: string; message: string; channels: string[] }> {
    if (!input.testId.startsWith("synthtest-")) throw new Error("synthetic test id must be namespaced 'synthtest-…'");
    const generatedAt = new Date().toISOString();
    const message = formatSyntheticTest({ testId: input.testId, environment: input.environment, generatedAtUtc: generatedAt, channels: input.channels });

    const shadow = this.shadow();
    const killed = this.killed();
    let delivered = false;
    let deliveryResult: string;
    if (shadow) {
      deliveryResult = "shadow_local_only";
    } else if (killed) {
      deliveryResult = "suppressed_kill_switch";
    } else if (!this.d.deliverSyntheticTest) {
      deliveryResult = "no_channel_configured";
    } else {
      try {
        delivered = await this.d.deliverSyntheticTest(message);
        deliveryResult = delivered ? "delivered" : "failed";
      } catch (e) {
        deliveryResult = "failed";
        this.log.warn("synthetic test delivery failed", { testId: input.testId, error: String(e) });
      }
    }
    // Persist as a notification-TEST audit record (separate table; never a detection).
    await this.d.store.recordNotificationTest({
      testId: input.testId, environment: input.environment, generatedAt,
      channels: input.channels, deliveryResult,
      detail: "synthetic connectivity test — no blockchain activity; not a detection",
    });
    // Dedicated metric only — never touches alert/detection/severity counters.
    this.d.metrics.inc("xpr_sentinel_notification_tests_total", { result: deliveryResult });
    return { testId: input.testId, delivered, deliveryResult, message, channels: input.channels };
  }

  async handleScam(c: Campaign, kind: string): Promise<GatewayResult> {
    const draft = scamDraft(c, kind, this.d.cfg, this.d.routingContext);
    return this.finalize(draft, "scam", (allowNetwork) =>
      allowNetwork && this.d.deliverScam ? this.d.deliverScam(c) : Promise.resolve(false),
    );
  }

  /** Persist (append-only) then apply evidence-aware, idempotent delivery. */
  private async finalize(
    draft: DetectionDraft,
    category: "protocol" | "scam",
    deliver: (allowNetwork: boolean) => Promise<boolean>,
  ): Promise<GatewayResult> {
    const rec = draft.record;
    const killed = this.killed();
    const shadow = this.shadow();

    // Reason/decision reflects kill switch + shadow before persistence (persistence always happens).
    if (draft.deliverNow && killed) { rec.routingDecision = "kill_switch"; rec.routingReason = "kill_switch"; }
    else if (draft.deliverNow && shadow) { rec.routingDecision = "persist_only"; rec.routingReason = "shadow_mode"; }

    const inserted = await this.d.store.recordDetection(rec);
    this.d.metrics.inc("xpr_sentinel_detections_persisted_total", { category, decision: rec.routingDecision });
    this.d.metrics.inc("xpr_sentinel_routing_decisions_total", { category, reason: rec.routingReason });

    // Best-effort attribution enrichment for a newly-persisted detection whose attribution is
    // unresolved (e.g. Hyperion single-action source). Appends a linked record; never re-notifies.
    if (inserted && this.d.enrichAttribution) {
      const attr = rec.attribution as { method?: string; initiator?: string | null } | null | undefined;
      const unresolved = !attr || !attr.initiator || attr.method === "unresolved" || attr.method === undefined;
      if (unresolved) void this.d.enrichAttribution(rec.id).catch(() => undefined);
    }

    const wantDeliver = draft.deliverNow && !killed && !shadow;

    if (!inserted) {
      // Same detection id already persisted (dual-source overlap / restart) — never create a
      // duplicate. But a prior FAILED delivery may still be retried (idempotently).
      this.d.metrics.inc("xpr_sentinel_detections_deduped_total", { category });
      if (wantDeliver) {
        const delivered = await this.tryDeliver(rec.id, deliver);
        if (delivered !== null) return { detectionId: rec.id, persisted: false, deduped: true, delivered, routingDecision: "delivered", reasonCode: rec.routingReason };
      }
      return { detectionId: rec.id, persisted: false, deduped: true, delivered: false, routingDecision: "deduped", reasonCode: rec.routingReason };
    }

    if (!wantDeliver) {
      await deliver(false); // local audit only (no network)
      this.d.metrics.inc("xpr_sentinel_notifications_total", { channel: TELEGRAM_CHANNEL, status: "suppressed" });
      return { detectionId: rec.id, persisted: true, deduped: false, delivered: false, routingDecision: rec.routingDecision, reasonCode: rec.routingReason };
    }

    const delivered = await this.tryDeliver(rec.id, deliver);
    if (delivered === null) {
      await deliver(false); // idempotent skip (already delivered/pending) — local audit only
      this.d.metrics.inc("xpr_sentinel_notifications_total", { channel: TELEGRAM_CHANNEL, status: "skipped_idempotent" });
      return { detectionId: rec.id, persisted: true, deduped: false, delivered: false, routingDecision: "delivered", reasonCode: rec.routingReason };
    }
    return { detectionId: rec.id, persisted: true, deduped: false, delivered, routingDecision: "delivered", reasonCode: rec.routingReason };
  }

  /**
   * Durable, restart-safe delivery. Returns:
   *  - true/false: an attempt was made (delivered/failed) — result recorded.
   *  - null: no attempt (already delivered or a pending/failed row past the retry cap).
   */
  private async tryDeliver(detectionId: string, deliver: (allowNetwork: boolean) => Promise<boolean>): Promise<boolean | null> {
    const maxAttempts = this.d.cfg.alerts.retry.maxAttempts ?? 3;
    const shouldSend = await this.d.store.beginNotification(detectionId, TELEGRAM_CHANNEL, maxAttempts);
    if (!shouldSend) return null;
    let delivered = false;
    try {
      delivered = await deliver(true);
      await this.d.store.completeNotification(detectionId, TELEGRAM_CHANNEL, delivered ? "delivered" : "failed", delivered ? undefined : "sink reported not delivered");
    } catch (e) {
      await this.d.store.completeNotification(detectionId, TELEGRAM_CHANNEL, "failed", String(e));
      this.log.warn("notification delivery failed", { detectionId, error: String(e) });
      delivered = false;
    }
    this.d.metrics.inc("xpr_sentinel_notifications_total", { channel: TELEGRAM_CHANNEL, status: delivered ? "delivered" : "failed" });
    return delivered;
  }
}
