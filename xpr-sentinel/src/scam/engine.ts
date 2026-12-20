import type { Config } from "../config";
import type { Metrics } from "../api/metrics";
import type { NormalizedEvent } from "../types/events";
import { Logger } from "../util/logger";
import { sha256Hex } from "../util/hash";
import {
  extractUrls, defangDomain, extractRewardPromise, detectLures,
  requestsWalletConnectOrCredentials, memoFingerprint, memoFingerprintCore, isPunycodeOrConfusable,
} from "./text";
import { TrustedRegistry } from "./registry";
import { DomainReputation } from "./reputation";
import { computeCampaignScore, classifyCampaign, type CampaignSignalFlags } from "./scoring";
import type { Campaign, ScamSignal } from "./types";
import { buildWalletWarning } from "./warnings";
import { writeManifestBundle } from "../evidence/bundle";
import { postJson } from "../alert/sinks/webhook";
import { attributeAction } from "../detect/attribution";

interface CampaignInternal extends Campaign {
  recipients: Set<string>;
  recipientTimes: Array<{ tMs: number; recipient: string }>;
  amounts: bigint[];
  lastSeenMs: number;
  emittedSeverity: string;
  crossedThresholds: Set<number>;
  /** last routing-relevant decision shape, to record state changes (incl. suppressed) exactly once. */
  lastDecisionKey?: string;
}

/** Called for every routing-relevant campaign state change (delivered or suppressed) for durable persistence. */
export type CampaignRecorder = (c: Campaign, kind: string) => Promise<void>;

const RESURGENCE_GAP_MS = 6 * 3600 * 1000;

export class ScamEngine {
  private campaigns = new Map<string, CampaignInternal>();
  private domainIndex = new Map<string, Set<string>>(); // domain -> campaignIds
  private memoIndex = new Map<string, Set<string>>(); // memoFp -> campaignIds
  private accountIndex = new Map<string, Set<string>>(); // sender -> campaignIds
  private log: Logger;
  private registry: TrustedRegistry;
  private reputation: DomainReputation;
  /** Whether authoritative on-chain liquidity data has been loaded at least once. */
  private liquidityLoaded = false;
  private liquidityProvenance: { source: string; observedAt: string } | null = null;

  constructor(
    private cfg: Config,
    private metrics: Metrics,
    logger?: Logger,
    private liquidityTokens: Set<string> = new Set(),
    reputation?: DomainReputation,
    registry?: TrustedRegistry,
  ) {
    this.log = (logger ?? new Logger()).child("scam");
    this.registry = registry ?? TrustedRegistry.fromConfig(cfg);
    this.reputation = reputation ?? new DomainReputation(cfg);
  }

  setLiquidityTokens(s: Set<string>, provenance?: { source: string; observedAt: string }) {
    this.liquidityTokens = s;
    this.liquidityLoaded = true;
    this.liquidityProvenance = provenance ?? { source: "unspecified", observedAt: new Date().toISOString() };
  }

  /** Wire durable persistence + evidence-aware delivery. When set, the engine does NOT send
   *  Telegram itself (the gateway becomes the single delivery authority). */
  private recorder?: CampaignRecorder;
  setRecorder(fn: CampaignRecorder) {
    this.recorder = fn;
  }

  private tokenKey(e: NormalizedEvent): string {
    return `${e.asset!.tokenContract}:${e.asset!.symbol}:${e.asset!.precision}`;
  }

  /** Consider transfers that carry a memo, or move an untrusted token. */
  private isCandidate(e: NormalizedEvent): boolean {
    if (e.action !== "transfer" || !e.asset || !e.from || !e.to) return false;
    if (e.from === e.to) return false;
    const hasMemo = typeof e.memo === "string" && e.memo.trim().length > 0;
    const trusted = this.registry.isTrusted(e.asset.tokenContract, e.asset.symbol, e.asset.precision);
    return hasMemo || !trusted;
  }

