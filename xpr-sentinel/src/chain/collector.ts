import type { Config } from "../config";
import { EndpointManager } from "./endpoints";
import { getActions } from "./client";
import { Backoff, sleep } from "../util/backoff";
import { Logger } from "../util/logger";
import type { HyperionAction } from "./decoder";
import type { Metrics } from "../api/metrics";

export interface CollectedBatch {
  actions: HyperionAction[];
  endpointName: string;
  endpointUrl: string;
  retrievedAt: string;
  libBlock: number;
  headBlock: number;
  /** the contract-filter this batch was fetched under. */
  polledContract: string;
}

interface ContractCursor {
  /** inclusive `after` timestamp for the next query. */
  afterTs: string;
  /** page offset within a dense timestamp (to drain > limit actions at one time). */
  skip: number;
  /** highest global_sequence already emitted for this contract (monotonic). */
  lastGs: bigint;
}

function addMs(iso: string, ms: number): string {
  const base = /[zZ]$/.test(iso) ? iso : iso + "Z";
  return new Date(Date.parse(base) + ms).toISOString().replace("Z", "");
}

/**
 * Hyperion-polling collector (SHIP-streaming-ready interface).
 *
 * Correctness & efficiency guarantees:
 *  - Per-contract cursor prevents a busy contract from dragging a quiet one
 *    forward (no skipped low-traffic actions).
 *  - A monotonic global_sequence emission filter means an action is emitted at
 *    most ONCE per contract, regardless of Hyperion's inclusive `after`
 *    semantics — eliminating boundary re-emission.
 *  - `skip`-based draining guarantees forward progress even when more than
 *    `limit` actions share a single (0.5s) block timestamp, so the watermark can
 *    never get stuck re-fetching the same dense second.
 * The pipeline's persistent de-dup remains the cross-endpoint / fork backstop.
 */
export class Collector {
  private log: Logger;
  private stopped = false;
  private backoff: Backoff;
  private cursors = new Map<string, ContractCursor>();
  private maxProcessedBlock = 0;

  constructor(
    private cfg: Config,
    private endpoints: EndpointManager,
    private onBatch: (b: CollectedBatch) => Promise<void>,
    startAfterIso?: string,
    logger?: Logger,
    private metrics?: Metrics,
  ) {
    this.log = (logger ?? new Logger()).child("collector");
    this.backoff = new Backoff({ baseMs: cfg.chain.backoff.baseMs, maxMs: cfg.chain.backoff.maxMs, factor: cfg.chain.backoff.factor });
    const start = startAfterIso ?? new Date(Date.now() - 60_000).toISOString();
    for (const c of cfg.monitoredContracts) this.cursors.set(c, { afterTs: start, skip: 0, lastGs: 0n });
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
      const dur = Date.now() - started;
      this.metrics?.setPollDuration(dur);
      sinceHealthCheck += dur;
      if (sinceHealthCheck >= this.cfg.chain.healthCheckIntervalMs) {
        await this.endpoints.checkAll();
        sinceHealthCheck = 0;
      }
      const wait = Math.max(0, this.cfg.chain.pollIntervalMs - dur);
      await sleep(wait);
    }
  }

  /** One poll across all monitored contracts (used by runForever; testable). */
  async pollCycle(): Promise<void> {
    const ep = this.endpoints.pick();
    if (!ep) throw new Error("no healthy chain-id-valid endpoint available");
    const libBlock = this.endpoints.maxLib();
    const headBlock = this.endpoints.maxHead();
    const limit = this.cfg.chain.actionsPerPoll;

    for (const contract of this.cfg.monitoredContracts) {
      const cur = this.cursors.get(contract)!;
      const page = await this.fetchOnce(ep.url, contract, cur.afterTs, cur.skip);

      // Emit only actions strictly newer than what we've already emitted.
      const fresh = page.filter((a) => BigInt(String(a.global_sequence)) > cur.lastGs);
      if (fresh.length > 0) {
        await this.onBatch({
          actions: fresh,
          endpointName: ep.name,
          endpointUrl: ep.url,
          retrievedAt: new Date().toISOString(),
          libBlock,
          headBlock,
          polledContract: contract,
        });
        for (const a of fresh) if (a.block_num > this.maxProcessedBlock) this.maxProcessedBlock = a.block_num;
      }

      if (page.length === 0) {
        // Empty at (afterTs, skip>0): we consumed all actions at this timestamp
        // (exact multiple of limit) -> step just past it. skip==0 empty = quiet tail.
        if (cur.skip > 0) {
          cur.afterTs = addMs(cur.afterTs, 1);
          cur.skip = 0;
        }
        continue;
      }

      let maxTs = cur.afterTs;
      let maxGs = cur.lastGs;
      for (const a of page) {
        const t = a.timestamp || a["@timestamp"] || "";
        if (t > maxTs) maxTs = t;
        const gs = BigInt(String(a.global_sequence));
        if (gs > maxGs) maxGs = gs;
      }
      cur.lastGs = maxGs;
      const countAtMaxTs = page.filter((a) => (a.timestamp || a["@timestamp"] || "") === maxTs).length;

      if (page.length === limit) {
        // Full page: there may be MORE actions at maxTs. Re-query from maxTs, skipping
        // the ones at maxTs we've already consumed. This guarantees forward progress
        // even when a single 0.5s block holds far more than `limit` actions.
        const priorAtMaxTs = maxTs === cur.afterTs ? cur.skip : 0;
        cur.afterTs = maxTs;
        cur.skip = priorAtMaxTs + countAtMaxTs;
      } else {
        // Partial page => reached the tail for this contract; step just past the last block.
        cur.afterTs = addMs(maxTs, 1);
        cur.skip = 0;
      }
    }

    if (this.maxProcessedBlock > 0) {
      this.metrics?.setGauge("xpr_sentinel_head_ingestion_lag_blocks", Math.max(0, headBlock - this.maxProcessedBlock));
    }
  }

  /** Fetch a bounded page of recent actions for one contract. Tries failover on error. */
  private async fetchOnce(primaryUrl: string, contract: string, after: string, skip: number): Promise<HyperionAction[]> {
    const urls = [primaryUrl, ...this.endpoints.ordered().map((r) => r.url)].filter((v, i, arr) => arr.indexOf(v) === i);
    let lastErr: unknown;
    for (const url of urls) {
      try {
        const res = await getActions(url, {
          filter: `${contract}:*`,
          after,
          skip: skip > 0 ? skip : undefined,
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

  /** Exposed for tests/inspection. */
  watermarkFor(contract: string): string | undefined {
    return this.cursors.get(contract)?.afterTs;
  }
  maxBlock(): number {
    return this.maxProcessedBlock;
  }
}
