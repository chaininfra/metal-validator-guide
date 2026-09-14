import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const EndpointSchema = z.object({
  name: z.string(),
  url: z.string().url(),
  priority: z.number().int().nonnegative(),
  capabilities: z.array(z.enum(["hyperion", "nodeos", "ship", "health"])).optional(),
  note: z.string().optional(),
  authHeaderEnv: z.string().optional(), // name of an env var holding an auth header value (never the value itself)
});

const ConfigSchema = z.object({
  chain: z.object({
    chainId: z.string().length(64),
    explorerAccountUrl: z.string(),
    explorerTxUrl: z.string(),
    endpoints: z.array(EndpointSchema).min(2, "at least two endpoint providers are required"),
    pollIntervalMs: z.number().int().min(250).max(60000),
    actionsPerPoll: z.number().int().min(10).max(1000),
    healthCheckIntervalMs: z.number().int().min(1000),
    backoff: z.object({
      baseMs: z.number().int().positive(),
      maxMs: z.number().int().positive(),
      factor: z.number().positive(),
    }),
    ship: z.object({
      enabled: z.boolean(),
      url: z.string(),
      fetchDeltas: z.boolean(),
      maxMessagesInFlight: z.number().int().positive(),
      warmStartLookbackBlocks: z.number().int().nonnegative(),
      note: z.string().optional(),
    }).optional(),
  }),
  monitoredContracts: z.array(z.string()).min(1),
  detection: z.object({
    windows: z.object({
      pairWindowSec: z.number().int().positive(),
      multiAssetWindowSec: z.number().int().positive(),
      probeEscalationWindowSec: z.number().int().positive(),
      downstreamLendingWindowSec: z.number().int().positive(),
    }),
    freshAccountMaxAgeSec: z.number().int().positive(),
    probeEscalationFactor: z.number().positive(),
    multiAssetMinDistinct: z.number().int().min(2),
    poolDrain: z.object({
      pctOneMin: z.number().positive(),
      pctFiveMin: z.number().positive(),
      absoluteUnitThresholds: z.record(z.string()),
    }),
    accounting: z.object({
      tolerancePct: z.number().nonnegative(),
      toleranceAbsoluteBaseUnits: z.string(),
    }),
    nonPositiveActions: z.record(z.array(z.string())),
    negativeAllowlist: z.array(
      z.object({ contract: z.string(), action: z.string(), justification: z.string().min(10) }),
    ),
    securitySensitiveActions: z.record(z.array(z.string())),
  }),
  scoring: z.object({
    weights: z.object({
      nonPositiveInput: z.number(),
      negPosPair: z.number(),
      accountingDivergence: z.number(),
      withdrawalWithoutDeposit: z.number(),
      poolDrainOneMin: z.number(),
      multiAsset: z.number(),
      freshAccount: z.number(),
      probeToDrain: z.number(),
      immediateExchangeTransfer: z.number(),
      blocklistedStillMoving: z.number(),
    }),
    thresholds: z.object({
      critical: z.number(),
      high: z.number(),
      medium: z.number(),
    }),
  }),
  alerts: z.object({
    console: z.boolean(),
    jsonLog: z.boolean(),
    webhookUrl: z.string(),
    slackWebhookUrl: z.string(),
    telegram: z.object({ botToken: z.string(), chatId: z.string() }),
    pagerduty: z.object({ routingKey: z.string() }),
    retry: z.object({ maxAttempts: z.number().int().positive(), baseMs: z.number().int().positive(), maxMs: z.number().int().positive() }),
    rateLimit: z.object({ maxPerMinute: z.number().int().positive(), maxPerIncidentPerHour: z.number().int().positive() }).optional(),
    // Optional periodic digest of persist-only (suppressed) detections. Disabled by default.
    digest: z.object({ enabled: z.boolean(), intervalSec: z.number().int().positive() }).optional(),
  }),
  storage: z.object({
    driver: z.enum(["memory", "postgres"]),
    postgresUrl: z.string(),
  }),
  evidence: z.object({ dir: z.string(), enabled: z.boolean() }),
  api: z.object({ host: z.string(), port: z.number().int().min(1).max(65535) }),
  pilot: z.object({
    env: z.enum(["shadow", "production"]),
    alertMode: z.enum(["test", "live", "production"]),
    alertsEnabled: z.boolean().default(true),
    allowTransactionBroadcast: z.boolean(),
    allowAutomatedContainment: z.boolean(),
    allowAccountBlocking: z.boolean().default(false),
    allowContractPause: z.boolean().default(false),
    allowAssetMovement: z.boolean().default(false),
    domainDirectFetch: z.boolean(),
    testAlertWebhookUrl: z.string(),
  }),
  scam: z.object({
    enabled: z.boolean(),
    evidenceDir: z.string(),
    registryVersion: z.string().optional(),
    trustedTokens: z.array(z.object({ contract: z.string(), symbol: z.string(), precision: z.number().int().nonnegative(), issuer: z.string().optional(), project: z.string() })),
    allowlistDomains: z.array(z.string()),
    allowlistSenders: z.array(z.string()),
    verifiedCampaignSenders: z.array(z.string()),
    denylistDomains: z.array(z.string()),
    reputation: z.object({
      googleSafeBrowsingKey: z.string(),
      virusTotalKey: z.string(),
      urlhausEnabled: z.boolean(),
      phishtankEnabled: z.boolean(),
      openphishEnabled: z.boolean(),
      cacheTtlSec: z.number().int().positive(),
    }),
    windows: z.object({ tenMinRecipients: z.number().int().positive(), hourRecipients: z.number().int().positive(), dayRecipients: z.number().int().positive() }),
    weights: z.object({
      externalClaimUrl: z.number(),
      recipients10in10m: z.number(),
      recipients50in1h: z.number(),
      identicalMemo: z.number(),
      rewardMismatch: z.number(),
      untrustedDomain: z.number(),
      knownMaliciousDomain: z.number(),
      walletConnectOrCredential: z.number(),
      trustedSymbolImpersonation: z.number(),
      newUnverifiedToken: z.number(),
      noLiquidity: z.number(),
      unicodeConfusable: z.number(),
      allowlistedSender: z.number(),
      verifiedCampaign: z.number(),
    }),
    thresholds: z.object({ confirmed: z.number(), high: z.number(), suspicious: z.number(), unverified: z.number() }),
    rewardMismatchUsd: z.number(),
    campaignUpdateRecipientThresholds: z.array(z.number().int().positive()).optional(),
    // On-chain liquidity/market source used to decide the `noLiquidity` risk indicator.
    // Queried read-only from the configured RPC endpoints only (never token-supplied URLs).
    liquidity: z.object({
      enabled: z.boolean(),
      swapContract: z.string(),      // primary AMM contract holding the pools table (Metal X: proton.swaps)
      // Additional VERIFIED pool contracts to union (e.g. a confirmed order-book/DEX table).
      // Empty by default: an unverified venue is never added — a missing venue means
      // "liquidity unknown" for its tokens, never "no liquidity".
      extraSwapContracts: z.array(z.string()).optional(),
      refreshSec: z.number().int().positive(),
      minReserveRaw: z.number().int().nonnegative().optional(), // ignore dust pools below this raw reserve
    }).optional(),
    // Minimum evidence before a single/low-signal transfer may be treated as a campaign rate.
    rate: z.object({
      minTransfers: z.number().int().positive(),
      minSpanSec: z.number().int().positive(),
    }).optional(),
  }),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Apply environment overrides for secrets & storage (never bake secrets into config files). */
function applyEnvOverrides(cfg: Config): Config {
  const e = process.env;
  if (e.XPR_POSTGRES_URL) {
    cfg.storage.postgresUrl = e.XPR_POSTGRES_URL;
    cfg.storage.driver = "postgres";
  }
  if (e.XPR_STORAGE_DRIVER === "postgres" || e.XPR_STORAGE_DRIVER === "memory") {
    cfg.storage.driver = e.XPR_STORAGE_DRIVER;
  }
  if (e.XPR_WEBHOOK_URL) cfg.alerts.webhookUrl = e.XPR_WEBHOOK_URL;
  if (e.XPR_SLACK_WEBHOOK_URL) cfg.alerts.slackWebhookUrl = e.XPR_SLACK_WEBHOOK_URL;
  if (e.XPR_TELEGRAM_BOT_TOKEN) cfg.alerts.telegram.botToken = e.XPR_TELEGRAM_BOT_TOKEN;
  if (e.XPR_TELEGRAM_CHAT_ID) cfg.alerts.telegram.chatId = e.XPR_TELEGRAM_CHAT_ID;
  if (e.XPR_PAGERDUTY_ROUTING_KEY) cfg.alerts.pagerduty.routingKey = e.XPR_PAGERDUTY_ROUTING_KEY;
  if (e.XPR_POLL_INTERVAL_MS) cfg.chain.pollIntervalMs = Number(e.XPR_POLL_INTERVAL_MS);
  if (e.XPR_API_PORT) cfg.api.port = Number(e.XPR_API_PORT);
  if (e.XPR_API_HOST) cfg.api.host = e.XPR_API_HOST;
  if (e.XPR_EVIDENCE_DIR) cfg.evidence.dir = e.XPR_EVIDENCE_DIR;
  // scam reputation API keys — secrets only via env, never config files
  if (e.XPR_GSB_KEY) cfg.scam.reputation.googleSafeBrowsingKey = e.XPR_GSB_KEY;
  if (e.XPR_VT_KEY) cfg.scam.reputation.virusTotalKey = e.XPR_VT_KEY;
  if (e.XPR_URLHAUS_ENABLED === "true") cfg.scam.reputation.urlhausEnabled = true;
  if (e.XPR_PHISHTANK_ENABLED === "true") cfg.scam.reputation.phishtankEnabled = true;
  // ---- pilot / shadow-mode controls (env-driven) ----
  if (e.SENTINEL_ENV === "shadow" || e.SENTINEL_ENV === "production") cfg.pilot.env = e.SENTINEL_ENV;
  if (e.ALERT_MODE === "test" || e.ALERT_MODE === "live" || e.ALERT_MODE === "production") cfg.pilot.alertMode = e.ALERT_MODE;
  if (e.ALERTS_ENABLED !== undefined) cfg.pilot.alertsEnabled = e.ALERTS_ENABLED === "true";
  if (e.ALLOW_TRANSACTION_BROADCAST !== undefined) cfg.pilot.allowTransactionBroadcast = e.ALLOW_TRANSACTION_BROADCAST === "true";
  if (e.ALLOW_AUTOMATED_CONTAINMENT !== undefined) cfg.pilot.allowAutomatedContainment = e.ALLOW_AUTOMATED_CONTAINMENT === "true";
  if (e.ALLOW_ACCOUNT_BLOCKING !== undefined) cfg.pilot.allowAccountBlocking = e.ALLOW_ACCOUNT_BLOCKING === "true";
  if (e.ALLOW_CONTRACT_PAUSE !== undefined) cfg.pilot.allowContractPause = e.ALLOW_CONTRACT_PAUSE === "true";
  if (e.ALLOW_ASSET_MOVEMENT !== undefined) cfg.pilot.allowAssetMovement = e.ALLOW_ASSET_MOVEMENT === "true";
  if (e.DOMAIN_DIRECT_FETCH !== undefined) cfg.pilot.domainDirectFetch = e.DOMAIN_DIRECT_FETCH === "true";
  if (e.XPR_TEST_ALERT_WEBHOOK_URL) cfg.pilot.testAlertWebhookUrl = e.XPR_TEST_ALERT_WEBHOOK_URL;
  if (e.XPR_SHIP_ENABLED !== undefined && cfg.chain.ship) cfg.chain.ship.enabled = e.XPR_SHIP_ENABLED === "true";
  if (e.XPR_SHIP_URL && cfg.chain.ship) cfg.chain.ship.url = e.XPR_SHIP_URL;
  return cfg;
}

/**
 * Fail closed: this release is observe-and-alert only. Enabling any prohibited
 * capability is a misconfiguration and must abort startup — even though no code
 * path implements broadcasting/containment/page-fetching (defense in depth).
 */
export function assertSafePilot(cfg: Config): void {
  const violations: string[] = [];
  if (cfg.pilot.allowTransactionBroadcast) violations.push("ALLOW_TRANSACTION_BROADCAST=true");
  if (cfg.pilot.allowAutomatedContainment) violations.push("ALLOW_AUTOMATED_CONTAINMENT=true");
  if (cfg.pilot.allowAccountBlocking) violations.push("ALLOW_ACCOUNT_BLOCKING=true");
  if (cfg.pilot.allowContractPause) violations.push("ALLOW_CONTRACT_PAUSE=true");
  if (cfg.pilot.allowAssetMovement) violations.push("ALLOW_ASSET_MOVEMENT=true");
  if (cfg.pilot.domainDirectFetch) violations.push("DOMAIN_DIRECT_FETCH=true");
  if (violations.length > 0) {
    throw new Error(
      `FAIL CLOSED: prohibited capability enabled (${violations.join(", ")}). ` +
        `XPR Sentinel is observe-and-alert only and refuses to start with these set.`,
    );
  }
}

export function shadowBanner(cfg: Config): string {
  return cfg.pilot.env === "shadow"
    ? "Mode: SHADOW — no production response actions enabled"
    : "Mode: PRODUCTION — observe-and-alert only";
}

export function loadConfig(path?: string): Config {
  const file = path || process.env.XPR_CONFIG || resolve(process.cwd(), "config/default.json");
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const parsed = ConfigSchema.parse(raw);
  return applyEnvOverrides(parsed);
}

export { ConfigSchema };