  async ingest(e: NormalizedEvent): Promise<ScamSignal[]> {
    if (!this.cfg.scam.enabled) return [];
    if (!this.isCandidate(e)) return [];

    const memo = e.memo ?? "";
    const fp = memo.trim() ? memoFingerprint(memo) : "nomemo";
    const tk = this.tokenKey(e);
    const key = `${e.from}|${tk}|${fp}`;
    const id = "CMP-" + sha256Hex(`${e.chainId}|${key}`).slice(0, 16);
    const tMs = Date.parse(e.blockTime);

    const urls = memo ? extractUrls(memo) : [];
    const primaryDomain = urls[0]?.domain ?? null;

    let c = this.campaigns.get(id);
    const isNew = !c;
    if (!c) {
      c = {
        id, chainId: e.chainId, sender: e.from!, tokenContract: e.asset!.tokenContract,
        symbol: e.asset!.symbol, precision: e.asset!.precision, representativeQuantity: e.asset!.formatted,
        memoFingerprint: fp, normalizedMemoCore: memoFingerprintCore(memo), sampleMemoOriginal: memo,
        sampleMemoHash: sha256Hex(memo), domains: [], primaryDomain, defangedDomains: [],
        recipientCount: 0, transferCount: 0, totalRawAmount: "0", medianRawAmount: "0",
        firstSeen: e.blockTime, lastSeen: e.blockTime, transfersPerMinute: 0, rateInsufficientSample: true, liquidityEvidence: null,
        rewardPromiseUsd: null, rewardPromiseText: null,
        classification: "insufficient-evidence", severity: "INFORMATIONAL", score: 0, confidence: 0,
        scoreBreakdown: {}, reasons: [], signals: [], domainVerdict: null, domainReputation: null,
        symbolStatus: "UNKNOWN", sampleTransactions: [],
        recipients: new Set(), recipientTimes: [], amounts: [], lastSeenMs: tMs, emittedSeverity: "INFORMATIONAL", crossedThresholds: new Set(),
      };
      // Attribution for the representative (first) transfer: derive the initiator from the
      // transaction's root authorization + trace ancestry (NEVER from the transfer `from`).
      c.firstActionOrdinal = e.actionOrdinal;
      if (e.trace && e.trace.length) {
        c.initiatorAttribution = attributeAction(e.trace, e.actionOrdinal, { from: e.from ?? null, to: e.to ?? null });
      }
      this.campaigns.set(id, c);
    }
    // Upgrade an unresolved attribution as soon as a resolvable trace (typically SHIP's full
    // ancestry) arrives for this campaign — improves future detections without mutating any
    // already-persisted immutable record.
    if (e.trace && e.trace.length && (!c.initiatorAttribution || c.initiatorAttribution.method === "unresolved")) {
      const upgraded = attributeAction(e.trace, e.actionOrdinal, { from: e.from ?? null, to: e.to ?? null });
      if (upgraded.method !== "unresolved") { c.initiatorAttribution = upgraded; c.firstActionOrdinal = e.actionOrdinal; }
    }

    // resurgence check
    let resurged = false;
    if (!isNew && tMs - c.lastSeenMs > RESURGENCE_GAP_MS) {
      c.resurgence = { dormantSec: Math.round((tMs - c.lastSeenMs) / 1000), previousLastSeen: c.lastSeen };
      resurged = true;
    }

    // update aggregates
    c.transferCount += 1;
    if (!c.recipients.has(e.to!)) c.recipients.add(e.to!);
    c.recipientCount = c.recipients.size;
    c.recipientTimes.push({ tMs, recipient: e.to! });
    const cutoff = tMs - 24 * 3600 * 1000;
    c.recipientTimes = c.recipientTimes.filter((r) => r.tMs >= cutoff);
    c.amounts.push(e.asset!.rawAmount);
    if (c.amounts.length > 4096) c.amounts.shift();
    c.totalRawAmount = (BigInt(c.totalRawAmount) + e.asset!.rawAmount).toString();
    if (tMs < Date.parse(c.firstSeen)) c.firstSeen = e.blockTime;
    if (tMs >= c.lastSeenMs) {
      c.lastSeen = e.blockTime;
      c.lastSeenMs = tMs;
    }
    for (const u of urls) {
      if (!c.domains.includes(u.domain)) {
        c.domains.push(u.domain);
        c.defangedDomains.push(defangDomain(u.domain));
      }
    }
    if (!c.primaryDomain && primaryDomain) c.primaryDomain = primaryDomain;
    if (c.sampleTransactions.length < 10) {
      c.sampleTransactions.push({ trxId: e.trxId, blockNum: e.blockNum, time: e.blockTime, recipient: e.to!, quantity: e.asset!.formatted });
    }

    // indexes
    index(this.accountIndex, c.sender, id);
    if (c.memoFingerprint !== "nomemo") index(this.memoIndex, c.memoFingerprint, id);
    for (const dom of c.domains) index(this.domainIndex, dom, id);

    // reward promise
    const reward = extractRewardPromise(memo);
    if (reward.hasPromise && reward.usd !== undefined) {
      c.rewardPromiseUsd = reward.usd;
      c.rewardPromiseText = reward.text ?? null;
    }

    // score inputs
    const trusted = this.registry.isTrusted(c.tokenContract, c.symbol, c.precision);
    const symClass = this.registry.classify(c.tokenContract, c.symbol, c.precision);
    c.symbolStatus = symClass.status;
    const domVerdict = c.primaryDomain ? await this.reputation.lookup(c.primaryDomain) : null;
    c.domainVerdict = domVerdict?.verdict ?? null;
    c.domainReputation = domVerdict ?? null;

    const uniq10m = this.uniqueInWindow(c, tMs, 10 * 60 * 1000);
    const uniq1h = this.uniqueInWindow(c, tMs, 60 * 60 * 1000);
    const wholeTokens = e.asset!.precision > 0 ? e.asset!.rawAmount / 10n ** BigInt(e.asset!.precision) : e.asset!.rawAmount;
    const rewardMismatch =
      c.rewardPromiseUsd !== null &&
      c.rewardPromiseUsd >= this.cfg.scam.rewardMismatchUsd &&
      (wholeTokens <= 5n || !trusted);

    // Liquidity is a RISK INDICATOR decided from authoritative on-chain market data.
    // Never assert "no liquidity" unless that data is actually loaded — absence of a
    // data source is not evidence of absence of a market.
    const hasMarket = this.liquidityTokens.has(tk);
    c.liquidityEvidence = this.liquidityLoaded
      ? { hasMarket, source: this.liquidityProvenance?.source ?? "unspecified", observedAt: this.liquidityProvenance?.observedAt ?? new Date().toISOString() }
      : { hasMarket: false, source: "liquidity-source-unavailable", observedAt: new Date().toISOString() };

    const flags: CampaignSignalFlags = {
      externalClaimUrl: c.domains.length > 0,
      recipients10in10m: uniq10m >= this.cfg.scam.windows.tenMinRecipients,
      recipients50in1h: uniq1h >= this.cfg.scam.windows.hourRecipients,
      identicalMemo: c.transferCount >= 2 && c.memoFingerprint !== "nomemo",
      rewardMismatch,
      untrustedDomain: !!domVerdict && domVerdict.verdict !== "allowlisted",
      knownMaliciousDomain: domVerdict?.verdict === "known-malicious",
      walletConnectOrCredential: requestsWalletConnectOrCredentials(memo),
      trustedSymbolImpersonation: symClass.status === "COUNTERFEIT_SYMBOL",
      newUnverifiedToken: !trusted,
      // Only claim "no liquidity" when we HAVE authoritative market data and the token isn't in it.
      noLiquidity: !trusted && this.liquidityLoaded && !hasMarket,
      unicodeConfusable: (!!c.primaryDomain && isPunycodeOrConfusable(c.primaryDomain)) || symClass.status === "COUNTERFEIT_SYMBOL" || /[^\x00-\x7f]/.test(c.symbol),
      allowlistedSender: this.cfg.scam.allowlistSenders.includes(c.sender),
      verifiedCampaign: this.cfg.scam.verifiedCampaignSenders.includes(c.sender),
    };

    const scored = computeCampaignScore(flags, this.cfg);
    const cls = classifyCampaign(scored.score, flags, !trusted, c.recipientCount, this.cfg, trusted);
    c.score = scored.score;
    c.scoreBreakdown = scored.breakdown;
    c.reasons = scored.reasons;
    c.signals = scored.signals;
    c.classification = cls.classification;
    c.severity = cls.severity;
    c.confidence = cls.confidence;
    // median amount
    const sorted = [...c.amounts].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    c.medianRawAmount = (sorted[Math.floor(sorted.length / 2)] ?? 0n).toString();
    // Rate requires a minimum observation count AND a meaningful elapsed window,
    // otherwise it is reported as insufficient sample (never extrapolate N/min from
    // a single transfer or a sub-window burst).
    const spanMs = c.lastSeenMs - Date.parse(c.firstSeen);
    const minTx = this.cfg.scam.rate?.minTransfers ?? 2;
    const minSpanMs = (this.cfg.scam.rate?.minSpanSec ?? 60) * 1000;
    if (c.transferCount >= minTx && spanMs >= minSpanMs) {
      c.transfersPerMinute = Number((c.transferCount / (spanMs / 60000)).toFixed(4));
      c.rateInsufficientSample = false;
    } else {
      c.transfersPerMinute = 0;
      c.rateInsufficientSample = true;
    }

    // clusters (>=2 campaigns sharing domain/memo)
    if (c.primaryDomain) c.clusterDomainCampaigns = [...(this.domainIndex.get(c.primaryDomain) ?? [])].filter((x) => x !== id);
    if (c.memoFingerprint !== "nomemo") c.clusterMemoCampaigns = [...(this.memoIndex.get(c.memoFingerprint) ?? [])].filter((x) => x !== id);

    if (flags.walletConnectOrCredential || detectLures(memo).length > 0) this.metrics.incPhishingMemos();

    // emit signal on new HIGH+ or severity escalation or resurgence
    const sevRank = (s: string) => ["INFORMATIONAL", "MEDIUM", "HIGH", "CRITICAL"].indexOf(s);
    const signals: ScamSignal[] = [];
    if (resurged && sevRank(c.severity) >= sevRank("MEDIUM")) {
      signals.push({ campaign: publicView(c), kind: "RESURGENCE", reason: `campaign resumed after ${c.resurgence?.dormantSec}s dormancy` });
    } else if (sevRank(c.severity) > sevRank(c.emittedSeverity) && sevRank(c.severity) >= sevRank("MEDIUM")) {
      signals.push({ campaign: publicView(c), kind: c.emittedSeverity === "INFORMATIONAL" ? "NEW" : "ESCALATION", reason: `classification ${c.classification} (score ${c.score})` });
      if (c.emittedSeverity === "INFORMATIONAL") this.metrics.incCampaigns();
    }
    if (signals.length > 0) c.emittedSeverity = c.severity;

    // Recipient-threshold campaign UPDATES (anti-storm): only for already-alerted HIGH+ campaigns,
    // and only when a NEW configured threshold is crossed (not once per transfer).
    const thresholds = this.cfg.scam.campaignUpdateRecipientThresholds ?? [];
    if (signals.length === 0 && sevRank(c.emittedSeverity) >= sevRank("HIGH")) {
      const crossed = thresholds.filter((t) => c.recipientCount >= t && !c.crossedThresholds.has(t));
      if (crossed.length > 0) {
        for (const t of crossed) c.crossedThresholds.add(t);
        const hi = Math.max(...crossed);
        signals.push({ campaign: publicView(c), kind: "UPDATE", reason: `campaign reached ${hi}+ recipients (threshold crossed)` });
      }
    } else {
      // keep threshold set consistent with current count so future updates only fire on NEW crossings
      for (const t of thresholds) if (c.recipientCount >= t) c.crossedThresholds.add(t);
    }

    // Durable persistence hook: record EVERY routing-relevant state change (including
    // suppressed/INFORMATIONAL) exactly once. The gateway persists before any delivery.
    if (this.recorder) {
      const bucket = thresholds.filter((t) => c.recipientCount >= t).reduce((a, b) => Math.max(a, b), 0);
      const decisionKey = `${c.severity}|${c.classification}|${[...c.signals].sort().join(",")}|${bucket}`;
      if (decisionKey !== c.lastDecisionKey) {
        c.lastDecisionKey = decisionKey;
        const kind = signals[0]?.kind ?? "SUPPRESSED";
        await this.recorder(publicView(c), kind);
      }
    }
    return signals;
  }

