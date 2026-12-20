/**
 * Routing backtest — old (pre-gateway) vs new (evidence-aware) Telegram routing.
 *
 * IMPORTANT (audit honesty): the full production alert stream from 2026-09-13T06:20:46Z is
 * NOT recoverable (detections were never persisted before this change, and container logs
 * were destroyed across redeploys — see the audit report). This backtest therefore runs a
 * REPRESENTATIVE fixture set built from the known/verified cases (nobreed, xprdrops, the
 * reclassified XMT event) plus the documented "protocol noise" accounts. Scam classifications
 * used here match what the live ScamEngine produces (cross-verified by the acceptance tests).
 *
 * OLD routing model: any detection with proposed severity >= MEDIUM was delivered to Telegram
 * immediately (the pre-gateway behavior). NEW routing: the evidence-aware policy in
 * src/alert/routing.ts. The backtest asserts NO known true positive is lost.
 */
import { decideDelivery, type RoutingInput } from "../alert/routing";

interface Fixture {
  name: string;
  analyst: "confirmed_tp" | "false_positive" | "benign_expected" | "uncertain";
  proposedSeverity: string;
  input: RoutingInput;
  note: string;
}

const P = (o: Partial<Extract<RoutingInput, { category: "protocol" }>> & { severity: string }): RoutingInput => ({
  category: "protocol", severity: o.severity, hasProtocolInvariant: !!o.hasProtocolInvariant,
  isAccountOrGovernanceSecurity: !!o.isAccountOrGovernanceSecurity, independentSignalCount: o.independentSignalCount ?? 1,
  actionable: !!o.actionable,
});
const S = (o: Partial<Extract<RoutingInput, { category: "scam" }>> & { severity: string }): RoutingInput => ({
  category: "scam", severity: o.severity, knownMaliciousDomain: !!o.knownMaliciousDomain, deceptiveUrl: !!o.deceptiveUrl,
  impersonation: !!o.impersonation, credentialOrWalletRequest: !!o.credentialOrWalletRequest,
  coordinatedDistribution: !!o.coordinatedDistribution, recipientThresholdMet: !!o.recipientThresholdMet,
  materialValueMismatch: !!o.materialValueMismatch, independentSignalCount: o.independentSignalCount ?? 1,
});

export const FIXTURES: Fixture[] = [
  { name: "nobreed negative-withdraw probe", analyst: "confirmed_tp", proposedSeverity: "CRITICAL", input: P({ severity: "CRITICAL", hasProtocolInvariant: true, independentSignalCount: 2, actionable: true }), note: "XPR-001/002 hard invariant; the exploit probe" },
  { name: "xprdrops phishing (first transfer)", analyst: "confirmed_tp", proposedSeverity: "HIGH", input: S({ severity: "HIGH", deceptiveUrl: true, materialValueMismatch: true, independentSignalCount: 3 }), note: "URL + reward mismatch + untrusted domain" },
  { name: "counterfeit XMT (wrong contract)", analyst: "confirmed_tp", proposedSeverity: "HIGH", input: S({ severity: "HIGH", impersonation: true, independentSignalCount: 2 }), note: "trusted-symbol impersonation" },
  { name: "malicious-domain campaign", analyst: "confirmed_tp", proposedSeverity: "CRITICAL", input: S({ severity: "CRITICAL", knownMaliciousDomain: true, deceptiveUrl: true, independentSignalCount: 2 }), note: "reputation denylist hit" },
  { name: "governance setcode/updateauth (XPR-011)", analyst: "confirmed_tp", proposedSeverity: "HIGH", input: P({ severity: "HIGH", isAccountOrGovernanceSecurity: true, independentSignalCount: 1 }), note: "contract-code/permission change" },

  { name: "XMT metallicus single transfer (original FP)", analyst: "false_positive", proposedSeverity: "MEDIUM", input: S({ severity: "MEDIUM", independentSignalCount: 2 }), note: "pre-fix: unverified-token + noLiquidity; verified/liquid; no evidence" },
  { name: "ghost token single transfer, no URL", analyst: "false_positive", proposedSeverity: "MEDIUM", input: S({ severity: "MEDIUM", independentSignalCount: 1 }), note: "risk indicators only, no campaign evidence" },
  { name: "fresh-account single behavioral HIGH (XPR-007)", analyst: "uncertain", proposedSeverity: "HIGH", input: P({ severity: "HIGH", independentSignalCount: 1 }), note: "single non-invariant behavioral signal" },

  { name: "lending.loan repay (trusted, no memo)", analyst: "benign_expected", proposedSeverity: "INFORMATIONAL", input: P({ severity: "INFORMATIONAL", independentSignalCount: 0 }), note: "expected lending activity" },
  { name: "proton.swaps swaplog (trusted)", analyst: "benign_expected", proposedSeverity: "INFORMATIONAL", input: P({ severity: "INFORMATIONAL", independentSignalCount: 0 }), note: "expected DEX activity" },
  { name: "xtokens bridge transfer (trusted, no memo)", analyst: "benign_expected", proposedSeverity: "INFORMATIONAL", input: S({ severity: "INFORMATIONAL", independentSignalCount: 0 }), note: "expected bridge activity" },
];

