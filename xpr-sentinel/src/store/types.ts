import type { Incident } from "../types/incidents";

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

  // endpoint health snapshot (for API)
  setEndpointHealth(records: EndpointHealthRecord[]): Promise<void>;
  getEndpointHealth(): Promise<EndpointHealthRecord[]>;
}
