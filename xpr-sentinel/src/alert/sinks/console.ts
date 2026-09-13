import type { AlertSink } from "./types";
import type { AlertPayload } from "../payload";

/** Human-readable console output. */
export class ConsoleSink implements AlertSink {
  name = "console";
  async send(p: AlertPayload): Promise<void> {
    const bar = "=".repeat(72);
    const tag = p.shadow ? "[SHADOW] " : "";
    const lines = [
      bar,
      `${tag}[${p.severity}] incident ${p.incidentId}  (${p.status})  score=${p.score}  kind=${p.signalKind}`,
      `  time      : ${p.utcTime}`,
      `  account   : ${p.account}${p.accountAgeSeconds !== null ? `  (age ${p.accountAgeSeconds}s)` : ""}`,
      `  action    : ${p.contract}::${p.action}`,
      `  quantity  : ${p.signedQuantity ?? "-"}${p.token ? `  [${p.token.symbol}@${p.token.contract} prec ${p.token.precision}]` : ""}`,
      `  block/tx  : ${p.blockNum ?? "-"}  ${p.trxId ?? "-"}`,
      `  explorer  : ${p.explorerTxUrl ?? p.explorerAccountUrl}`,
      `  rules     : ${p.triggeredRules.join(", ")}`,
      `  score     : ${JSON.stringify(p.scoreBreakdown)}`,
      `  deposits? : priorDepositsFound=${p.priorDepositsFound}`,
      p.reservePctAffected !== null ? `  reserve%  : ${p.reservePctAffected}` : null,
      p.accountingDivergence ? `  solvency  : ${p.accountingDivergence}` : null,
      `  endpoint  : ${p.endpointProvenance}`,
      `  reason    : ${p.reason}`,
      `  actions   : ${p.recommendedHumanActions[0]}`,
      bar,
    ].filter(Boolean);
    process.stdout.write(lines.join("\n") + "\n");
  }
}