  private uniqueInWindow(c: CampaignInternal, nowMs: number, windowMs: number): number {
    const set = new Set<string>();
    for (const r of c.recipientTimes) if (r.tMs >= nowMs - windowMs) set.add(r.recipient);
    return set.size;
  }

  /** Route a scam signal: sanitized console + JSON + optional webhook + evidence. */
  async route(sig: ScamSignal): Promise<void> {
    const c = sig.campaign;
    this.printAlert(c, sig);
    if (sevRankSeverity(c.severity) >= sevRankSeverity("HIGH")) {
      try {
        this.writeCampaignEvidence(c);
      } catch (e) {
        this.metrics.incEvidenceFailure();
        this.log.error("campaign evidence failed", { id: c.id, error: String(e) });
      }
    }
    // Kill switch: no external delivery when alerts are disabled (console/JSON + evidence remain).
    if (this.cfg.pilot.alertsEnabled === false) {
      this.log.warn("scam alert external delivery suppressed (ALERTS_ENABLED=false); evidence preserved", { id: c.id });
      return;
    }
    const shadow = this.cfg.pilot.env === "shadow" || this.cfg.pilot.alertMode === "test";
    // When a recorder (gateway) is wired, IT is the single Telegram delivery authority
    // (evidence-aware + durably idempotent). The engine only does local audit + evidence here.
    if (this.recorder) return;
    // Production: deliver to the same production channel (Telegram) as protocol incidents.
    if (!shadow && this.cfg.alerts.telegram.botToken && this.cfg.alerts.telegram.chatId) {
      const dom = c.primaryDomain ? c.primaryDomain.replace(/\./g, "[.]") : "none";
      const rate = c.rateInsufficientSample ? "insufficient sample" : `${c.transfersPerMinute}/min`;
      const text = `${c.severity} — Scam/phishing campaign (${c.classification}, conf ${c.confidence})\n` +
        `sender ${c.sender} token ${c.representativeQuantity}@${c.tokenContract} [${c.symbolStatus}]\n` +
        `recipients ${c.recipientCount} rate ${rate} domain ${dom} (${c.domainVerdict ?? "none"})\n` +
        `signals: ${c.signals.join(", ")}\nDo not open the URL or connect a wallet. Receiving a token != interaction.`;
      try {
        await postJson(`https://api.telegram.org/bot${this.cfg.alerts.telegram.botToken}/sendMessage`,
          { chat_id: this.cfg.alerts.telegram.chatId, text }, this.cfg.alerts.retry);
      } catch (e) {
        this.metrics.incWebhookFailure("telegram");
        this.log.warn("scam telegram failed", { error: String(e) });
      }
    }
    const url = shadow ? this.cfg.pilot.testAlertWebhookUrl : this.cfg.alerts.webhookUrl;
    if (url) {
      try {
        await postJson(url, { type: "scam-campaign", shadow, campaign: c }, this.cfg.alerts.retry);
      } catch (e) {
        this.metrics.incWebhookFailure("webhook");
        this.log.warn("scam webhook failed", { error: String(e) });
      }
    }
  }

