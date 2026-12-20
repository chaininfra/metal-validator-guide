import { loadConfig, assertSafePilot, shadowBanner, type Config } from "./config";
import { MemoryStore } from "./store/memory";
import { PostgresStore } from "./store/postgres";
import type { Store } from "./store/types";
import { Metrics } from "./api/metrics";
import { ApiServer } from "./api/server";
import { DetectionEngine } from "./detect/engine";
import { DetectionState } from "./detect/state";
import { AlertRouter } from "./alert/router";
import { Pipeline } from "./pipeline";
import { EndpointManager } from "./chain/endpoints";
import { Collector } from "./chain/collector";
import { getAccount, getCurrencyBalance, getCodeHash, getTableRows, getAbi, getTransaction } from "./chain/client";
import { enrichDetectionAttribution, hyperionTraceToActions } from "./detect/enrich";
import { ShipClient, type ShipActionEvent } from "./chain/ship";
import type { Abi } from "./chain/antelope";
import type { HyperionAction } from "./chain/decoder";
import type { TraceAction } from "./detect/attribution";
import { RULE_DOCS } from "./detect/ruleDocs";
import { ScamEngine } from "./scam/engine";
import { buildScamApi } from "./scam/api";
import { fetchLiquidTokensMulti } from "./scam/liquidity";
import { NotificationGateway } from "./alert/gateway";
import { postJson } from "./alert/sinks/webhook";
import { formatTelegramAlert } from "./alert/format";
import { ServiceScopeRegistry } from "./alert/scope";
import type { Campaign } from "./scam/types";
import { Logger, rootLogger } from "./util/logger";
import type { NormalizedEvent } from "./types/events";

async function makeStore(cfg: Config): Promise<Store> {
  if (cfg.storage.driver === "postgres") {
    const s = new PostgresStore(cfg.storage.postgresUrl);
    await s.init();
    return s;
  }
  const s = new MemoryStore();
  await s.init();
  return s;
}

