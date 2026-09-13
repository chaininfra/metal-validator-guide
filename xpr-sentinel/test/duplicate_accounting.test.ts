import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config";
import { MemoryStore } from "../src/store/memory";
import { Metrics } from "../src/api/metrics";
import { DetectionEngine } from "../src/detect/engine";
import { DetectionState } from "../src/detect/state";
import { AlertRouter } from "../src/alert/router";
import { Pipeline } from "../src/pipeline";
import { Collector } from "../src/chain/collector";
import { EndpointManager } from "../src/chain/endpoints";
import { Logger } from "../src/util/logger";
import type { HyperionAction } from "../src/chain/decoder";

function quietCfg() {
  const c = loadConfig();
  c.alerts.console = false;
  c.alerts.jsonLog = false;
  c.evidence.enabled = false;
  return c;
}

function buildPipeline() {
  const cfg = quietCfg();
  const store = new MemoryStore();
  const metrics = new Metrics();
  const state = new DetectionState(undefined, undefined, cfg.detection.windows);
  const engine = new DetectionEngine(cfg, state);
  const router = new AlertRouter(cfg, state, metrics, new Logger("error"));
  const pipeline = new Pipeline({ cfg, engine, store, router, metrics, logger: new Logger("error") });
  return { pipeline, metrics };
}

// a transfer proton.swaps -> user; act.account is the TOKEN contract (eosio.token),
// but the action is also returned under the proton.swaps:* filter (as receiver).
function transfer(gs: number): HyperionAction {
  return {
    timestamp: "2026-09-12T17:24:03.000",
    block_num: 403087440,
    trx_id: "txX",
    act: { account: "eosio.token", name: "transfer", authorization: [{ actor: "proton.swaps", permission: "active" }], data: { from: "proton.swaps", to: "user1", quantity: "5.0000 XPR", memo: "" } },
    receipts: [
      { receiver: "eosio.token", global_sequence: gs },
      { receiver: "proton.swaps", global_sequence: gs + 1 },
      { receiver: "user1", global_sequence: gs + 2 },
    ],
    global_sequence: gs,
    action_ordinal: 1,
    creator_action_ordinal: 0,
  };
}

function metric(m: Metrics, needle: string): number {
  const line = m.render().split("\n").find((l) => l.startsWith(needle) && !l.startsWith("#"));
  return line ? Number(line.split(" ").pop()) : 0;
}

describe("duplicate accounting", () => {
  it("counts observed/unique and attributes cross-contract vs poll-overlap", async () => {
    const { pipeline, metrics } = buildPipeline();
    const a = transfer(1000);
    // fetched under its own token contract first (unique)
    await pipeline.processAction(a, { endpointName: "protonuk", retrievedAt: "t", libBlock: 0, polledContract: "eosio.token" });
    // same action returned under the proton.swaps:* filter (cross_contract duplicate)
    await pipeline.processAction(a, { endpointName: "protonuk", retrievedAt: "t", libBlock: 0, polledContract: "proton.swaps" });
    // same action re-fetched next cycle under its own filter (poll_overlap duplicate)
    await pipeline.processAction(a, { endpointName: "protonuk", retrievedAt: "t", libBlock: 0, polledContract: "eosio.token" });

    expect(metric(metrics, "xpr_sentinel_actions_observed_total")).toBe(3);
    expect(metric(metrics, "xpr_sentinel_actions_unique_total")).toBe(1);
    const r = metrics.render();
    expect(r).toMatch(/xpr_sentinel_actions_duplicate_total\{endpoint="protonuk",reason="cross_contract"\} 1/);
    expect(r).toMatch(/xpr_sentinel_actions_duplicate_total\{endpoint="protonuk",reason="poll_overlap"\} 1/);
  });

  it("classifies fork re-inclusion (same trx+ordinal, new global_sequence)", async () => {
    const { pipeline, metrics } = buildPipeline();
    await pipeline.processAction(transfer(2000), { endpointName: "greymass", retrievedAt: "t", libBlock: 0, polledContract: "eosio.token" });
    // fork re-inclusion: new gs, same trx/ordinal/contract/action
    await pipeline.processAction(transfer(999999), { endpointName: "greymass", retrievedAt: "t", libBlock: 0, polledContract: "eosio.token" });
    expect(metrics.render()).toMatch(/xpr_sentinel_actions_duplicate_total\{endpoint="greymass",reason="fork_reinclusion"\} 1/);
  });
});