  private printAlert(c: Campaign, sig: ScamSignal) {
    const tag = this.cfg.pilot.env === "shadow" || this.cfg.pilot.alertMode === "test" ? "[SHADOW] " : "";
    const lines = [
      "-".repeat(72),
      `${tag}${c.severity} — Scam/phishing campaign (${c.classification}, confidence ${c.confidence})`,
      `Sender: ${c.sender}`,
      `Token: ${c.representativeQuantity}  contract: ${c.tokenContract}  symbol: ${c.symbol}/${c.precision}  [${c.symbolStatus}]`,
      `Campaign recipients: ${c.recipientCount}+ (transfers ${c.transferCount})`,
      `Normalized memo fingerprint: ${c.memoFingerprint}`,
      `Claimed reward: ${c.rewardPromiseText ?? "-"}   Observed transfer: ${c.representativeQuantity}`,
      `Domain: ${c.defangedDomains.join(", ") || "none"}   status: ${c.domainVerdict ?? "none"}`,
      `First observed: ${c.firstSeen}   Last observed: ${c.lastSeen}   Rate: ${c.rateInsufficientSample ? "insufficient sample" : c.transfersPerMinute + "/min"}`,
      `Signals: ${c.signals.map((s) => "+ " + s).join("  ")}`,
      `Kind: ${sig.kind}  Reason: ${sig.reason}`,
      "Do not visit the URL or connect a wallet. Receiving this token does NOT mean a recipient interacted with the scam.",
      "-".repeat(72),
    ];
    process.stdout.write(lines.join("\n") + "\n");
    process.stdout.write(JSON.stringify({ kind: "scam-alert", campaign: c }) + "\n");
  }

