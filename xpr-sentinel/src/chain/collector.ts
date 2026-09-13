import type { Config } from "../config";
import { EndpointManager } from "./endpoints";
import { getActions } from "./client";
import { Backoff, sleep } from "../util/backoff";
import { Logger } from "../util/logger";
import type { HyperionAction } from "./decoder";

export interface CollectedBatch {
  actions: HyperionAction[];
  endpointName: string;
  endpointUrl: string;
  retrievedAt: string;
  libBlock: number;
  headBlock: number;
}

/**
 * Hyperion-polling collector. Designed so a SHIP (State History Plugin)
 * streaming source can replace `fetchOnce` later without changing the pipeline.
 *
 * Polls each monitored contract for recent actions since the cursor time,
 * across the best healthy endpoint with automatic failover + backoff+jitter.
 */
export class Collector {
  private log: Logger;
  private stopped = false;
  private backoff: Backoff;
  /** last block time (ISO) processed, used as the `after` watermark. */
  private afterWatermark: string;

  constructor(
    private cfg: Config,
    private endpoints: EndpointManager,
    private onBatch: (b: CollectedBatch) => Promise<void>,
    startAfterIso?: string,
    logger?: Logger,
  ) {
    this.log = (logger ?? new Logger()).child("collector");
    this.backoff = new Backoff({ baseMs: cfg.chain.backoff.baseMs, maxMs: cfg.chain.backoff.maxMs, factor: cfg.chain.backoff.factor });
    this.afterWatermark = startAfterIso ?? new Date(Date.now() - 60_000).toISOString();
  }

  stop() {
    this.stopped = true;
  }

  async runForever(): Promise<void> {
    await this.endpoints.checkAll();
    let sinceHealthCheck = 0;
    while (!this.stopped) {
      const started = Date.now();
      try {
        await this.pollCycle();
        this.backoff.reset();
      } catch (e) {
        const d = this.backoff.next();
        this.log.warn("poll cycle failed; backing off", { error: String(e), backoffMs: d });
        await sleep(d);
      }
      sinceHealthCheck += Date.now() - started;
      if (sinceHealthCheck >= this.cfg.chain.healthCheckIntervalMs) {
        await this.endpoints.checkAll();
        sinceHealthCheck = 0;
      }
      const wait = Math.max(0, this.cfg.chain.pollIntervalMs - (Date.now() - started));
      await sleep(wait);
    }
  }

  /** One poll across all monitored contracts (used by runForever; testable). */
  async pollCycle(): Promise<void> {
    const ep = this.endpoints.pick();
    if (!ep) throw new Error("no healthy chain-id-valid endpoint available");
    const libBlock = this.endpoints.maxLib();
    const headBlock = this.endpoints.maxHead();
    let maxTime = this.afterWatermark;

    for (const contract of this.cfg.monitoredContracts) {
      const batch = await this.fetchOnce(ep.url, contract);
      if (batch.length > 0) {
        await this.onBatch({
          actions: batch,
          endpointName: ep.name,
          endpointUrl: ep.url,
          retrievedAt: new Date().toISOString(),
          libBlock,
          headBlock,
        });
        for (const a of batch) {
          const t = a.timestamp || a["@timestamp"] || "";
          if (t > maxTime) maxTime = t;
        }
      }
    }
    this.afterWatermark = maxTime;
  }

  /** Fetch a bounded page of recent actions for one contract. Tries failover on error. */
  private async fetchOnce(primaryUrl: string, contract: string): Promise<HyperionAction[]> {
    const urls = [primaryUrl, ...this.endpoints.ordered().map((r) => r.url)].filter((v, i, arr) => arr.indexOf(v) === i);
    let lastErr: unknown;
    for (const url of urls) {
      try {
        const res = await getActions(url, {
          filter: `${contract}:*`,
          after: this.afterWatermark,
          sort: "asc",
          limit: this.cfg.chain.actionsPerPoll,
        });
        return (res.actions ?? []) as HyperionAction[];
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr ?? new Error("all endpoints failed");
  }
}
