import { mkdirSync, writeFileSync, renameSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import type { Incident } from "../types/incidents";
import { canonicalJSONStringify, sha256Hex } from "../util/hash";

export interface EvidenceInputs {
  /** complete raw API response(s) that surfaced the incident. */
  rawApiResponse?: unknown;
  /** normalized actions attached to the incident. */
  normalizedActions?: unknown;
  /** relevant transaction trace(s). */
  transactionTraces?: unknown;
  /** account info & permission state. */
  accountInfo?: unknown;
  /** contract ABI. */
  contractAbi?: unknown;
  /** contract code hash string(s). */
  codeHash?: unknown;
  /** relevant contract table rows. */
  tableRows?: unknown;
  /** before/after balances when obtainable. */
  balances?: unknown;
  /** endpoint health snapshot. */
  endpointHealth?: unknown;
  /** provenance notes: which fields are live vs fixture, limitations. */
  provenance?: unknown;
}

const FILE_MAP: Array<[keyof EvidenceInputs, string]> = [
  ["rawApiResponse", "raw_api_response.json"],
  ["normalizedActions", "normalized_actions.json"],
  ["transactionTraces", "transaction_traces.json"],
  ["accountInfo", "account_info.json"],
  ["contractAbi", "contract_abi.json"],
  ["codeHash", "code_hash.json"],
  ["tableRows", "table_rows.json"],
  ["balances", "balances_before_after.json"],
  ["endpointHealth", "endpoint_health.json"],
  ["provenance", "provenance.json"],
];

/** Atomically write string content: temp file then rename (no partial file). */
function atomicWrite(path: string, content: string) {
  const tmp = path + ".tmp";
  writeFileSync(tmp, content, { encoding: "utf8" });
  renameSync(tmp, path);
}

/**
 * Write an immutable evidence bundle for an incident. Deterministic filenames;
 * canonical JSON so identical inputs produce identical bytes/hashes (safe to
 * reprocess). Returns the bundle directory.
 */
export function writeEvidenceBundle(baseDir: string, incident: Incident, inputs: EvidenceInputs): string {
  const dir = resolve(baseDir, incident.id);
  mkdirSync(dir, { recursive: true });

  const written: Array<{ name: string; sha256: string }> = [];

  // detection explanation (always present)
  const explanation = {
    incidentId: incident.id,
    chainId: incident.chainId,
    account: incident.account,
    protocol: incident.protocol,
    severity: incident.severity,
    score: incident.score,
    status: incident.status,
    ruleIds: incident.ruleIds,
    scoreBreakdown: incident.scoreBreakdown,
    hits: incident.hits,
    createdAt: incident.createdAt,
    updatedAt: incident.updatedAt,
    firstBlockNum: incident.firstBlockNum,
    firstTrxId: incident.firstTrxId,
    generatedNote: "Times in UTC. Amounts are signed base units; negatives preserved.",
  };
  const correlated = { hits: incident.hits, keyEvents: incident.keyEvents, actionKeys: incident.actionKeys };

  const staged: Array<[string, string]> = [];
  staged.push(["detection_explanation.json", canonicalJSONStringify(explanation)]);
  staged.push(["correlated_actions.json", canonicalJSONStringify(correlated)]);
  staged.push(["incident.json", canonicalJSONStringify(incident)]);
  for (const [key, name] of FILE_MAP) {
    const val = inputs[key];
    const content = val === undefined ? canonicalJSONStringify({ note: "unavailable" }) : canonicalJSONStringify(val);
    staged.push([name, content]);
  }

  for (const [name, content] of staged.sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    atomicWrite(join(dir, name), content);
    written.push({ name, sha256: sha256Hex(content) });
  }

  // manifest: sorted, deterministic
  written.sort((a, b) => (a.name < b.name ? -1 : 1));
  const manifestLines = written.map((w) => `${w.sha256}  ${w.name}`);
  const manifestBody = manifestLines.join("\n") + "\n";
  atomicWrite(join(dir, "manifest.sha256"), manifestBody);

  return dir;
}

/**
 * Generic immutable bundle writer: deterministic filenames, canonical JSON,
 * atomic writes, and a manifest.sha256. Reusable for incidents and campaigns.
 */
export function writeManifestBundle(baseDir: string, id: string, files: Record<string, unknown>): string {
  const dir = resolve(baseDir, id);
  mkdirSync(dir, { recursive: true });
  const written: Array<{ name: string; sha256: string }> = [];
  const entries = Object.entries(files).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const [name, val] of entries) {
    const content = typeof val === "string" ? val : canonicalJSONStringify(val);
    atomicWrite(join(dir, name), content);
    written.push({ name, sha256: sha256Hex(content) });
  }
  written.sort((a, b) => (a.name < b.name ? -1 : 1));
  const manifestBody = written.map((w) => `${w.sha256}  ${w.name}`).join("\n") + "\n";
  atomicWrite(join(dir, "manifest.sha256"), manifestBody);
  return dir;
}

export interface ManifestVerification {
  ok: boolean;
  checked: number;
  failures: string[];
}

/** Verify every file listed in manifest.sha256 matches its recorded digest. */
export function verifyManifest(dir: string): ManifestVerification {
  const manifestPath = join(dir, "manifest.sha256");
  if (!existsSync(manifestPath)) return { ok: false, checked: 0, failures: ["manifest.sha256 missing"] };
  const lines = readFileSync(manifestPath, "utf8").split("\n").filter((l) => l.trim().length > 0);
  const failures: string[] = [];
  let checked = 0;
  const listed = new Set<string>();
  for (const line of lines) {
    const m = /^([0-9a-f]{64})\s\s(.+)$/.exec(line);
    if (!m) {
      failures.push(`malformed manifest line: ${line}`);
      continue;
    }
    const [, expected, name] = m as unknown as [string, string, string];
    listed.add(name);
    const p = join(dir, name);
    if (!existsSync(p)) {
      failures.push(`listed file missing: ${name}`);
      continue;
    }
    const actual = sha256Hex(readFileSync(p));
    checked += 1;
    if (actual !== expected) failures.push(`hash mismatch: ${name} expected ${expected} got ${actual}`);
  }
  // detect stray files (excluding manifest + tmp)
  for (const f of readdirSync(dir)) {
    if (f === "manifest.sha256" || f.endsWith(".tmp")) continue;
    if (!listed.has(f)) failures.push(`unlisted file present: ${f}`);
  }
  return { ok: failures.length === 0, checked, failures };
}
