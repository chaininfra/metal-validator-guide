import type { Incident } from "../types/incidents";

/**
 * Immutable, append-only record of a detection decision (delivered OR suppressed),
 * persisted BEFORE notification routing. `id` is a source-independent idempotency key.
 * Corrections are NEW records linked via `supersedes` — rows are never mutated.
 */
export interface DetectionRecord {
  id: string;
  chainId: string;
  category: "protocol" | "scam";
  subjectId: string;
  campaignKey: string | null;
  signalKind: string;
  detectedAt: string;
  blockNum: number | null;
  trxId: string | null;
  actionOrdinal: number | null;
  globalSequence: string | null;
  account: string;
  contract: string | null;
  action: string | null;
  token: { contract: string; symbol: string; precision: number } | null;
  ruleIds: string[];
  ruleVersions: Record<string, string>;
  severity: string;
  classification: string;
  confidence: number | null;
  score: number;
  scoreBreakdown: Record<string, number>;
  signals: string[];
  routingDecision: string;
  routingReason: string;
  routingPolicyVersion: string;
  recipientCount: number | null;
  eventCount: number | null;
  dedupOf: string | null;
  supersedes: string | null;
  evidence: Record<string, unknown>;
  sourceEvent: unknown;
  /** Trace-based attribution (initiator, method, confidence, root action, inline path). */
  attribution?: Record<string, unknown> | null;
}

/** Append-only enrichment linked to a detection (e.g. Hyperion-resolved attribution). */
export interface EnrichmentRecord {
  detectionId: string;
  source: string;
  kind: string;
  data: Record<string, unknown>;
}

/**
 * Synthetic notification-test audit record. Deliberately NOT a detection: it never carries a
 * severity/status/contract/block/attribution, never enters correlation, and is stored apart
 * from `detections`. Its id is namespaced ('synthtest-…'), disjoint from detection ids.
 */
export interface NotificationTestRecord {
  testId: string;
  environment: string;
  generatedAt: string;
  channels: string[];
  deliveryResult: string;
  detail?: string;
}

export interface NotificationRecord {
  detectionId: string;
  channel: string;
  status: "pending" | "delivered" | "failed" | "suppressed";
  attempts: number;
  firstAttemptAt: string;
  lastAttemptAt: string;
  deliveredAt: string | null;
  lastError: string | null;
}

export interface AnalystLabel {
  detectionId: string;
  label: "true_positive" | "false_positive" | "benign_expected" | "insufficient_evidence";
  reviewer: string;
  reason: string;
  labeledAt: string;
}

export interface DetectionQuery {
  limit?: number;
  offset?: number;
  category?: string;
  routingDecision?: string;
  account?: string;
  subjectId?: string;
  since?: string;
}

export interface Cursor {
  /** last processed global_sequence (as string for portability). */
  lastGlobalSequence: string;
  /** last processed block number. */
  lastBlockNum: number;
  updatedAt: string;
}

export interface EndpointHealthRecord {
  name: string;
  url: string;
  healthy: boolean;
  chainIdOk: boolean;
  headBlock: number;
  libBlock: number;
  latencyMs: number;
  score: number;
  lastCheck: string;
  lastError?: string;
}

/**
 * Durable persistence abstraction. Two implementations:
 *  - MemoryStore (tests / lightweight / replay)
 *  - PostgresStore (production default)
 */
export interface Store {
  init(): Promise<void>;
  close(): Promise<void>;

  // dedup
  /** returns true if this action key is new (and records it). */
  markSeen(key: string): Promise<boolean>;
  hasSeen(key: string): Promise<boolean>;

  // cursor / checkpoint
  getCursor(): Promise<Cursor | null>;
  setCursor(c: Cursor): Promise<void>;

  // incidents
  upsertIncident(i: Incident): Promise<void>;
  getIncident(id: string): Promise<Incident | null>;
  listIncidents(limit: number, offset: number): Promise<Incident[]>;

  // durable detection decisions (append-only, idempotent)
  /** Persist a detection decision. Returns true if newly inserted, false if it already existed. */
  recordDetection(rec: DetectionRecord): Promise<boolean>;
  getDetection(id: string): Promise<DetectionRecord | null>;
  listDetections(q: DetectionQuery): Promise<DetectionRecord[]>;
  countDetections(q: DetectionQuery): Promise<number>;

  // notification idempotency ledger (restart/reconnect-safe)
  /** Reserve a send for (detectionId, channel). Returns true only if a send should proceed
   *  (no prior delivered/pending row, or a prior failed row eligible for retry). */
  beginNotification(detectionId: string, channel: string, maxAttempts: number): Promise<boolean>;
  completeNotification(detectionId: string, channel: string, status: "delivered" | "failed" | "suppressed", error?: string): Promise<void>;
  getNotification(detectionId: string, channel: string): Promise<NotificationRecord | null>;

  // analyst feedback (separate, append-only; never mutates detections)
  addAnalystLabel(l: AnalystLabel): Promise<void>;
  listAnalystLabels(detectionId: string): Promise<AnalystLabel[]>;

  // append-only attribution enrichment (never mutates the immutable detection)
  addEnrichment(e: EnrichmentRecord): Promise<void>;
  listEnrichments(detectionId: string): Promise<EnrichmentRecord[]>;

  // synthetic notification-test audit (separate from detections; never correlated)
  recordNotificationTest(r: NotificationTestRecord): Promise<void>;
  listNotificationTests(limit: number): Promise<NotificationTestRecord[]>;

  // endpoint health snapshot (for API)
  setEndpointHealth(records: EndpointHealthRecord[]): Promise<void>;
  getEndpointHealth(): Promise<EndpointHealthRecord[]>;
}
