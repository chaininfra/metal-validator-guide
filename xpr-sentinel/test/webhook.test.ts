import { describe, it, expect, vi } from "vitest";
import { postJson } from "../src/alert/sinks/webhook";
import { redact } from "../src/util/logger";

describe("webhook retry", () => {
  it("retries on failure then succeeds", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls < 3) return { ok: false, status: 500 } as Response;
      return { ok: true, status: 200 } as Response;
    });
    const g = globalThis as any;
    const orig = g.fetch;
    g.fetch = fetchMock;
    try {
      await postJson("https://example.com/hook", { a: 1 }, { maxAttempts: 5, baseMs: 1, maxMs: 2 }, () => 0);
      expect(calls).toBe(3);
    } finally {
      g.fetch = orig;
    }
  });

  it("throws after exhausting attempts", async () => {
    const g = globalThis as any;
    const orig = g.fetch;
    g.fetch = vi.fn(async () => ({ ok: false, status: 502 } as Response));
    try {
      await expect(postJson("https://example.com/hook", {}, { maxAttempts: 3, baseMs: 1, maxMs: 2 }, () => 0)).rejects.toBeTruthy();
    } finally {
      g.fetch = orig;
    }
  });
});

describe("secret redaction", () => {
  it("redacts secret-bearing keys but keeps on-chain fields", () => {
    const r = redact({
      botToken: "bot12345:AAExample",
      routing_key: "R123",
      slackWebhookUrl: "https://hooks.slack.com/services/T/B/xxx",
      token: { contract: "eosio.token", symbol: "XPR" }, // NOT a secret
      authorization: [{ actor: "nobreed", permission: "active" }], // NOT a secret
      apiKey: "sk-secret",
    }) as any;
    expect(r.botToken).toBe("[REDACTED]");
    expect(r.routing_key).toBe("[REDACTED]");
    expect(r.slackWebhookUrl).toBe("[REDACTED]");
    expect(r.apiKey).toBe("[REDACTED]");
    expect(r.token.symbol).toBe("XPR");
    expect(r.authorization[0].actor).toBe("nobreed");
  });

  it("defangs inline slack/bot secrets in strings", () => {
    const r = redact("see https://hooks.slack.com/services/T000/B000/zzz and bot123456:ABCDEF_ghijklmnop_qrstuvwx") as string;
    expect(r).not.toContain("zzz");
    expect(r).toContain("[REDACTED]");
  });
});
