import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Recursively collect .ts source files under src/. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (f.endsWith(".ts")) out.push(p);
  }
  return out;
}

describe("observe-and-alert safety boundary", () => {
  const files = walk(join(__dirname, "..", "src"));
  const sources = files.map((f) => ({ f, txt: readFileSync(f, "utf8") }));

  it("contains no transaction signing / broadcasting / key APIs", () => {
    // Patterns that would indicate the service can move funds or sign.
    // Signing/broadcasting APIs and signing libraries only. (We deliberately do
    // NOT flag the strings "private key"/"private_key" because they appear
    // legitimately in the phishing-lure detector and the secret-redaction list.)
    const forbidden = [
      /push_transaction/,
      /send_transaction/,
      /\bsignTransaction\b/,
      /\bsign_transaction\b/,
      /new\s+PrivateKey\b/,
      /PrivateKey\.from/,
      /generateKeyPair|generatePrivateKey/,
      /eosjs|@wharfkit|@greymass\/eosio|anchor-link/,
      /\.transact\s*\(/,
    ];
    const hits: string[] = [];
    for (const { f, txt } of sources) {
      for (const re of forbidden) {
        if (re.test(txt)) hits.push(`${f} :: ${re}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("only issues read-only chain RPC calls (get_*), never mutating endpoints", () => {
    const client = sources.find((s) => s.f.endsWith("client.ts"))!.txt;
    // every chain path should be a get_* or read endpoint
    const mutating = /\/v1\/chain\/(push|send|compute)_/;
    expect(mutating.test(client)).toBe(false);
    expect(/get_info|get_actions|get_account|get_currency_balance|get_table_rows|get_code_hash/.test(client)).toBe(true);
  });

  it("API server rejects non-GET methods (read-only)", () => {
    const server = sources.find((s) => s.f.endsWith("api/server.ts"))!.txt;
    expect(/method !== "GET" && req\.method !== "HEAD"/.test(server)).toBe(true);
  });
});
