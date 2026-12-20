import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import { loadConfig } from "../config";
import { rootLogger } from "../util/logger";

/**
 * Applies all SQL migrations in migrations/ in lexical order. Every migration is
 * idempotent (CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS), so re-running
 * is safe and additive — no destructive DDL. See deploy/DB_RETENTION_AND_ROLLBACK.md.
 */
async function main() {
  const cfg = loadConfig();
  if (!cfg.storage.postgresUrl) {
    throw new Error("No postgres URL configured (set XPR_POSTGRES_URL).");
  }
  const pool = new Pool({ connectionString: cfg.storage.postgresUrl });
  const dir = resolve(process.cwd(), "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = readFileSync(resolve(dir, file), "utf8");
    await pool.query(sql);
    rootLogger.info("migration applied", { file });
  }
  rootLogger.info("migrations complete", { count: files.length });
  await pool.end();
}

main().catch((e) => {
  rootLogger.error("migration failed", { error: String(e) });
  process.exit(1);
});
