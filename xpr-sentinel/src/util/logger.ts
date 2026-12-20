/** Minimal structured logger with secret redaction. No external deps. */

// Match only genuinely secret-bearing key names. Deliberately does NOT match
// on-chain fields like `token`, `tokenContract`, `key` (public key), or
// `authorization` (on-chain actor/permission), which are not secrets.
const SECRET_KEY_TOKENS = [
  "secret", "password", "passwd", "mnemonic", "seedphrase", "seed_phrase",
  "routingkey", "routing_key", "apikey", "api_key", "bottoken", "bot_token",
  "accesstoken", "access_token", "privatekey", "private_key",
  "webhookurl", "webhook_url", "slackwebhook",
];
const REDACTED = "[REDACTED]";

function isSecretKey(k: string): boolean {
  const low = k.toLowerCase();
  return SECRET_KEY_TOKENS.some((t) => low.includes(t));
}

/** Recursively redact values whose keys look secret-bearing. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretKey(k) ? REDACTED : redact(v);
    }
    return out;
  }
  if (typeof value === "string") {
    // Redact obvious inline secrets (Slack/Telegram/PagerDuty style tokens & bot URLs).
    return value
      .replace(/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g, "https://hooks.slack.com/services/[REDACTED]")
      .replace(/bot[0-9]+:[A-Za-z0-9_-]{20,}/g, "bot[REDACTED]");
  }
  return value;
}

type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export class Logger {
  constructor(private minLevel: Level = "info", private component = "sentinel") {}

  child(component: string): Logger {
    return new Logger(this.minLevel, component);
  }

  private emit(level: Level, msg: string, fields?: Record<string, unknown>) {
    if (ORDER[level] < ORDER[this.minLevel]) return;
    const rec = {
      ts: new Date().toISOString(),
      level,
      component: this.component,
      msg,
      ...(fields ? (redact(fields) as Record<string, unknown>) : {}),
    };
    const line = JSON.stringify(rec, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    if (level === "error") process.stderr.write(line + "\n");
    else process.stdout.write(line + "\n");
  }

  debug(msg: string, fields?: Record<string, unknown>) {
    this.emit("debug", msg, fields);
  }
  info(msg: string, fields?: Record<string, unknown>) {
    this.emit("info", msg, fields);
  }
  warn(msg: string, fields?: Record<string, unknown>) {
    this.emit("warn", msg, fields);
  }
  error(msg: string, fields?: Record<string, unknown>) {
    this.emit("error", msg, fields);
  }
}

export const rootLogger = new Logger(
  (process.env.LOG_LEVEL as Level) || "info",
);
