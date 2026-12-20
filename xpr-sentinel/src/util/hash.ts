import { createHash } from "node:crypto";

/**
 * Deterministic canonical JSON stringify: object keys sorted recursively,
 * bigint rendered as a decimal string tagged so it round-trips unambiguously.
 * Used for content hashing (evidence manifests, raw-action hashes).
 */
export function canonicalJSONStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(v: unknown): unknown {
  if (typeof v === "bigint") return { __bigint__: v.toString() };
  if (Array.isArray(v)) return v.map(sortValue);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = sortValue((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

/** SHA-256 over the canonical JSON form of a value. */
export function sha256Canonical(value: unknown): string {
  return sha256Hex(canonicalJSONStringify(value));
}
