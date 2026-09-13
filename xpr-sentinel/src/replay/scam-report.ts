import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig } from "../config";
import { Metrics } from "../api/metrics";
import { ScamEngine } from "../scam/engine";
import { decodeAction, type HyperionAction } from "../chain/decoder";
import type { Campaign } from "../scam/types";
import { Logger } from "../util/logger";

const SAMPLE_DIR = resolve(__dirname, "../../fixtures/scam-sample");

function loadSample(): HyperionAction[] {
  const seen = new Set<string>();
  const out: HyperionAction[] = [];
  for (const f of readdirSync(SAMPLE_DIR).filter((x) => x.endsWith(".json"))) {
    const doc = JSON.parse(readFileSync(resolve(SAMPLE_DIR, f), "utf8"));
    for (const a of (doc.actions ?? []) as HyperionAction[]) {
      const k = `${a.trx_id}:${String(a.global_sequence)}:${a.action_ordinal ?? 0}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(a);
    }
  }
  return out.sort((a, b) => {
    const x = BigInt(String(a.global_sequence));
    const y = BigInt(String(b.global_sequence));
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

interface Review {
  id: string;
  severity: string;
  classification: string;
  recipients: number;
  transfers: number;
  domain: string | null;
  symbolStatus: string;
  label: "True positive" | "Likely true positive" | "Needs review" | "Likely false positive" | "False positive";
  rationale: string;
}

function labelCampaign(c: Campaign): { label: Review["label"]; rationale: string } {
  const has = (s: string) => c.signals.some((x) => x.includes(s));
  const url = has("External claim URL");
  const mismatch = has("Reward grossly exceeds");
  const mass = has("unique recipients");
  const known = has("Known-malicious");
  const impersonation = has("Trusted-symbol impersonation");
  const walletReq = has("Wallet-connect");
  if (c.classification === "likely-legitimate-campaign") return { label: "False positive", rationale: "allowlisted/verified sender — not a scam" };
  if (known || impersonation || walletReq) return { label: "True positive", rationale: "known-malicious domain / symbol impersonation / credential request" };
  if (url && mismatch && mass) return { label: "True positive", rationale: "claim URL + reward mismatch + mass unsolicited distribution" };
  if (url && (mismatch || mass)) return { label: "Likely true positive", rationale: "claim URL plus reward mismatch or mass distribution" };
  if (c.classification === "suspicious" && (url || mismatch)) return { label: "Likely true positive", rationale: "suspicious with claim URL or reward mismatch" };
  if (c.classification === "unverified-token" && c.transferCount <= 2 && !url) return { label: "Needs review", rationale: "single/low unverified-token transfer, no URL — could be benign token receipt or spam" };
  if (c.symbolStatus === "TRUSTED" && !url && !mismatch) return { label: "Likely false positive", rationale: "trusted native token, no URL, no mismatch — likely ordinary transfer with a memo" };
  return { label: "Needs review", rationale: "insufficient distinguishing signals" };
}

function pctl(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i] as number;
}

export async function runScamReport() {
  const cfg = loadConfig();
  const engine = new ScamEngine(cfg, new Metrics(), new Logger("error"));
  const actions = loadSample();
  for (const a of actions) {
    const evt = decodeAction(a, { chainId: cfg.chain.chainId, ingestionEndpoint: "fixture", firstSeen: (a.timestamp || "") + "Z", irreversible: true });
    await engine.ingest(evt);
  }
  const campaigns = engine.listCampaigns(100000, 0);

  const bySeverity: Record<string, number> = {};
  const byClass: Record<string, number> = {};
  const senders = new Set<string>();
  const domains = new Set<string>();
  const fps = new Set<string>();
  let noUrl = 0, massOnly = 0, knownMal = 0, trustedTok = 0, ghostTok = 0, allowlisted = 0;
  const transferCounts: number[] = [];
  for (const c of campaigns) {
    bySeverity[c.severity] = (bySeverity[c.severity] ?? 0) + 1;
    byClass[c.classification] = (byClass[c.classification] ?? 0) + 1;
    senders.add(c.sender);
    if (c.primaryDomain) domains.add(c.primaryDomain);
    if (c.memoFingerprint !== "nomemo") fps.add(c.memoFingerprint);
    transferCounts.push(c.transferCount);
    const url = c.domains.length > 0;
    if (!url) noUrl += 1;
    const mass = c.signals.some((s) => s.includes("unique recipients"));
    if (mass && !url && !c.signals.some((s) => s.includes("Reward"))) massOnly += 1;
    if (c.domainVerdict === "known-malicious") knownMal += 1;
    if (c.symbolStatus === "TRUSTED") trustedTok += 1;
    if (c.symbolStatus === "UNKNOWN" || c.symbolStatus === "LOOKALIKE_SYMBOL") ghostTok += 1;
    if (c.classification === "likely-legitimate-campaign") allowlisted += 1;
  }
  transferCounts.sort((a, b) => a - b);

  const top20 = [...campaigns].sort((a, b) => b.recipientCount - a.recipientCount).slice(0, 20)
    .map((c) => ({ id: c.id, sender: c.sender, recipients: c.recipientCount, severity: c.severity, classification: c.classification, domain: c.primaryDomain, symbolStatus: c.symbolStatus }));

  // deterministic sample: sort by id within severity buckets
  const byId = (a: Campaign, b: Campaign) => (a.id < b.id ? -1 : 1);
  const crit = campaigns.filter((c) => c.severity === "CRITICAL").sort(byId).slice(0, 20);
  const high = campaigns.filter((c) => c.severity === "HIGH").sort(byId).slice(0, 15);
  const med = campaigns.filter((c) => c.severity === "MEDIUM").sort(byId).slice(0, 10);
  const low = campaigns.filter((c) => c.severity === "INFORMATIONAL").sort(byId).slice(0, 8);
  const sample = [...crit, ...high, ...med, ...low];
  const reviews: Review[] = sample.map((c) => {
    const { label, rationale } = labelCampaign(c);
    return { id: c.id, severity: c.severity, classification: c.classification, recipients: c.recipientCount, transfers: c.transferCount, domain: c.primaryDomain, symbolStatus: c.symbolStatus, label, rationale };
  });

  const reviewCounts: Record<string, number> = {};
  for (const r of reviews) reviewCounts[r.label] = (reviewCounts[r.label] ?? 0) + 1;
  const tp = (reviewCounts["True positive"] ?? 0) + (reviewCounts["Likely true positive"] ?? 0);
  const fp = (reviewCounts["False positive"] ?? 0) + (reviewCounts["Likely false positive"] ?? 0);
  const decided = tp + fp;
  const precision = decided > 0 ? tp / decided : null;

  // clustering integrity: a (sender|token|memoFp) triple must map to exactly ONE campaign
  const tripleToIds = new Map<string, Set<string>>();
  for (const c of campaigns) {
    const key = `${c.sender}|${c.tokenContract}:${c.symbol}:${c.precision}|${c.memoFingerprint}`;
    const s = tripleToIds.get(key) ?? new Set<string>();
    s.add(c.id);
    tripleToIds.set(key, s);
  }
  const fragmented = [...tripleToIds.values()].filter((s) => s.size > 1).length;

  return {
    generatedNote: "Deterministic run over a live sample fixture (fixtures/scam-sample/*). Not the original in-memory live run; used to characterize the campaign population and methodology.",
    sampleActions: actions.length,
    totalCampaigns: campaigns.length,
    bySeverity, byClassification: byClass,
    uniqueSenders: senders.size, uniqueDomains: domains.size, uniqueMemoFingerprints: fps.size,
    transfersPerCampaign: { min: transferCounts[0] ?? 0, median: pctl(transferCounts, 50), p95: pctl(transferCounts, 95), max: transferCounts[transferCounts.length - 1] ?? 0, mean: transferCounts.length ? +(transferCounts.reduce((a, b) => a + b, 0) / transferCounts.length).toFixed(2) : 0 },
    campaignsNoUrl: noUrl,
    campaignsMassDistributionOnly: massOnly,
    campaignsKnownMaliciousDomain: knownMal,
    campaignsTrustedNativeToken: trustedTok,
    campaignsUnverifiedOrGhostToken: ghostTok,
    campaignsAllowlistedLegit: allowlisted,
    top20ByRecipients: top20,
    sampleReviewed: reviews.length,
    reviewLabelCounts: reviewCounts,
    initialPrecisionEstimate: precision,
    precisionCaveat: "Heuristic labels on a small deterministic sample — NOT a production false-positive rate.",
    clustering: { fragmentedTriples: fragmented, note: fragmented === 0 ? "no (sender|token|memo) triple split across multiple campaigns" : "fragmentation detected" },
    reviews,
  };
}

async function main() {
  const r = await runScamReport();
  process.stdout.write(JSON.stringify(r, null, 2) + "\n");
}
if (require.main === module) main().catch((e) => { process.stderr.write(String(e?.stack || e) + "\n"); process.exit(1); });
