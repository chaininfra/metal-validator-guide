/**
 * Structured, actionable Telegram alert formatting.
 *
 * Renders distinct labeled fields (Initiator / Attribution / Origin / Transfer / Asset /
 * Recipient / Campaign / Evidence / Confidence / Block-UTC / Transaction). Rules:
 *  - Missing values are OMITTED or rendered `none` — never `(null)`.
 *  - Suspicious domains are defanged in descriptive text; the explorer transaction link may
 *    stay clickable because it points at the configured trusted explorer origin.
 *  - Safety guidance is tailored to the evidence actually present (no generic "don't open the
 *    URL" when there is no URL).
 *  - Rate is shown only with its event count + observation window, or "insufficient sample".
 */
import type { Attribution } from "../detect/attribution";
import { initiatorDisplay } from "../detect/attribution";
import { defangDomain } from "../scam/text";

export interface AlertFields {
  headline: string;
  attribution?: Attribution | null;
  origin?: string | null;             // root contract::action
  transferFrom?: string | null;
  transferTo?: string | null;
  asset?: string | null;              // "5.2150 LOAN@loan.token [TRUSTED]"
  recipient?: string | null;
  campaign?: { events: number; recipients: number; windowMin: number } | null;
  rate?: { perMinute: number; insufficientSample: boolean; events: number; windowMin: number } | null;
  evidence?: string[];                // human descriptions (domains will be defanged)
  confidence?: number | null;
  blockNum?: number | null;
  utc?: string | null;
  explorerTxUrl?: string | null;      // trusted explorer origin — safe to keep clickable
  hasUrlEvidence?: boolean;           // whether a URL/domain lure is part of the evidence
  observeOnly?: boolean;              // protocol incidents: append observe-only guidance
}

function windowLabel(min: number): string {
  if (!isFinite(min) || min <= 0) return "0m";
  if (min < 60) return `${Math.round(min)}m`;
  if (min < 1440) return `${(min / 60).toFixed(1)}h`;
  return `${(min / 1440).toFixed(1)}d`;
}

/** Defang any bare domains inside a free-text evidence string (a.b.com -> a[.]b[.]com). */
function defangText(s: string): string {
  return s.replace(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/gi, (m) => (m.includes(" ") ? m : defangDomain(m)));
}

export function formatTelegramAlert(f: AlertFields): string {
  const lines: string[] = [f.headline, ""];
  const add = (label: string, value: string | null | undefined) => {
    if (value === null || value === undefined || value === "") return;
    lines.push(`${label}: ${value}`);
  };

  if (f.attribution) {
    add("Initiator", initiatorDisplay(f.attribution));
    const showConf = typeof f.attribution.confidence === "number" && f.attribution.method !== "unresolved";
    const conf = showConf ? ` (conf ${f.attribution.confidence.toFixed(2)})` : "";
    add("Attribution", `${f.attribution.method}${conf}`);
  } else {
    add("Initiator", "unresolved");
  }
  add("Origin", f.origin ?? null);
  if (f.transferFrom || f.transferTo) add("Transfer", `${f.transferFrom ?? "none"} → ${f.transferTo ?? "none"}`);
  add("Asset", f.asset ?? null);
  add("Recipient", f.recipient ?? null);
  if (f.campaign) add("Campaign", `${f.campaign.events} events · ${f.campaign.recipients} recipients · ${windowLabel(f.campaign.windowMin)} window`);
  if (f.rate) add("Rate", f.rate.insufficientSample ? "insufficient sample" : `${f.rate.perMinute}/min (${f.rate.events} events · ${windowLabel(f.rate.windowMin)})`);
  if (f.evidence && f.evidence.length) add("Evidence", f.evidence.map(defangText).join("; "));
  if (typeof f.confidence === "number") add("Confidence", f.confidence.toFixed(2));
  if (f.blockNum || f.utc) add("Block/UTC", `${f.blockNum ?? "none"} · ${f.utc ?? "none"}`);
  add("Transaction", f.explorerTxUrl ?? null);

  // Tailored safety guidance — only mention URLs when a URL/domain lure is actually present.
  const guidance: string[] = [];
  if (f.hasUrlEvidence) guidance.push("Do not open the linked domain or connect a wallet.");
  if (f.headline.toLowerCase().includes("campaign") || f.headline.toLowerCase().includes("token")) {
    guidance.push("Receiving a token does not mean a recipient interacted with the sender.");
  }
  if (f.observeOnly) guidance.push("Observe-only: verify against a second endpoint before any human action.");
  if (guidance.length) { lines.push(""); lines.push(guidance.join(" ")); }

  return lines.join("\n");
}

export interface SyntheticTestFields {
  testId: string;
  environment: string;
  generatedAtUtc: string;
  channels: string[];
}

/**
 * Format a SYNTHETIC connectivity-test notification. It is deliberately impossible to mistake
 * for a real incident: prominent test banner; NO severity, NO status, NO contract, NO block,
 * NO initiator/transaction attribution. Only the test metadata + an explicit no-response line.
 */
export function formatSyntheticTest(f: SyntheticTestFields): string {
  return [
    "🧪 SENTINEL TEST — NO BLOCKCHAIN ACTIVITY",
    "",
    `Environment: ${f.environment || "unknown"}`,
    `Test ID: ${f.testId}`,
    `Generated (UTC): ${f.generatedAtUtc}`,
    `Channels tested: ${f.channels.join(", ") || "none"}`,
    "",
    "No transaction was observed and no response is required.",
  ].join("\n");
}
