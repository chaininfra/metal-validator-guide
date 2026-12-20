import { Pool } from "pg";
import type { Cursor, EndpointHealthRecord, Store, DetectionRecord, NotificationRecord, AnalystLabel, DetectionQuery, EnrichmentRecord, NotificationTestRecord } from "./types";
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
    await this.pool.query("SELECT 1 FROM detections LIMIT 1").catch(() => {
      throw new Error("PostgresStore: detections schema missing. Run migrations (npm run migrate) to apply 002_alerts.sql.");
    });
    await this.pool.query("SELECT attribution FROM detections LIMIT 1").catch(() => {
      throw new Error("PostgresStore: attribution schema missing. Run migrations (npm run migrate) to apply 003_attribution.sql.");
    });
    await this.pool.query("SELECT 1 FROM notification_tests LIMIT 1").catch(() => {
      throw new Error("PostgresStore: notification_tests schema missing. Run migrations (npm run migrate) to apply 004_notification_tests.sql.");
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

  async recordDetection(d: DetectionRecord): Promise<boolean> {
    const res = await this.pool.query(
      `INSERT INTO detections(
         id, chain_id, category, subject_id, campaign_key, signal_kind, detected_at,
         block_num, trx_id, action_ordinal, global_sequence, account, contract, action,
         token_contract, token_symbol, token_precision, rule_ids, rule_versions, severity,
         classification, confidence, score, score_breakdown, signals, routing_decision,
         routing_reason, routing_policy_version, recipient_count, event_count, dedup_of,
         supersedes, evidence, source_event, attribution)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
              $21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35)
       ON CONFLICT (id) DO NOTHING`,
      [
        d.id, d.chainId, d.category, d.subjectId, d.campaignKey, d.signalKind, d.detectedAt,
        d.blockNum, d.trxId, d.actionOrdinal, d.globalSequence, d.account, d.contract, d.action,
        d.token?.contract ?? null, d.token?.symbol ?? null, d.token?.precision ?? null,
        d.ruleIds, JSON.stringify(d.ruleVersions), d.severity, d.classification, d.confidence,
        d.score, JSON.stringify(d.scoreBreakdown), d.signals, d.routingDecision, d.routingReason,
        d.routingPolicyVersion, d.recipientCount, d.eventCount, d.dedupOf, d.supersedes,
        JSON.stringify(d.evidence), JSON.stringify(d.sourceEvent), JSON.stringify(d.attribution ?? {}),
      ],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getDetection(id: string): Promise<DetectionRecord | null> {
    const res = await this.pool.query("SELECT * FROM detections WHERE id=$1", [id]);
    if (res.rowCount === 0) return null;
    return rowToDetection(res.rows[0]);
  }

  async listDetections(q: DetectionQuery): Promise<DetectionRecord[]> {
    const { where, params } = detectionWhere(q);
    const res = await this.pool.query(
      `SELECT * FROM detections ${where} ORDER BY detected_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, Math.min(q.limit ?? 100, 1000), q.offset ?? 0],
    );
    return res.rows.map(rowToDetection);
  }

  async countDetections(q: DetectionQuery): Promise<number> {
    const { where, params } = detectionWhere(q);
    const res = await this.pool.query(`SELECT count(*)::int AS n FROM detections ${where}`, params);
    return res.rows[0]?.n ?? 0;
  }

  async beginNotification(detectionId: string, channel: string, maxAttempts: number): Promise<boolean> {
    // Insert a pending row; if one exists, only allow a retry when it previously FAILED
    // and is under the attempt cap. Delivered/pending rows block re-send (restart-safe).
    const ins = await this.pool.query(
      `INSERT INTO notifications(detection_id, channel, status, attempts, first_attempt_at, last_attempt_at)
       VALUES($1,$2,'pending',1,now(),now())
       ON CONFLICT (detection_id, channel) DO NOTHING`,
      [detectionId, channel],
    );
    if ((ins.rowCount ?? 0) > 0) return true; // freshly reserved
    const upd = await this.pool.query(
      `UPDATE notifications SET status='pending', attempts=attempts+1, last_attempt_at=now()
       WHERE detection_id=$1 AND channel=$2 AND status='failed' AND attempts < $3
       RETURNING 1`,
      [detectionId, channel, maxAttempts],
    );
    return (upd.rowCount ?? 0) > 0;
  }

  async completeNotification(detectionId: string, channel: string, status: "delivered" | "failed" | "suppressed", error?: string): Promise<void> {
    await this.pool.query(
      `UPDATE notifications SET status=$3, last_attempt_at=now(),
         delivered_at=CASE WHEN $3='delivered' THEN now() ELSE delivered_at END,
         last_error=$4
       WHERE detection_id=$1 AND channel=$2`,
      [detectionId, channel, status, error ?? null],
    );
  }

  async getNotification(detectionId: string, channel: string): Promise<NotificationRecord | null> {
    const res = await this.pool.query("SELECT * FROM notifications WHERE detection_id=$1 AND channel=$2", [detectionId, channel]);
    if (res.rowCount === 0) return null;
    const r = res.rows[0];
    return {
      detectionId: r.detection_id, channel: r.channel, status: r.status, attempts: Number(r.attempts),
      firstAttemptAt: new Date(r.first_attempt_at).toISOString(), lastAttemptAt: new Date(r.last_attempt_at).toISOString(),
      deliveredAt: r.delivered_at ? new Date(r.delivered_at).toISOString() : null, lastError: r.last_error ?? null,
    };
  }

  async addAnalystLabel(l: AnalystLabel): Promise<void> {
    await this.pool.query(
      `INSERT INTO analyst_labels(detection_id, label, reviewer, reason, labeled_at)
       VALUES($1,$2,$3,$4,$5)`,
      [l.detectionId, l.label, l.reviewer, l.reason, l.labeledAt],
    );
  }

  async listAnalystLabels(detectionId: string): Promise<AnalystLabel[]> {
    const res = await this.pool.query("SELECT * FROM analyst_labels WHERE detection_id=$1 ORDER BY labeled_at ASC", [detectionId]);
    return res.rows.map((r) => ({
      detectionId: r.detection_id, label: r.label, reviewer: r.reviewer, reason: r.reason,
      labeledAt: new Date(r.labeled_at).toISOString(),
    }));
  }

  async addEnrichment(e: EnrichmentRecord): Promise<void> {
    await this.pool.query(
      "INSERT INTO detection_enrichments(detection_id, source, kind, data) VALUES($1,$2,$3,$4)",
      [e.detectionId, e.source, e.kind, JSON.stringify(e.data)],
    );
  }
  async listEnrichments(detectionId: string): Promise<EnrichmentRecord[]> {
    const res = await this.pool.query("SELECT * FROM detection_enrichments WHERE detection_id=$1 ORDER BY created_at ASC", [detectionId]);
    return res.rows.map((r) => ({ detectionId: r.detection_id, source: r.source, kind: r.kind, data: r.data ?? {} }));
  }

  async recordNotificationTest(r: NotificationTestRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO notification_tests(id, environment, generated_at, channels, delivery_result, detail)
       VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
      [r.testId, r.environment, r.generatedAt, r.channels, r.deliveryResult, r.detail ?? null],
    );
  }
  async listNotificationTests(limit: number): Promise<NotificationTestRecord[]> {
    const res = await this.pool.query("SELECT * FROM notification_tests ORDER BY generated_at DESC LIMIT $1", [Math.min(limit, 500)]);
    return res.rows.map((r) => ({
      testId: r.id, environment: r.environment, generatedAt: new Date(r.generated_at).toISOString(),
      channels: r.channels ?? [], deliveryResult: r.delivery_result, detail: r.detail ?? undefined,
    }));
  }
}

function detectionWhere(q: DetectionQuery): { where: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, val: unknown) => { params.push(val); clauses.push(sql.replace("$?", `$${params.length}`)); };
  if (q.category) add("category=$?", q.category);
  if (q.routingDecision) add("routing_decision=$?", q.routingDecision);
  if (q.account) add("account=$?", q.account);
  if (q.subjectId) add("subject_id=$?", q.subjectId);
  if (q.since) add("detected_at >= $?", q.since);
  return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

function rowToDetection(r: Record<string, any>): DetectionRecord {
  return {
    id: r.id, chainId: r.chain_id, category: r.category, subjectId: r.subject_id,
    campaignKey: r.campaign_key ?? null, signalKind: r.signal_kind,
    detectedAt: new Date(r.detected_at).toISOString(),
    blockNum: r.block_num !== null ? Number(r.block_num) : null,
    trxId: r.trx_id ?? null, actionOrdinal: r.action_ordinal !== null ? Number(r.action_ordinal) : null,
    globalSequence: r.global_sequence !== null ? String(r.global_sequence) : null,
    account: r.account, contract: r.contract ?? null, action: r.action ?? null,
    token: r.token_contract ? { contract: r.token_contract, symbol: r.token_symbol, precision: Number(r.token_precision) } : null,
    ruleIds: r.rule_ids ?? [], ruleVersions: r.rule_versions ?? {}, severity: r.severity,
    classification: r.classification, confidence: r.confidence !== null ? Number(r.confidence) : null,
    score: Number(r.score), scoreBreakdown: r.score_breakdown ?? {}, signals: r.signals ?? [],
    routingDecision: r.routing_decision, routingReason: r.routing_reason, routingPolicyVersion: r.routing_policy_version,
    recipientCount: r.recipient_count !== null ? Number(r.recipient_count) : null,
    eventCount: r.event_count !== null ? Number(r.event_count) : null,
    dedupOf: r.dedup_of ?? null, supersedes: r.supersedes ?? null,
    evidence: r.evidence ?? {}, sourceEvent: r.source_event ?? {}, attribution: r.attribution ?? {},
  };
}