  private writeCampaignEvidence(c: Campaign): string {
    return writeManifestBundle(this.cfg.scam.evidenceDir, c.id, {
      "campaign.json": c,
      "sender.json": { sender: c.sender },
      "token.json": { contract: c.tokenContract, symbol: c.symbol, precision: c.precision, symbolStatus: c.symbolStatus },
      "transactions.json": c.sampleTransactions,
      "memos.json": { originalSampleHashedBeforeSanitization: c.sampleMemoHash, originalSample: c.sampleMemoOriginal, normalizedCore: c.normalizedMemoCore, fingerprint: c.memoFingerprint },
      "domains.json": { domains: c.domains, defanged: c.defangedDomains, primary: c.primaryDomain, verdict: c.domainVerdict, reputation: c.domainReputation },
      "classification.json": { classification: c.classification, severity: c.severity, confidence: c.confidence, score: c.score, breakdown: c.scoreBreakdown, reasons: c.reasons, signals: c.signals, rateInsufficientSample: c.rateInsufficientSample, transfersPerMinute: c.transfersPerMinute, liquidityEvidence: c.liquidityEvidence },
      "clusters.json": { domainCampaigns: c.clusterDomainCampaigns ?? [], memoCampaigns: c.clusterMemoCampaigns ?? [] },
      "wallet_warning.json": buildWalletWarning(c),
      "provenance.json": { note: "Campaign evidence. Memo hashed pre-sanitization for integrity. URLs defanged; never fetched. Recipients receiving a token does NOT imply interaction." },
    });
  }

