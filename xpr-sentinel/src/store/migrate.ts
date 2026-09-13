import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import { loadConfig } from "../config";
import { rootLogger } from "../util/logger";

/** Applies SQL migrations in migrations/ (single-file MVP). */
async function main() {
  const cfg = loadConfig();
  if (!cfg.storage.postgresUrl) {
    throw new Error("No postgres URL configured (set XPR_POSTGRES_URL).");
  }
  const pool = new Pool({ connectionString: cfg.storage.postgresUrl });
  const sql = readFileSync(resolve(process.cwd(), "migrations/001_init.sql"), "utf8");
  await pool.query(sql);
  rootLogger.info("migrations applied", { file: "001_init.sql" });
  await pool.end();
}

main().catch((e) => {
  rootLogger.error("migration failed", { error: String(e) });
  process.exit(1);
});