describe("per-contract watermark", () => {
  it("advances each contract independently and never drags a quiet contract forward", async () => {
    const cfg = quietCfg();
    cfg.monitoredContracts = ["proton.swaps", "lending.loan"];
    const em = new EndpointManager(cfg, async () => ({ chain_id: cfg.chain.chainId, head_block_num: 10, last_irreversible_block_num: 5, head_block_time: "2026-09-12T00:00:00.000" }));
    await em.checkAll();

    const seen: Record<string, string[]> = { "proton.swaps": [], "lending.loan": [] };
    // fetchOnce is private; drive pollCycle with a stubbed getActions via monkeypatching the module is heavy.
    // Instead validate watermark bookkeeping directly through a subclass-like batch handler.
    const batches: Array<{ c: string; after: string }> = [];
    const collector = new Collector(cfg, em, async (b) => {
      seen[b.polledContract]?.push(b.retrievedAt);
    }, "2026-09-12T10:00:00.000Z", new Logger("error"));

    // proton.swaps has a newer action; lending.loan has an older one.
    // realistic: honor `after` (return the action only if its ts >= after)
    (collector as any).fetchOnce = async (_url: string, contract: string, after: string) => {
      batches.push({ c: contract, after });
      const ts = contract === "proton.swaps" ? "2026-09-12T12:00:00.000" : "2026-09-12T10:30:00.000";
      const gs = contract === "proton.swaps" ? 1 : 2;
      if (after > ts) return [];
      return [{ timestamp: ts, block_num: 1, trx_id: contract[0], act: { account: contract, name: "x", authorization: [], data: {} }, receipts: [{ receiver: contract, global_sequence: gs }], global_sequence: gs, action_ordinal: 1, creator_action_ordinal: 0 }];
    };

    await collector.pollCycle();
    await collector.pollCycle();

    // partial pages (1 < limit) => each contract steps just past its own last block (+1ms),
    // independently and monotonically. proton.swaps ~12:00, lending.loan ~10:30 — never dragged together.
    expect(collector.watermarkFor("proton.swaps")).toBe("2026-09-12T12:00:00.001");
    expect(collector.watermarkFor("lending.loan")).toBe("2026-09-12T10:30:00.001");
    // second cycle for lending.loan queried from its OWN advanced watermark (~10:30), not 12:00
    const lendingQueries = batches.filter((b) => b.c === "lending.loan").map((b) => b.after);
    expect(lendingQueries[1]).toBe("2026-09-12T10:30:00.001");
  });

  it("drains a dense timestamp via skip and never re-emits (forward progress guaranteed)", async () => {
    const cfg = quietCfg();
    cfg.monitoredContracts = ["eosio.token"];
    cfg.chain.actionsPerPoll = 2; // tiny limit to force skip-draining
    const em = new EndpointManager(cfg, async () => ({ chain_id: cfg.chain.chainId, head_block_num: 10, last_irreversible_block_num: 5, head_block_time: "2026-09-12T00:00:00.000" }));
    await em.checkAll();

    // 5 actions all sharing ONE timestamp (a dense 0.5s block), global_sequence 100..104
    const dense = Array.from({ length: 5 }, (_, i) => ({
      timestamp: "2026-09-12T12:00:00.000", block_num: 500, trx_id: "t" + i,
      act: { account: "eosio.token", name: "transfer", authorization: [], data: { from: "a", to: "b", quantity: "1.0000 XPR" } },
      receipts: [{ receiver: "eosio.token", global_sequence: 100 + i }], global_sequence: 100 + i, action_ordinal: 1, creator_action_ordinal: 0,
    }));
    const emitted: number[] = [];
    const collector = new Collector(cfg, em, async (b) => { for (const a of b.actions) emitted.push(Number(a.global_sequence)); }, "2026-09-12T11:00:00.000Z", new Logger("error"));
    (collector as any).fetchOnce = async (_u: string, _c: string, after: string, skip: number) => {
      if (after > "2026-09-12T12:00:00.000") return []; // past the dense second
      return dense.slice(skip, skip + cfg.chain.actionsPerPoll);
    };

    // drive several cycles; must emit each gs exactly once and then make progress (no infinite re-emit)
    for (let i = 0; i < 8; i++) await collector.pollCycle();
    expect(emitted).toEqual([100, 101, 102, 103, 104]); // each once, in order, no duplicates
    expect(collector.watermarkFor("eosio.token")!.startsWith("2026-09-12T12:00:00.00")).toBe(true);
  });
});
