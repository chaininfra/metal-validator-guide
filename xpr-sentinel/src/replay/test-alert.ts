/**
 * Send ONE SYNTHETIC connectivity-test notification through the real NotificationGateway +
 * Telegram sink. Requires NO blockchain transaction. It is NOT a detection: it never becomes
 * an incident, never enters correlation, never affects severity metrics, never writes evidence,
 * and never uses a real account/contract identity. It is stored as a notification-TEST audit
 * record. Exits non-zero only if the gateway throws.
 *
 * Usage: node dist/replay/test-alert.js
 */
import { randomBytes } from "node:crypto";
import { loadConfig, assertSafePilot } from "../config";
import { PostgresStore } from "../store/postgres";
import { MemoryStore } from "../store/memory";
import type { Store } from "../store/types";
import { Metrics } from "../api/metrics";
import { NotificationGateway } from "../alert/gateway";
import { postJson } from "../alert/sinks/webhook";
import { rootLogger } from "../util/logger";

async function makeStore(cfg: ReturnType<typeof loadConfig>): Promise<Store> {
  if (cfg.storage.driver === "postgres") { const s = new PostgresStore(cfg.storage.postgresUrl); await s.init(); return s; }
  const s = new MemoryStore(); await s.init(); return s;
}

async function main() {
  const cfg = loadConfig();
  assertSafePilot(cfg); // never send if a prohibited capability is enabled

  const store = await makeStore(cfg);
  const metrics = new Metrics();
  const shadow = cfg.pilot.env === "shadow" || cfg.pilot.alertMode === "test";

  const gateway = new NotificationGateway({
    cfg, store, metrics,
    // Real Telegram sink (production channel). Never invoked in shadow / with alerts disabled.
    deliverSyntheticTest: async (msg: string) => {
      if (shadow || !cfg.alerts.telegram.botToken || !cfg.alerts.telegram.chatId) return false;
      await postJson(`https://api.telegram.org/bot${cfg.alerts.telegram.botToken}/sendMessage`,
        { chat_id: cfg.alerts.telegram.chatId, text: msg }, cfg.alerts.retry);
      return true;
    },
  });

  const testId = `synthtest-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(4).toString("hex")}`;
  const res = await gateway.handleSyntheticTest({ testId, environment: cfg.pilot.env, channels: ["telegram"] });

  // Operator-facing output (token never printed).
  process.stdout.write("---- synthetic notification test (redacted) ----\n");
  process.stdout.write(res.message + "\n");
  process.stdout.write("------------------------------------------------\n");
  rootLogger.info("synthetic notification test complete", {
    testId: res.testId, environment: cfg.pilot.env, channels: res.channels,
    deliveryResult: res.deliveryResult, note: "audit record stored in notification_tests; NOT a detection",
  });
  await store.close();
}

main().catch((e) => {
  rootLogger.error("test-alert failed", { error: String(e?.stack || e) });
  process.exit(1);
});
