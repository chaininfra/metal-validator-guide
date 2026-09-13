import { Pool } from "pg";
import type { Cursor, EndpointHealthRecord, Store } from "./types";
import type { Incident } from "../types/incidents";

/**
 * PostgreSQL-backed store (production default). Schema is created by
 * migrations/001_init.sql; this class assumes migrations have been applied.
 */
export class PostgresStore implements Store {
  private pool: Pool;
  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, max: 8 });
  }

  async init(): Promise<void> {
    // Verify connectivity + that migrations ran.
    await this.pool.query("SELECT 1");
    await this.pool.query("SELECT 1 FROM seen_actions LIMIT 1").catch(() => {
      throw new Error("PostgresStore: schema missing. Run migrations (npm run migrate).");
    });
  }
  async close(): Promise<void> {
    await this.pool.end();
  }

  async markSeen(key: string): Promise<boolean> {
    const res = await this.pool.query(
      "INSERT INTO seen_actions(key) VALUES($1) ON CONFLICT DO NOTHING",
      [key],
    );
    return (res.rowCount ?? 0) > 0;
  }
  async hasSeen(key: string): Promise<boolean> {
    const res = await this.pool.query("SELECT 1 FROM seen_actions WHERE key=$1", [key]);
    return (res.rowCount ?? 0) > 0;
  }

  async getCursor(): Promise<Cursor | null> {
    const res = await this.pool.query(
      "SELECT last_global_sequence, last_block_num, updated_at FROM cursor WHERE id=1",
    );
    if (res.rowCount === 0) return null;
    const r = res.rows[0];
    return {
      lastGlobalSequence: String(r.last_global_sequence),
      lastBlockNum: Number(r.last_block_num),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }
  async setCursor(c: Cursor): Promise<void> {
    await this.pool.query(
      `INSERT INTO cursor(id, last_global_sequence, last_block_num, updated_at)
       VALUES(1,$1,$2,$3)
       ON CONFLICT (id) DO UPDATE SET
         last_global_sequence=EXCLUDED.last_global_sequence,
         last_block_num=EXCLUDED.last_block_num,
         updated_at=EXCLUDED.updated_at`,
      [c.lastGlobalSequence, c.lastBlockNum, c.updatedAt],
    );
  }

  async upsertIncident(i: Incident): Promise<void> {
    await this.pool.query(
      `INSERT INTO incidents(id, chain_id, account, protocol, severity, score, status, created_at, updated_at, doc)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET
         severity=EXCLUDED.severity, score=EXCLUDED.score, status=EXCLUDED.status,
         updated_at=EXCLUDED.updated_at, doc=EXCLUDED.doc`,
      [
        i.id, i.chainId, i.account, i.protocol, i.severity, i.score, i.status,
        i.createdAt, i.updatedAt, JSON.stringify(i),
      ],
    );
  }
  async getIncident(id: string): Promise<Incident | null> {
    const res = await this.pool.query("SELECT doc FROM incidents WHERE id=$1", [id]);
    if (res.rowCount === 0) return null;
    return res.rows[0].doc as Incident;
  }
  async listIncidents(limit: number, offset: number): Promise<Incident[]> {
    const res = await this.pool.query(
      "SELECT doc FROM incidents ORDER BY created_at DESC LIMIT $1 OFFSET $2",
      [limit, offset],
    );
    return res.rows.map((r) => r.doc as Incident);
  }

  async setEndpointHealth(records: EndpointHealthRecord[]): Promise<void> {
    await this.pool.query("DELETE FROM endpoint_health");
    for (const r of records) {
      await this.pool.query(
        `INSERT INTO endpoint_health(name, url, healthy, chain_id_ok, head_block, lib_block, latency_ms, score, last_check, last_error)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [r.name, r.url, r.healthy, r.chainIdOk, r.headBlock, r.libBlock, r.latencyMs, r.score, r.lastCheck, r.lastError ?? null],
      );
    }
  }
  async getEndpointHealth(): Promise<EndpointHealthRecord[]> {
    const res = await this.pool.query("SELECT * FROM endpoint_health ORDER BY score DESC");
    return res.rows.map((r) => ({
      name: r.name, url: r.url, healthy: r.healthy, chainIdOk: r.chain_id_ok,
      headBlock: Number(r.head_block), libBlock: Number(r.lib_block),
      latencyMs: Number(r.latency_ms), score: Number(r.score),
      lastCheck: new Date(r.last_check).toISOString(), lastError: r.last_error ?? undefined,
    }));
  }
}
