/** Minimal Prometheus text-format metrics registry (no external dependency). */

type Labels = Record<string, string>;

function labelKey(name: string, labels?: Labels): string {
  if (!labels || Object.keys(labels).length === 0) return name;
  const parts = Object.keys(labels)
    .sort()
    .map((k) => `${k}="${String(labels[k]).replace(/"/g, '\\"')}"`);
  return `${name}{${parts.join(",")}}`;
}

export class Metrics {
  private counters = new Map<string, number>();
  private gauges = new Map<string, number>();
  private help = new Map<string, string>();

  registerHelp(name: string, help: string) {
    this.help.set(name, help);
  }

  inc(name: string, labels?: Labels, by = 1) {
    const k = labelKey(name, labels);
    this.counters.set(k, (this.counters.get(k) ?? 0) + by);
  }
  setGauge(name: string, value: number, labels?: Labels) {
    this.gauges.set(labelKey(name, labels), value);
  }

  // --- typed helpers used across the app ---
  incAlert(severity: string) {
    this.inc("xpr_sentinel_alerts_total", { severity });
  }
  incWebhookFailure(sink: string) {
    this.inc("xpr_sentinel_webhook_failures_total", { sink });
  }
  incActions(n = 1) {
    this.inc("xpr_sentinel_actions_processed_total", undefined, n);
  }
  incDuplicates(n = 1) {
    this.inc("xpr_sentinel_duplicate_actions_total", undefined, n);
  }
  // --- Phase 1 duplicate-accounting counters ---
  incObserved(n = 1) {
    this.inc("xpr_sentinel_actions_observed_total", undefined, n);
  }
  incUnique(n = 1) {
    this.inc("xpr_sentinel_actions_unique_total", undefined, n);
  }
  incDuplicateReason(reason: string, endpoint: string, n = 1) {
    this.inc("xpr_sentinel_actions_duplicate_total", { reason, endpoint }, n);
  }
  incCursorRewind(endpoint: string, n = 1) {
    this.inc("xpr_sentinel_cursor_rewinds_total", { endpoint }, n);
  }
  incRuleEvals(n = 1) {
    this.inc("xpr_sentinel_rule_evaluations_total", undefined, n);
  }
  incEvidenceFailure() {
    this.inc("xpr_sentinel_evidence_bundle_failures_total");
  }
  incCampaigns() {
    this.inc("xpr_sentinel_scam_campaigns_total");
  }
  incPhishingMemos() {
    this.inc("xpr_sentinel_phishing_memos_total");
  }
  setLatestBlock(n: number) {
    this.setGauge("xpr_sentinel_latest_block", n);
  }
  setLibLag(n: number) {
    this.setGauge("xpr_sentinel_lib_lag_blocks", n);
  }
  setPollDuration(ms: number) {
    this.setGauge("xpr_sentinel_poll_duration_ms", ms);
  }
  setEndpointHealth(name: string, score: number) {
    this.setGauge("xpr_sentinel_endpoint_health", score, { endpoint: name });
  }
  setAccountingDivergence(protocol: string, token: string, shortfall: number) {
    this.setGauge("xpr_sentinel_accounting_divergence", shortfall, { protocol, token });
  }

  render(): string {
    const out: string[] = [];
    const emitted = new Set<string>();
    const emitHelp = (base: string) => {
      if (emitted.has(base)) return;
      emitted.add(base);
      const h = this.help.get(base);
      if (h) out.push(`# HELP ${base} ${h}`);
    };
    for (const [k, v] of this.counters) {
      const base = k.split("{")[0] as string;
      emitHelp(base);
      out.push(`# TYPE ${base} counter`);
      out.push(`${k} ${v}`);
    }
    for (const [k, v] of this.gauges) {
      const base = k.split("{")[0] as string;
      emitHelp(base);
      out.push(`# TYPE ${base} gauge`);
      out.push(`${k} ${v}`);
    }
    return out.join("\n") + "\n";
  }
}
