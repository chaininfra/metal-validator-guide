/**
 * Local administrative CLI for analyst feedback on detections.
 *
 * This is NOT a network API — it runs on the host, against the same PostgreSQL store.
 * Labels are stored SEPARATELY from the immutable detection records and NEVER mutate a
 * detection or auto-create an allowlist. Each label requires a reviewer, a reason, and is
 * stamped with a UTC timestamp.
 *
 *   node dist/cli/label.js add <detectionId> <label> --reviewer <name> --reason "<why>"
 *   node dist/cli/label.js list <detectionId>
 *   node dist/cli/label.js show <detectionId>
 *
 * label ∈ { true_positive | false_positive | benign_expected | insufficient_evidence }
 */
import { loadConfig } from "../config";
import { PostgresStore } from "../store/postgres";
import { MemoryStore } from "../store/memory";
import type { Store, AnalystLabel } from "../store/types";

const VALID_LABELS = new Set(["true_positive", "false_positive", "benign_expected", "insufficient_evidence"]);

function parseFlags(args: string[]): { positionals: string[]; flags: Record<string, string> } {
  const positionals: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) { flags[a.slice(2)] = args[++i] ?? ""; }
    else positionals.push(a);
  }
  return { positionals, flags };
}

async function makeStore(): Promise<Store> {
  const cfg = loadConfig();
  if (cfg.storage.driver === "postgres") {
    const s = new PostgresStore(cfg.storage.postgresUrl);
    await s.init();
    return s;
  }
  const s = new MemoryStore();
  await s.init();
  return s;
}

function usage(): never {
  process.stderr.write(
    "usage:\n" +
    "  label add <detectionId> <label> --reviewer <name> --reason \"<why>\"\n" +
    "  label list <detectionId>\n" +
    "  label show <detectionId>\n" +
    `  label ∈ { ${[...VALID_LABELS].join(" | ")} }\n`,
  );
  process.exit(2);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { positionals, flags } = parseFlags(rest);
  const store = await makeStore();
  try {
    if (cmd === "add") {
      const [detectionId, label] = positionals;
      if (!detectionId || !label || !VALID_LABELS.has(label)) usage();
      const reviewer = (flags.reviewer ?? "").trim();
      const reason = (flags.reason ?? "").trim();
      if (!reviewer) { process.stderr.write("error: --reviewer is required\n"); process.exit(2); }
      if (reason.length < 3) { process.stderr.write("error: --reason is required (>=3 chars)\n"); process.exit(2); }
      const det = await store.getDetection(detectionId);
      if (!det) { process.stderr.write(`error: no detection with id ${detectionId}\n`); process.exit(1); }
      const rec: AnalystLabel = {
        detectionId, label: label as AnalystLabel["label"], reviewer, reason,
        labeledAt: new Date().toISOString(),
      };
      await store.addAnalystLabel(rec);
      process.stdout.write(`labeled ${detectionId} as ${label} by ${reviewer} at ${rec.labeledAt}\n`);
      process.stdout.write("note: labels are advisory + append-only; they do not change the detection or create any allowlist.\n");
    } else if (cmd === "list") {
      const [detectionId] = positionals;
      if (!detectionId) usage();
      const labels = await store.listAnalystLabels(detectionId);
      process.stdout.write(JSON.stringify(labels, null, 2) + "\n");
    } else if (cmd === "show") {
      const [detectionId] = positionals;
      if (!detectionId) usage();
      const det = await store.getDetection(detectionId);
      const labels = await store.listAnalystLabels(detectionId);
      process.stdout.write(JSON.stringify({ detection: det, labels }, null, 2) + "\n");
    } else {
      usage();
    }
  } finally {
    await store.close();
  }
}

main().catch((e) => { process.stderr.write(`error: ${String(e)}\n`); process.exit(1); });
