/**
 * Attribution enrichment.
 *
 * When a detection was produced from a source with incomplete trace ancestry (Hyperion
 * polling returns a single action, so a nested inline transfer cannot resolve its root),
 * we can later fetch the full transaction trace and resolve attribution. That resolution is
 * appended as a LINKED enrichment record — the immutable original detection is never mutated,
 * and NO Telegram alert is resent (enrichment is metadata, not a new decision).
 */
import type { Store } from "../store/types";
import { attributeAction, type Attribution, type TraceAction } from "./attribution";

/** Map a Hyperion get_transaction result into the attribution TraceAction[] shape. */
export function hyperionTraceToActions(tx: { actions?: any[] } | null | undefined): TraceAction[] {
  const acts = tx?.actions ?? [];
  return acts.map((a) => ({
    actionOrdinal: a.action_ordinal ?? 0,
    creatorActionOrdinal: a.creator_action_ordinal ?? 0,
    account: a.act?.account ?? "",
    name: a.act?.name ?? "",
    receiver: a.receiver ?? a.act?.account ?? "",
    authorization: a.act?.authorization ?? [],
  }));
}

/** True when an attribution is missing or could not resolve a single initiator. */
export function attributionUnresolved(attr: Record<string, unknown> | null | undefined): boolean {
  if (!attr || Object.keys(attr).length === 0) return true;
  const method = (attr as { method?: string }).method;
  const initiator = (attr as { initiator?: string | null }).initiator;
  return !initiator || method === "unresolved" || method === undefined;
}

export interface EnrichDeps {
  store: Store;
  /** Fetch the full transaction trace (e.g. Hyperion get_transaction → TraceAction[]). */
  fetchTrace: (trxId: string) => Promise<TraceAction[]>;
}

/**
 * Attempt to enrich a detection's attribution from the full transaction trace.
 * Appends a linked enrichment record on success. Never mutates the detection, never
 * re-notifies. Returns the resolved Attribution, or null if nothing was resolved.
 */
export async function enrichDetectionAttribution(deps: EnrichDeps, detectionId: string): Promise<Attribution | null> {
  const det = await deps.store.getDetection(detectionId);
  if (!det || !det.trxId) return null;
  if (!attributionUnresolved(det.attribution ?? null)) return null; // already resolved — nothing to do

  let trace: TraceAction[];
  try {
    trace = await deps.fetchTrace(det.trxId);
  } catch {
    return null; // best-effort; leave original as-is
  }
  if (!trace.length || det.actionOrdinal === null) return null;

  const resolved = attributeAction(trace, det.actionOrdinal);
  if (attributionUnresolved(resolved as unknown as Record<string, unknown>)) return null;

  await deps.store.addEnrichment({
    detectionId,
    source: "hyperion",
    kind: "attribution",
    data: { attribution: resolved as unknown as Record<string, unknown>, note: "resolved from full transaction trace; original detection unchanged; no re-notification" },
  });
  return resolved;
}
