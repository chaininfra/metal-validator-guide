import type { Cursor, EndpointHealthRecord, Store, DetectionRecord, NotificationRecord, AnalystLabel, DetectionQuery, EnrichmentRecord, NotificationTestRecord } from "./types";
import type { Incident } from "../types/incidents";

/** In-memory store for tests, replay, and lightweight local runs. */
export class MemoryStore implements Store {
  private seen = new Set<string>();
  private cursor: Cursor | null = null;
  private incidents = new Map<string, Incident>();
  private health: EndpointHealthRecord[] = [];
  private detections = new Map<string, DetectionRecord>();
  private notifications = new Map<string, NotificationRecord>();
  private labels: AnalystLabel[] = [];
  private enrichments: EnrichmentRecord[] = [];
  private notificationTests = new Map<string, NotificationTestRecord>();

  async init(): Promise<void> {
    /* no-op */
  }
  async close(): Promise<void> {
    /* no-op */
  }

  async markSeen(key: string): Promise<boolean> {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }
  async hasSeen(key: string): Promise<boolean> {
    return this.seen.has(key);
  }

  async getCursor(): Promise<Cursor | null> {
    return this.cursor;
  }
  async setCursor(c: Cursor): Promise<void> {
    this.cursor = { ...c };
  }

  async upsertIncident(i: Incident): Promise<void> {
    this.incidents.set(i.id, structuredCloneSafe(i));
  }
  async getIncident(id: string): Promise<Incident | null> {
    return this.incidents.get(id) ?? null;
  }
  async listIncidents(limit: number, offset: number): Promise<Incident[]> {
    const all = [...this.incidents.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return all.slice(offset, offset + limit);
  }

  async setEndpointHealth(records: EndpointHealthRecord[]): Promise<void> {
    this.health = records.map((r) => ({ ...r }));
  }
  async getEndpointHealth(): Promise<EndpointHealthRecord[]> {
    return this.health.map((r) => ({ ...r }));
  }

  async recordDetection(d: DetectionRecord): Promise<boolean> {
    if (this.detections.has(d.id)) return false;
    this.detections.set(d.id, structuredCloneSafe(d));
    return true;
  }
  async getDetection(id: string): Promise<DetectionRecord | null> {
    return this.detections.has(id) ? structuredCloneSafe(this.detections.get(id)!) : null;
  }
  async listDetections(q: DetectionQuery): Promise<DetectionRecord[]> {
    let all = [...this.detections.values()];
    if (q.category) all = all.filter((d) => d.category === q.category);
    if (q.routingDecision) all = all.filter((d) => d.routingDecision === q.routingDecision);
    if (q.account) all = all.filter((d) => d.account === q.account);
    if (q.subjectId) all = all.filter((d) => d.subjectId === q.subjectId);
    if (q.since) all = all.filter((d) => d.detectedAt >= q.since!);
    all.sort((a, b) => (a.detectedAt < b.detectedAt ? 1 : -1));
    return all.slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 100)).map(structuredCloneSafe);
  }
  async countDetections(q: DetectionQuery): Promise<number> {
    return (await this.listDetections({ ...q, limit: Number.MAX_SAFE_INTEGER, offset: 0 })).length;
  }

  async beginNotification(detectionId: string, channel: string, maxAttempts: number): Promise<boolean> {
    const k = `${detectionId}|${channel}`;
    const existing = this.notifications.get(k);
    const now = new Date().toISOString();
    if (!existing) {
      this.notifications.set(k, { detectionId, channel, status: "pending", attempts: 1, firstAttemptAt: now, lastAttemptAt: now, deliveredAt: null, lastError: null });
      return true;
    }
    if (existing.status === "failed" && existing.attempts < maxAttempts) {
      existing.status = "pending"; existing.attempts += 1; existing.lastAttemptAt = now;
      return true;
    }
    return false;
  }
  async completeNotification(detectionId: string, channel: string, status: "delivered" | "failed" | "suppressed", error?: string): Promise<void> {
    const k = `${detectionId}|${channel}`;
    const r = this.notifications.get(k);
    if (!r) return;
    r.status = status; r.lastAttemptAt = new Date().toISOString();
    if (status === "delivered") r.deliveredAt = r.lastAttemptAt;
    r.lastError = error ?? null;
  }
  async getNotification(detectionId: string, channel: string): Promise<NotificationRecord | null> {
    const r = this.notifications.get(`${detectionId}|${channel}`);
    return r ? { ...r } : null;
  }

  async addAnalystLabel(l: AnalystLabel): Promise<void> {
    this.labels.push({ ...l });
  }
  async listAnalystLabels(detectionId: string): Promise<AnalystLabel[]> {
    return this.labels.filter((l) => l.detectionId === detectionId).map((l) => ({ ...l }));
  }

  async addEnrichment(e: EnrichmentRecord): Promise<void> {
    this.enrichments.push(structuredCloneSafe(e));
  }
  async listEnrichments(detectionId: string): Promise<EnrichmentRecord[]> {
    return this.enrichments.filter((e) => e.detectionId === detectionId).map(structuredCloneSafe);
  }

  async recordNotificationTest(r: NotificationTestRecord): Promise<void> {
    if (!this.notificationTests.has(r.testId)) this.notificationTests.set(r.testId, structuredCloneSafe(r));
  }
  async listNotificationTests(limit: number): Promise<NotificationTestRecord[]> {
    return [...this.notificationTests.values()].sort((a, b) => (a.generatedAt < b.generatedAt ? 1 : -1)).slice(0, limit).map(structuredCloneSafe);
  }
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
