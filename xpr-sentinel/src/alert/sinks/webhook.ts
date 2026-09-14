import type { AlertSink } from "./types";
import type { AlertPayload } from "../payload";
import { formatTelegramAlert } from "../format";
import { Backoff, sleep } from "../../util/backoff";

export interface RetryCfg {
  maxAttempts: number;
  baseMs: number;
  maxMs: number;
}

/** POST JSON with bounded retries + jittered backoff. Throws on final failure. */
export async function postJson(url: string, body: unknown, retry: RetryCfg, rng?: () => number): Promise<void> {
  const backoff = new Backoff({ baseMs: retry.baseMs, maxMs: retry.maxMs, rng });
  let lastErr: unknown;
  for (let attempt = 0; attempt < retry.maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) return;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (e) {
      lastErr = e;
    }
    if (attempt < retry.maxAttempts - 1) await sleep(backoff.next());
  }
  throw lastErr ?? new Error("postJson failed");
}

function serializePayload(p: AlertPayload): Record<string, unknown> {
  return { ...p };
}

/** Generic webhook: posts the full alert payload as JSON. */
export class WebhookSink implements AlertSink {
  name = "webhook";
  constructor(private url: string, private retry: RetryCfg) {}
  async send(p: AlertPayload): Promise<void> {
    await postJson(this.url, serializePayload(p), this.retry);
  }
}

/** Slack-compatible webhook: posts a `text` field. */
export class SlackSink implements AlertSink {
  name = "slack";
  constructor(private url: string, private retry: RetryCfg) {}
  async send(p: AlertPayload): Promise<void> {
    const text =
      `*[${p.severity}] XPR Sentinel incident ${p.incidentId}* (${p.status})\n` +
      `• account: \`${p.account}\`${p.accountAgeSeconds !== null ? ` (age ${p.accountAgeSeconds}s)` : ""}\n` +
      `• ${p.contract}::${p.action} ${p.signedQuantity ?? ""}\n` +
      `• block ${p.blockNum ?? "-"} tx \`${p.trxId ?? "-"}\`\n` +
      `• rules: ${p.triggeredRules.join(", ")} (score ${p.score})\n` +
      `• ${p.explorerTxUrl ?? p.explorerAccountUrl}\n` +
      `• ${p.recommendedHumanActions[0]}`;
    await postJson(this.url, { text }, this.retry);
  }
}

/** Telegram bot sendMessage. Only constructed when credentials are provided. */
export class TelegramSink implements AlertSink {
  name = "telegram";
  constructor(private botToken: string, private chatId: string, private retry: RetryCfg) {}
  async send(p: AlertPayload): Promise<void> {
    const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
    const attr = p.attribution;
    const text = formatTelegramAlert({
      headline: `${p.severity} — Protocol/security incident (${p.status})`,
      attribution: attr,
      origin: attr?.rootContract ? `${attr.rootContract}::${attr.rootAction}` : `${p.contract}::${p.action}`,
      transferFrom: attr?.transferFrom ?? null,
      transferTo: attr?.transferTo ?? null,
      asset: p.token ? `${p.signedQuantity ?? ""} ${p.token.symbol}@${p.token.contract}`.trim() : (p.signedQuantity ?? null),
      recipient: attr?.transferTo ?? null,
      evidence: [...p.triggeredRules, p.reason].filter(Boolean),
      blockNum: p.blockNum,
      utc: p.utcTime,
      explorerTxUrl: p.explorerTxUrl,
      hasUrlEvidence: false,
      observeOnly: true,
    });
    await postJson(url, { chat_id: this.chatId, text }, this.retry);
  }
}

/** PagerDuty Events API v2. Only constructed when a routing key is provided. */
export class PagerDutySink implements AlertSink {
  name = "pagerduty";
  constructor(private routingKey: string, private retry: RetryCfg) {}
  async send(p: AlertPayload): Promise<void> {
    if (p.severity !== "CRITICAL" && p.severity !== "HIGH") return; // page only on serious severities
    const body = {
      routing_key: this.routingKey,
      event_action: "trigger",
      dedup_key: p.incidentId,
      payload: {
        summary: `[${p.severity}] XPR Sentinel ${p.incidentId} ${p.contract}::${p.action} ${p.account}`,
        source: "xpr-sentinel",
        severity: p.severity === "CRITICAL" ? "critical" : "error",
        custom_details: { ...p },
      },
    };
    await postJson("https://events.pagerduty.com/v2/enqueue", body, this.retry);
  }
}
