import type { RuleContext } from "../rule";
import type { RuleHit } from "../../types/incidents";

/**
 * XPR-001 — Non-positive financial input. CRITICAL.
 * A financial action expected to receive a positive asset contains amount <= 0.
 * Covers configured (contract -> [actions]) and honours a documented allowlist.
 */
export function xpr001(ctx: RuleContext): RuleHit[] {
  const { event: e, config } = ctx;
  const actions = config.detection.nonPositiveActions[e.contract];
  if (!actions || !actions.includes(e.action)) return [];

  // Allowlist (documented protocol-legitimate negatives).
  const allow = config.detection.negativeAllowlist.find(
    (a) => a.contract === e.contract && a.action === e.action,
  );
  if (allow) return [];

  const hits: RuleHit[] = [];
  const assets = collectAssets(e);
  const account = actorOf(e);
  for (const a of assets) {
    if (a.rawAmount <= 0n) {
      hits.push({
        ruleId: "XPR-001",
        title: "Non-positive financial input",
        severity: "CRITICAL",
        scoreKey: "nonPositiveInput",
        detail: `${e.contract}::${e.action} received non-positive quantity ${a.formatted} (base units ${a.rawAmount.toString()}). Expected strictly positive.`,
        evidenceSeqs: [e.globalSequence.toString()],
        account,
        protocol: e.contract,
        data: { quantity: a.formatted, rawAmount: a.rawAmount.toString(), symbol: a.symbol, tokenContract: a.tokenContract },
      });
    }
  }
  return hits;
}

function actorOf(e: { authorization: { actor: string }[]; from?: string }): string {
  return e.authorization[0]?.actor ?? e.from ?? "unknown";
}

/** Gather all assets in an action: primary asset + any tokens[] in data. */
function collectAssets(e: RuleContext["event"]): { rawAmount: bigint; formatted: string; symbol: string; tokenContract: string }[] {
  const out: { rawAmount: bigint; formatted: string; symbol: string; tokenContract: string }[] = [];
  if (e.asset) out.push(e.asset);
  const tokens = (e.data as any).tokens;
  if (Array.isArray(tokens)) {
    // primary asset already covers tokens[0]; include the rest via extraAssets is lost here,
    // so re-parse defensively is avoided — decoder set e.asset to tokens[0].
    // For multi-token withdraws we still evaluate all entries:
    for (let i = 1; i < tokens.length; i++) {
      const t = tokens[i];
      if (t && typeof t.quantity === "string" && typeof t.contract === "string") {
        try {
          // lazy import avoided; inline parse via simple regex path
          const parsed = parseSigned(t.quantity, t.contract);
          out.push(parsed);
        } catch {
          /* ignore unparseable */
        }
      }
    }
  }
  return out;
}

function parseSigned(quantity: string, tokenContract: string) {
  const m = /^(-?)(\d+)(?:\.(\d+))?\s+([A-Z]{1,7})$/.exec(quantity.trim());
  if (!m) throw new Error("unparseable");
  const sign = m[1] === "-" ? -1n : 1n;
  const digits = (m[2] as string) + (m[3] ?? "");
  return {
    rawAmount: sign * BigInt(digits),
    formatted: quantity.trim(),
    symbol: m[4] as string,
    tokenContract,
  };
}
