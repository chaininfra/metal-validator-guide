import type { Config } from "../config";
import type { Incident, SerializedEvent } from "../types/incidents";
import type { DetectionState } from "../detect/state";
import type { SignalKind } from "../detect/engine";
import type { Attribution } from "../detect/attribution";

export interface AlertPayload {
  incidentId: string;
  signalKind: SignalKind;
  status: "TENTATIVE" | "IRREVERSIBLE";
  severity: string;
  score: number;
  utcTime: string;
  account: string;
  accountAgeSeconds: number | null;
  contract: string;
  action: string;
  signedQuantity: string | null;
  token: { contract: string; symbol: string; precision: number } | null;
  blockNum: number | null;
  trxId: string | null;
  explorerAccountUrl: string;
  explorerTxUrl: string | null;
  triggeredRules: string[];
  scoreBreakdown: Record<string, number>;
  parentAndInlineActions: SerializedEvent[];
  priorDepositsFound: boolean;
  reservePctAffected: number | null;
  accountingDivergence: string | null;
  endpointProvenance: string;
  recommendedHumanActions: string[];
  reason: string;
  shadow: boolean;
  mode: string;
  attribution: Attribution | null;
}

const RECOMMENDED_ACTIONS = [
  "OBSERVE ONLY — this service does not sign, broadcast, pause, or seize.",
  "Validate the incident against a second independent endpoint/explorer.",
  "Preserve the evidence bundle (see evidenceDir) and confirm manifest.sha256.",
  "Notify the on-call protocol/security responders per INCIDENT_RUNBOOK.md.",
  "If confirmed, humans may prepare an UNSIGNED pause proposal/runbook (never auto-executed).",
];

export function buildAlertPayload(
  incident: Incident,
  trigger: SerializedEvent | null,
  kind: SignalKind,
  reason: string,
  state: DetectionState,
  cfg: Config,
): AlertPayload {
  const acc = state.accounts.get(incident.account);
  let ageSec: number | null = null;
  if (acc?.createdAt !== undefined && trigger) {
    ageSec = Math.round((Date.parse(trigger.blockTime) - acc.createdAt) / 1000);
  }

  // reserve pct + divergence from hit data if present
  let reservePct: number | null = null;
  let divergence: string | null = null;
  for (const h of incident.hits) {
    if (h.ruleId === "XPR-005" && typeof (h.data as any)?.pct === "number") reservePct = (h.data as any).pct;
    if (h.ruleId === "XPR-004") divergence = h.detail;
  }

  const token = trigger?.asset
    ? { contract: trigger.asset.tokenContract, symbol: trigger.asset.symbol, precision: trigger.asset.precision }
    : null;

  return {
    incidentId: incident.id,
    signalKind: kind,
    status: incident.status,
    severity: incident.severity,
    score: incident.score,
    utcTime: trigger?.blockTime ?? incident.updatedAt,
    account: incident.account,
    accountAgeSeconds: ageSec,
    contract: trigger?.contract ?? incident.protocol,
    action: trigger?.action ?? "",
    signedQuantity: trigger?.asset?.formatted ?? null,
    token,
    blockNum: trigger?.blockNum ?? incident.firstBlockNum,
    trxId: trigger?.trxId ?? incident.firstTrxId,
    explorerAccountUrl: cfg.chain.explorerAccountUrl + incident.account,
    explorerTxUrl: trigger?.trxId ? cfg.chain.explorerTxUrl + trigger.trxId : null,
    attribution: trigger?.attribution ?? null,
    triggeredRules: incident.ruleIds,
    scoreBreakdown: incident.scoreBreakdown,
    parentAndInlineActions: incident.keyEvents.slice(-12),
    priorDepositsFound: state.hasDeposit(incident.account, incident.protocol),
    reservePctAffected: reservePct,
    accountingDivergence: divergence,
    endpointProvenance: trigger?.ingestionEndpoint ?? incident.ingestionEndpoint,
    recommendedHumanActions: RECOMMENDED_ACTIONS,
    reason,
    shadow: cfg.pilot.env === "shadow" || cfg.pilot.alertMode === "test",
    mode: cfg.pilot.env === "shadow" ? "SHADOW" : "PRODUCTION",
  };
}
