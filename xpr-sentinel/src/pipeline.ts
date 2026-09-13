import type { Config } from "./config";
import type { Store, Cursor } from "./store/types";
import type { Metrics } from "./api/metrics";
import { DetectionEngine, type AlertSignal } from "./detect/engine";
import { AlertRouter } from "./alert/router";
import { decodeAction, type HyperionAction } from "./chain/decoder";
import { dedupKey, type NormalizedEvent } from "./types/events";
import type { Incident } from "./types/incidents";
import { writeEvidenceBundle, type EvidenceInputs } from "./evidence/bundle";
import { Logger } from "./util/logger";

export type EvidenceEnricher = (incident: Incident, triggering: NormalizedEvent) => Promise<EvidenceInputs>;
export type ExtraProcessor = (event: NormalizedEvent, rawAction: HyperionAction, meta: ProcessMeta) => Promise<void>;

export interface ProcessMeta {
  endpointName: string;
  retrievedAt: string;
  libBlock: number;
}

export interface PipelineDeps {
  cfg: Config;
  engine: DetectionEngine;
  store: Store;
  router: AlertRouter;
  metrics: Metrics;
  evidenceEnricher?: EvidenceEnricher;
  extraProcessors?: ExtraProcessor[];
  logger?: Logger;
}

/** Secondary dedup key that survives global_sequence changes on fork re-inclusion. */
function secondaryKey(a: HyperionAction): string {
  return `s:${a.trx_id}:${a.action_ordinal ?? 0}:${a.act.account}:${a.act.name}`;
}

export class Pipeline {
  private log: Logger;
  private lastCursor: Cursor | null = null;
  constructor(private d: PipelineDeps) {
    this.log = (d.logger ?? new Logger()).child("pipeline");
  }

  /** Process one raw Hyperion action. Returns emitted signals (for tests/replay). */
  async processAction(a: HyperionAction, meta: ProcessMeta): Promise<AlertSignal[]> {
    const primary = `p:${a.trx_id}:${String(a.global_sequence)}:${a.action_ordinal ?? 0}:${a.act.account}`;
    const secondary = secondaryKey(a);

    // dedup (primary OR secondary already seen -> duplicate)
    if ((await this.d.store.hasSeen(primary)) || (await this.d.store.hasSeen(secondary))) {
      this.d.metrics.incDuplicates();
      return [];
    }
    await this.d.store.markSeen(primary);
    await this.d.store.markSeen(secondary);

    const irreversible = a.block_num <= meta.libBlock;
    let event: NormalizedEvent;
    try {
      event = decodeAction(a, {
        chainId: this.d.cfg.chain.chainId,
        ingestionEndpoint: meta.endpointName,
        firstSeen: meta.retrievedAt,
        irreversible,
      });
    } catch (e) {
      this.log.warn("decode failed", { trx: a.trx_id, error: String(e) });
      return [];
    }

    // secondary dedup by normalized key too (belt & suspenders)
    void dedupKey(event);

    this.d.metrics.incActions();
    this.d.metrics.incRuleEvals();
    if (irreversible) this.d.engine.setLib(meta.libBlock);

    const signals = this.d.engine.ingest(event);
    for (const sig of signals) {
      await this.d.router.route(sig);
      if (sig.incident.severity === "CRITICAL") {
        await this.writeEvidence(sig.incident, event);
      }
    }

    // extra processors (e.g. scam engine)
    if (this.d.extraProcessors) {
      for (const p of this.d.extraProcessors) {
        try {
          await p(event, a, meta);
        } catch (e) {
          this.log.warn("extra processor failed", { error: String(e) });
        }
      }
    }

    // advance cursor
    this.lastCursor = {
      lastGlobalSequence: String(a.global_sequence),
      lastBlockNum: a.block_num,
      updatedAt: meta.retrievedAt,
    };
    return signals;
  }

  private async writeEvidence(incident: Incident, triggering: NormalizedEvent) {
    if (!this.d.cfg.evidence.enabled) return;
    try {
      const inputs = this.d.evidenceEnricher
        ? await this.d.evidenceEnricher(incident, triggering)
        : { normalizedActions: incident.keyEvents, provenance: { note: "no enricher configured; keyEvents only" } };
      writeEvidenceBundle(this.d.cfg.evidence.dir, incident, inputs);
    } catch (e) {
      this.d.metrics.incEvidenceFailure();
      this.log.error("evidence bundle failed", { incident: incident.id, error: String(e) });
    }
  }

  async persistCursor(): Promise<void> {
    if (this.lastCursor) await this.d.store.setCursor(this.lastCursor);
  }
  cursor(): Cursor | null {
    return this.lastCursor;
  }
}