  /** Write (or refresh) the evidence bundle for a campaign; returns its directory. */
  writeEvidenceFor(id: string): string | null {
    const c = this.campaigns.get(id);
    if (!c) return null;
    return this.writeCampaignEvidence(publicView(c));
  }

  // ---- API accessors ----
  listCampaigns(limit: number, offset: number): Campaign[] {
    return [...this.campaigns.values()].sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1)).slice(offset, offset + limit).map(publicView);
  }
  getCampaign(id: string): Campaign | null {
    const c = this.campaigns.get(id);
    return c ? publicView(c) : null;
  }
  getAccountCampaigns(account: string): Campaign[] {
    return [...(this.accountIndex.get(account) ?? [])].map((id) => this.campaigns.get(id)).filter(Boolean).map((c) => publicView(c as CampaignInternal));
  }
  getDomainCampaigns(domain: string): Campaign[] {
    return [...(this.domainIndex.get(domain.toLowerCase()) ?? [])].map((id) => this.campaigns.get(id)).filter(Boolean).map((c) => publicView(c as CampaignInternal));
  }
  getTokenCampaigns(contract: string, symbol: string): Campaign[] {
    return [...this.campaigns.values()].filter((c) => c.tokenContract === contract && c.symbol === symbol).map(publicView);
  }
}

function index(map: Map<string, Set<string>>, key: string, id: string) {
  const s = map.get(key) ?? new Set<string>();
  s.add(id);
  map.set(key, s);
}

function sevRankSeverity(s: string): number {
  return ["INFORMATIONAL", "MEDIUM", "HIGH", "CRITICAL"].indexOf(s);
}

/** Public projection: strips internal Set/array bookkeeping. */
function publicView(c: CampaignInternal): Campaign {
  const { recipients, recipientTimes, amounts, lastSeenMs, emittedSeverity, crossedThresholds, ...pub } = c;
  void recipients;
  void recipientTimes;
  void amounts;
  void lastSeenMs;
  void emittedSeverity;
  void crossedThresholds;
  return { ...pub };
}
