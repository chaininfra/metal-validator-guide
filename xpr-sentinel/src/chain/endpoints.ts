import type { Config } from "../config";
import type { EndpointHealthRecord } from "../store/types";
import { getInfo, type ChainInfo } from "./client";
import { Logger } from "../util/logger";

export interface EndpointDef {
  name: string;
  url: string;
  priority: number;
}

type InfoFn = (url: string, timeoutMs?: number) => Promise<ChainInfo>;

/**
 * Endpoint health & failover manager.
 * - Verifies chain_id on every health check.
 * - NEVER selects an endpoint whose chain_id differs from the configured one.
 * - Scores endpoints by health, chain-id validity, head freshness and latency.
 */
export class EndpointManager {
  private records = new Map<string, EndpointHealthRecord>();
  private log: Logger;
  constructor(private cfg: Config, private infoFn: InfoFn = getInfo, logger?: Logger) {
    this.log = (logger ?? new Logger()).child("endpoints");
    for (const e of cfg.chain.endpoints) {
      this.records.set(e.name, {
        name: e.name, url: e.url, healthy: false, chainIdOk: false,
        headBlock: 0, libBlock: 0, latencyMs: 0, score: 0, lastCheck: new Date(0).toISOString(),
      });
    }
  }

  async checkAll(): Promise<EndpointHealthRecord[]> {
    await Promise.all(this.cfg.chain.endpoints.map((e) => this.checkOne(e)));
    return this.snapshot();
  }

  private async checkOne(e: EndpointDef): Promise<void> {
    const rec = this.records.get(e.name)!;
    const start = Date.now();
    try {
      const info = await this.infoFn(e.url, 8000);
      const latency = Date.now() - start;
      const chainIdOk = info.chain_id === this.cfg.chain.chainId;
      rec.chainIdOk = chainIdOk;
      rec.headBlock = info.head_block_num;
      rec.libBlock = info.last_irreversible_block_num;
      rec.latencyMs = latency;
      rec.lastCheck = new Date().toISOString();
      if (!chainIdOk) {
        rec.healthy = false;
        rec.score = 0;
        rec.lastError = `chain_id mismatch: got ${info.chain_id}`;
        this.log.warn("endpoint chain_id mismatch — excluded", { endpoint: e.name, got: info.chain_id });
      } else {
        rec.healthy = true;
        delete rec.lastError;
        // score: base 100, penalise latency, reward priority (lower = better)
        const latPenalty = Math.min(50, latency / 40);
        const prioBonus = Math.max(0, 20 - e.priority / 5);
        rec.score = Math.max(0, 100 - latPenalty + prioBonus);
      }
    } catch (err) {
      rec.healthy = false;
      rec.chainIdOk = false;
      rec.score = 0;
      rec.latencyMs = Date.now() - start;
      rec.lastCheck = new Date().toISOString();
      rec.lastError = String(err);
    }
  }

  /** Best healthy, chain-id-valid endpoint (highest score). null if none. */
  pick(): EndpointHealthRecord | null {
    const healthy = [...this.records.values()].filter((r) => r.healthy && r.chainIdOk);
    if (healthy.length === 0) return null;
    healthy.sort((a, b) => b.score - a.score);
    return healthy[0] ?? null;
  }

  /** Ordered list of healthy endpoints for failover. */
  ordered(): EndpointHealthRecord[] {
    return [...this.records.values()].filter((r) => r.healthy && r.chainIdOk).sort((a, b) => b.score - a.score);
  }

  /** Max LIB across healthy endpoints. */
  maxLib(): number {
    return Math.max(0, ...this.ordered().map((r) => r.libBlock));
  }
  maxHead(): number {
    return Math.max(0, ...this.ordered().map((r) => r.headBlock));
  }

  snapshot(): EndpointHealthRecord[] {
    return [...this.records.values()].map((r) => ({ ...r }));
  }
}