const SEV_RANK: Record<string, number> = { INFORMATIONAL: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };
const MEDIUM_RANK = 1;
/** OLD routing: deliver immediately if proposed severity >= MEDIUM (pre-gateway behavior). */
function oldDeliver(sev: string): boolean {
  return (SEV_RANK[sev] ?? 0) >= MEDIUM_RANK;
}

export interface BacktestReport {
  generated: number;
  oldDelivered: number;
  newDelivered: number;
  newSuppressed: number;
  changed: Array<{ name: string; old: boolean; new: boolean; reason: string; analyst: string }>;
  knownTruePositivesLost: string[];
  falsePositivesSuppressed: string[];
  uncertain: string[];
  rows: Array<{ name: string; analyst: string; severity: string; old: boolean; new: boolean; reason: string }>;
}

export function runBacktest(): BacktestReport {
  const rows: BacktestReport["rows"] = [];
  const changed: BacktestReport["changed"] = [];
  const knownTruePositivesLost: string[] = [];
  const falsePositivesSuppressed: string[] = [];
  const uncertain: string[] = [];
  let oldDelivered = 0, newDelivered = 0;

  for (const f of FIXTURES) {
    const decision = decideDelivery(f.input);
    const oldD = oldDeliver(f.proposedSeverity);
    const newD = decision.deliverNow;
    if (oldD) oldDelivered++;
    if (newD) newDelivered++;
    rows.push({ name: f.name, analyst: f.analyst, severity: f.proposedSeverity, old: oldD, new: newD, reason: decision.reasonCode });
    if (oldD !== newD) changed.push({ name: f.name, old: oldD, new: newD, reason: decision.reasonCode, analyst: f.analyst });
    if (f.analyst === "confirmed_tp" && !newD) knownTruePositivesLost.push(f.name);
    if (f.analyst === "false_positive" && oldD && !newD) falsePositivesSuppressed.push(f.name);
    if (f.analyst === "uncertain") uncertain.push(`${f.name} (new: ${newD ? "deliver" : "persist_only"} — ${decision.reasonCode})`);
  }

  return {
    generated: FIXTURES.length,
    oldDelivered,
    newDelivered,
    newSuppressed: FIXTURES.length - newDelivered,
    changed,
    knownTruePositivesLost,
    falsePositivesSuppressed,
    uncertain,
    rows,
  };
}

function main() {
  const r = runBacktest();
  const lines: string[] = [];
  lines.push("# Routing backtest — old vs new (representative fixtures)\n");
  lines.push(`generated=${r.generated}  oldTelegram=${r.oldDelivered}  newTelegram=${r.newDelivered}  suppressed(new)=${r.newSuppressed}\n`);
  lines.push("| fixture | analyst | severity | old | new | reason |");
  lines.push("|---|---|---|---|---|---|");
  for (const row of r.rows) lines.push(`| ${row.name} | ${row.analyst} | ${row.severity} | ${row.old ? "send" : "hold"} | ${row.new ? "send" : "hold"} | ${row.reason} |`);
  lines.push("");
  lines.push(`Routing changed (${r.changed.length}): ` + r.changed.map((c) => `${c.name} [${c.old ? "send" : "hold"}→${c.new ? "send" : "hold"}: ${c.reason}]`).join("; "));
  lines.push(`False positives now suppressed: ${r.falsePositivesSuppressed.join(", ") || "none"}`);
  lines.push(`Uncertain: ${r.uncertain.join("; ") || "none"}`);
  lines.push(`Known true positives LOST: ${r.knownTruePositivesLost.join(", ") || "NONE ✓"}`);
  process.stdout.write(lines.join("\n") + "\n");
  if (r.knownTruePositivesLost.length > 0) { process.stderr.write("FAIL: a known true positive would be lost\n"); process.exit(1); }
}

// Run when invoked directly (tsx/node), not when imported by tests.
if (process.argv[1] && /routing-backtest\.(ts|js)$/.test(process.argv[1])) main();
