import type { Cursor, EndpointHealthRecord, Store } from "./types";
import type { Incident } from "../types/incidents";

/** In-memory store for tests, replay, and lightweight local runs. */
export class MemoryStore implements Store {
  private seen = new Set<string>();
  private cursor: Cursor | null = null;
  private incidents = new Map<string, Incident>();
  private health: EndpointHealthRecord[] = [];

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
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