async function main() {
  const cfg = loadConfig();
  assertSafePilot(cfg); // fail closed if any prohibited capability is enabled
  const log = rootLogger.child("main");
  log.info("starting XPR Sentinel (observe & alert only)", {
    chainId: cfg.chain.chainId,
    contracts: cfg.monitoredContracts,
    storage: cfg.storage.driver,
    mode: shadowBanner(cfg),
    alertMode: cfg.pilot.alertMode,
  });

  const store = await makeStore(cfg);
  const metrics = registerMetricHelp(new Metrics());
  const state = new DetectionState(undefined, undefined, cfg.detection.windows);
  const engine = new DetectionEngine(cfg, state);
  const router = new AlertRouter(cfg, state, metrics);
  const scam = new ScamEngine(cfg, metrics, new Logger((process.env.LOG_LEVEL as any) || "info"));

  const endpoints = new EndpointManager(cfg);
  await endpoints.checkAll();
  await store.setEndpointHealth(endpoints.snapshot());

  // ---- Authoritative on-chain liquidity/market data for the `noLiquidity` indicator ----
  // Read-only pool scan of the AMM contract via a healthy RPC endpoint. Until this loads,
  // the engine will NOT assert "no liquidity" (absence of data is not evidence of absence).
  if (cfg.scam.liquidity?.enabled) {
    const liq = cfg.scam.liquidity;
    const refreshLiquidity = async () => {
      const ep = endpoints.pick();
      if (!ep) return;
      try {
        const contracts = [liq.swapContract, ...(liq.extraSwapContracts ?? [])];
        const snap = await fetchLiquidTokensMulti(ep.url, contracts, BigInt(liq.minReserveRaw ?? 1));
        // Only mark liquidity loaded if the PRIMARY venue succeeded (else keep "unknown").
        if (snap.sourcesOk.includes(liq.swapContract)) {
          scam.setLiquidityTokens(snap.tokens, { source: snap.source, observedAt: snap.observedAt });
          metrics.setGauge("xpr_sentinel_scam_liquid_tokens", snap.tokens.size);
        }
        if (snap.sourcesFailed.length) metrics.inc("xpr_sentinel_liquidity_source_failures_total", { count: String(snap.sourcesFailed.length) });
        log.info("liquidity snapshot loaded", { tokens: snap.tokens.size, activePools: snap.activePoolCount, sourcesOk: snap.sourcesOk, sourcesFailed: snap.sourcesFailed });
      } catch (e) {
        log.warn("liquidity refresh failed; noLiquidity stays unset until data loads", { error: String(e) });
      }
    };
    await refreshLiquidity();
    const timer = setInterval(() => void refreshLiquidity(), liq.refreshSec * 1000);
    timer.unref?.();
  }

  // ---- Durable persistence + evidence-aware Telegram routing gateway ----
  // Every detection (protocol + scam, delivered OR suppressed) is persisted BEFORE routing.
  // The gateway is the single Telegram delivery authority (idempotent, restart-safe).
  const shadow = cfg.pilot.env === "shadow" || cfg.pilot.alertMode === "test";
  const deliverScamTelegram = async (c: Campaign): Promise<boolean> => {
    if (shadow || !cfg.alerts.telegram.botToken || !cfg.alerts.telegram.chatId) return false;
    const first = c.sampleTransactions[0];
    const windowMin = Math.max(0, (Date.parse(c.lastSeen) - Date.parse(c.firstSeen)) / 60000);
    const evidence = [...c.signals];
    if (c.primaryDomain) evidence.push(`domain ${c.primaryDomain} (${c.domainVerdict ?? "unverified"})`);
    const text = formatTelegramAlert({
      headline: `${c.severity} — ${c.classification === "high-confidence-phishing" ? "Phishing campaign" : "Suspicious token campaign"}`,
      attribution: c.initiatorAttribution ?? null,
      origin: c.initiatorAttribution?.rootContract ? `${c.initiatorAttribution.rootContract}::${c.initiatorAttribution.rootAction}` : null,
      transferFrom: c.sender,
      transferTo: first?.recipient ?? null,
      asset: `${c.representativeQuantity}@${c.tokenContract} [${c.symbolStatus}]`,
      recipient: c.recipientCount > 1 ? `${first?.recipient ?? "?"} (+${c.recipientCount - 1} more)` : (first?.recipient ?? null),
      campaign: { events: c.transferCount, recipients: c.recipientCount, windowMin },
      rate: { perMinute: c.transfersPerMinute, insufficientSample: c.rateInsufficientSample, events: c.transferCount, windowMin },
      evidence,
      confidence: c.confidence,
      blockNum: first?.blockNum ?? null,
      utc: first?.time ?? null,
      explorerTxUrl: first?.trxId ? cfg.chain.explorerTxUrl + first.trxId : null,
      hasUrlEvidence: !!c.primaryDomain,
    });
    await postJson(`https://api.telegram.org/bot${cfg.alerts.telegram.botToken}/sendMessage`,
      { chat_id: cfg.alerts.telegram.chatId, text }, cfg.alerts.retry);
    return true;
  };
  // Service-scope registry (versioned) + fund-flow cluster predicate. Scope separates operational
  // responsibility from technical severity; cross-scope escalation pages when third-party activity
  // (e.g. Alcor) is downstream of a flagged high-confidence exploit cluster (e.g. nobreed).
  const scopeRegistry = new ServiceScopeRegistry();
  log.info("service-scope registry loaded", { version: scopeRegistry.version });
  const gateway = new NotificationGateway({
    cfg, store, metrics, logger: log,
    routingContext: { scope: scopeRegistry, isFlaggedCluster: (a) => !!a && state.flaggedAccounts.has(a) },
    deliverProtocol: async (signal, allowNetwork) => (await router.deliver(signal, { allowNetwork })).deliveredNetwork,
    deliverScam: deliverScamTelegram,
    enrichAttribution: async (detectionId) => {
      const ep = endpoints.pick();
      if (!ep) return;
      await enrichDetectionAttribution({
        store,
        fetchTrace: async (trxId) => hyperionTraceToActions(await getTransaction(ep.url, trxId)),
      }, detectionId);
    },
  });
  scam.setRecorder((c, kind) => gateway.handleScam(c, kind).then(() => undefined));

  const scamProcessor = async (event: NormalizedEvent) => {
    // ingest() persists every campaign state change (incl. suppressed) + delivers via the gateway.
    const sigs = await scam.ingest(event);
    for (const s of sigs) await scam.route(s); // local console + evidence bundle (Telegram handled by gateway)
  };

  const pipeline = new Pipeline({
    cfg, engine, store, router, metrics, gateway,
    evidenceEnricher: async (incident, triggering) => liveEnrich(cfg, incident, triggering, endpoints),
    extraProcessors: [scamProcessor],
  });

  // API
  const api = new ApiServer({
    store,
    metrics,
    readiness: async () => endpoints.ordered().length > 0,
    scam: buildScamApi(scam),
    ruleDocs: RULE_DOCS,
    modeBanner: shadowBanner(cfg),
  });
  await api.listen(cfg.api.host, cfg.api.port);

  // Collector -> pipeline
  const cursor = await store.getCursor();
  const startAfter = cursor ? new Date(Date.now() - 30_000).toISOString() : undefined;
  const startedAtSec = Math.floor(Date.now() / 1000);
  metrics.setGauge("xpr_sentinel_process_start_time_seconds", startedAtSec);
  metrics.setGauge("xpr_sentinel_build_info", 1, { version: "0.1.0" });
  const collector = new Collector(cfg, endpoints, async (batch) => {
    metrics.setLatestBlock(batch.headBlock);
    metrics.setLibLag(Math.max(0, batch.headBlock - batch.libBlock));
    // head_ingestion_lag is set by the collector (head - max processed block).
    metrics.setGauge("xpr_sentinel_process_uptime_seconds", Math.floor(Date.now() / 1000) - startedAtSec);
    metrics.setGauge("xpr_sentinel_process_resident_memory_bytes", process.memoryUsage().rss);
    for (const r of endpoints.snapshot()) metrics.setEndpointHealth(r.name, r.score);
    await store.setEndpointHealth(endpoints.snapshot());
    for (const a of batch.actions) {
      await pipeline.processAction(a, { endpointName: batch.endpointName, retrievedAt: batch.retrievedAt, libBlock: batch.libBlock, polledContract: batch.polledContract });
    }
    // advance incident LIB promotion + persist cursor
    for (const sig of engine.promote(batch.libBlock)) await gateway.handleProtocol(sig);
    await pipeline.persistCursor();
  }, startAfter, undefined, metrics);

  // ---- Genuine SHIP live source (ChainInfra via tunnel), guarded by ship.enabled ----
  // Feeds the SAME de-duplicated pipeline as Hyperion (dedup by global_sequence), so SHIP
  // provides low-latency primary freshness while Hyperion remains backfill/fallback.
  let ship: ShipClient | undefined;
  if (cfg.chain.ship?.enabled) {
    const abiCache = new Map<string, Abi>();
    const cursor2 = await store.getCursor();
    const startBlock = Math.max(1, (cursor2?.lastBlockNum ?? endpoints.maxLib()) - (cfg.chain.ship.warmStartLookbackBlocks ?? 0));
    ship = new ShipClient(
      { url: cfg.chain.ship.url, chainId: cfg.chain.chainId, startBlock, fetchDeltas: cfg.chain.ship.fetchDeltas, maxMessagesInFlight: cfg.chain.ship.maxMessagesInFlight },
      {
        onStatus: (chainIdOk, head, lib) => {
          metrics.setGauge("xpr_sentinel_ship_connected", chainIdOk ? 1 : 0);
          metrics.setGauge("xpr_sentinel_ship_head_block", head);
          metrics.setGauge("xpr_sentinel_ship_lib_block", lib);
        },
        getContractAbi: (acct) => abiCache.get(acct),
        onError: () => metrics.inc("xpr_sentinel_ship_errors_total"),
        onBlock: async (b) => {
          metrics.setGauge("xpr_sentinel_ship_source_block", b.thisBlock.block_num);
          metrics.setGauge("xpr_sentinel_ship_reconnects", ship?.reconnects ?? 0);
          // SHIP supplies COMPLETE trace ancestry: group the block's action traces by
          // transaction so each event carries its transaction's full trace for attribution.
          const traceByTrx = new Map<string, TraceAction[]>();
          for (const a of b.actions) {
            const arr = traceByTrx.get(a.trxId) ?? [];
            arr.push(shipTrace(a));
            traceByTrx.set(a.trxId, arr);
          }
          for (const a of b.actions) {
            if (a.decoded) metrics.inc("xpr_sentinel_ship_decoded_actions_total");
            else metrics.inc("xpr_sentinel_ship_undecodable_actions_total");
            await pipeline.processAction(shipToHyperion(a, b.lib, traceByTrx.get(a.trxId)), { endpointName: "ship:chaininfra", retrievedAt: new Date().toISOString(), libBlock: b.lib, polledContract: a.account });
          }
          for (const sig of engine.promote(b.lib)) await gateway.handleProtocol(sig);
          await pipeline.persistCursor();
        },
      },
    );
    // lazily populate contract ABIs for monitored contracts via a healthy nodeos endpoint
    void (async () => {
      const ep = endpoints.pick();
      if (!ep) return;
      for (const c of cfg.monitoredContracts) {
        try { const res = await getAbi(ep.url, c); if (res?.abi) abiCache.set(c, res.abi as Abi); } catch { /* ignore */ }
      }
    })();
    // SHIP is supplementary: a start failure must NEVER take down Hyperion monitoring.
    try {
      ship.start();
      log.info("SHIP live source enabled", { url: cfg.chain.ship.url, startBlock });
    } catch (err) {
      log.error("SHIP failed to start; continuing on Hyperion only", { error: String(err) });
    }
  } else {
    log.info("SHIP disabled (pending ChainInfra tunnel/key validation) — running on Hyperion", {});
  }

  const shutdown = async (sig: string) => {
    log.info("graceful shutdown", { signal: sig });
    ship?.stop();
    collector.stop();
    await pipeline.persistCursor().catch(() => {});
    await api.close().catch(() => {});
    await store.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await collector.runForever();
}

function registerMetricHelp(m: Metrics): Metrics {
  m.registerHelp("xpr_sentinel_latest_block", "Latest observed head block");
  m.registerHelp("xpr_sentinel_lib_lag_blocks", "Head minus last-irreversible block");
  m.registerHelp("xpr_sentinel_endpoint_health", "Per-endpoint health score");
  m.registerHelp("xpr_sentinel_poll_duration_ms", "Last poll cycle duration (ms)");
  m.registerHelp("xpr_sentinel_actions_processed_total", "Actions processed (unique)");
  m.registerHelp("xpr_sentinel_duplicate_actions_total", "Duplicate actions discarded (total)");
  m.registerHelp("xpr_sentinel_actions_observed_total", "Raw action observations from all endpoint/contract polls");
  m.registerHelp("xpr_sentinel_actions_unique_total", "Unique actions after de-duplication");
  m.registerHelp("xpr_sentinel_cursor_rewinds_total", "Prevented cursor rewinds (should stay 0)");
  m.registerHelp("xpr_sentinel_actions_duplicate_total", "Duplicate observations by reason and endpoint");
  m.registerHelp("xpr_sentinel_ingest_delay_seconds", "Ingestion freshness: fetch time minus block time (seconds), last processed action");
  m.registerHelp("xpr_sentinel_head_ingestion_lag_blocks", "Head block minus max processed monitored block (sawtooths with monitored-contract sparsity)");
  m.registerHelp("xpr_sentinel_rule_evaluations_total", "Rule evaluations");
  m.registerHelp("xpr_sentinel_alerts_total", "Alerts emitted by severity");
  m.registerHelp("xpr_sentinel_webhook_failures_total", "Webhook delivery failures by sink");
  m.registerHelp("xpr_sentinel_accounting_divergence", "Accounting divergence (base units) by protocol/token");
  m.registerHelp("xpr_sentinel_evidence_bundle_failures_total", "Evidence bundle write failures");
  m.registerHelp("xpr_sentinel_scam_campaigns_total", "Scam campaigns detected");
  m.registerHelp("xpr_sentinel_phishing_memos_total", "Phishing memos detected");
  m.registerHelp("xpr_sentinel_ship_connected", "SHIP connected with chain-id verified (1/0)");
  m.registerHelp("xpr_sentinel_ship_source_block", "Latest block received via SHIP");
  m.registerHelp("xpr_sentinel_ship_head_block", "SHIP-reported head block");
  m.registerHelp("xpr_sentinel_ship_lib_block", "SHIP-reported last-irreversible block");
  m.registerHelp("xpr_sentinel_ship_reconnects", "SHIP reconnect count");
  m.registerHelp("xpr_sentinel_ship_errors_total", "SHIP errors");
  m.registerHelp("xpr_sentinel_ship_decoded_actions_total", "SHIP actions decoded with a contract ABI");
  m.registerHelp("xpr_sentinel_ship_undecodable_actions_total", "SHIP actions kept as raw hex (no ABI)");
  m.registerHelp("xpr_sentinel_alerts_rate_limited_total", "Alerts whose network delivery was rate-limited");
  m.registerHelp("xpr_sentinel_alerts_suppressed_total", "Alerts suppressed by the kill switch");
  return m;
}

/** Map a SHIP-decoded action to the HyperionAction shape the pipeline/decoder consume. */
function shipTrace(a: ShipActionEvent): TraceAction {
  return {
    actionOrdinal: a.actionOrdinal,
    creatorActionOrdinal: a.creatorActionOrdinal,
    account: a.account,
    name: a.name,
    receiver: a.receiver,
    authorization: a.authorization,
  };
}

function shipToHyperion(a: ShipActionEvent, _lib: number, trace?: TraceAction[]): HyperionAction {
  return {
    "@timestamp": a.blockTime,
    timestamp: a.blockTime,
    block_num: a.blockNum,
    block_id: a.blockId,
    trx_id: a.trxId,
    act: { account: a.account, name: a.name, authorization: a.authorization, data: a.decoded ?? { __raw_hex: a.dataHex } },
    receipts: [{ receiver: a.receiver, global_sequence: a.globalSequence }],
    global_sequence: a.globalSequence,
    action_ordinal: a.actionOrdinal,
    creator_action_ordinal: a.creatorActionOrdinal,
    trace,
  } as HyperionAction;
}

/** Live evidence enrichment: pull account/abi/table/balance via best endpoint. Best-effort. */
async function liveEnrich(cfg: Config, incident: any, triggering: NormalizedEvent, endpoints: EndpointManager) {
  const ep = endpoints.pick();
  const base = ep?.url;
  const out: Record<string, unknown> = {
    normalizedActions: incident.keyEvents,
    provenance: { endpoint: ep?.name, capturedAt: new Date().toISOString(), note: "live enrichment; best-effort" },
  };
  if (!base) return out;
  try {
    out.accountInfo = await getAccount(base, incident.account);
  } catch { /* ignore */ }
  try {
    if (incident.protocol) out.codeHash = await getCodeHash(base, incident.protocol);
  } catch { /* ignore */ }
  try {
    if (incident.protocol === "proton.swaps") out.tableRows = await getTableRows(base, { code: "proton.swaps", scope: "proton.swaps", table: "pools", limit: 200 });
  } catch { /* ignore */ }
  try {
    if (triggering.asset) out.balances = await getCurrencyBalance(base, triggering.asset.tokenContract, incident.protocol, triggering.asset.symbol);
  } catch { /* ignore */ }
  return out;
}

main().catch((e) => {
  rootLogger.error("fatal", { error: String(e?.stack || e) });
  process.exit(1);
});
