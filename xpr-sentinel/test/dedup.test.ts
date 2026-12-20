import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config";
import { MemoryStore } from "../src/store/memory";
import { Metrics } from "../src/api/metrics";
import { DetectionEngine } from "../src/detect/engine";
import { DetectionState } from "../src/detect/state";
import { AlertRouter } from "../src/alert/router";
import { Pipeline } from "../src/pipeline";
import { Logger } from "../src/util/logger";
import type { HyperionAction } from "../src/chain/decoder";

function quietCfg() {
  const cfg = loadConfig();
  cfg.alerts.console = false;
  cfg.alerts.jsonLog = false;
  cfg.evidence.enabled = false;
  return cfg;
}

function buildPipeline() {
  const cfg = quietCfg();
  const store = new MemoryStore();
  const metrics = new Metrics();
  const state = new DetectionState(undefined, undefined, cfg.detection.windows);
  const engine = new DetectionEngine(cfg, state);
  const router = new AlertRouter(cfg, state, metrics, new Logger("error"));
  const pipeline = new Pipeline({ cfg, engine, store, router, metrics, logger: new Logger("error") });
  return { pipeline, store, metrics };
}

function withdrawAction(gs: number, quantity: string, ordinal: number): HyperionAction {
  return {
    timestamp: "2026-09-12T17:24:03.000",
    block_num: 403087440,
    block_id: "blk",
    trx_id: "txfork",
    act: { account: "proton.swaps", name: "withdraw", authorization: [{ actor: "acct1", permission: "active" }], data: { owner: "acct1", tokens: [{ quantity, contract: "eosio.token" }] } },
    receipts: [{ receiver: "proton.swaps", global_sequence: gs }],
    global_sequence: gs,
    action_ordinal: ordinal,
    creator_action_ordinal: 0,
  };
}

function notifTransfer(gs: number): HyperionAction {
  // a transfer action row that ALSO has a notification receipt to another account
  return {
    timestamp: "2026-09-12T17:24:03.000",
    block_num: 403087440,
    trx_id: "txn",
    act: { account: "eosio.token", name: "transfer", authorization: [{ actor: "proton.swaps", permission: "active" }], data: { from: "proton.swaps", to: "acct1", quantity: "5.0000 XPR", memo: "x" } },
    receipts: [
      { receiver: "eosio.token", global_sequence: gs },
      { receiver: "acct1", global_sequence: gs + 1 }, // notification receipt
    ],
    global_sequence: gs,
    action_ordinal: 1,
    creator_action_ordinal: 0,
  };
}

describe("pipeline dedup", () => {
  it("discards a re-fetched identical action (primary key)", async () => {
    const { pipeline, metrics } = buildPipeline();
    const a = withdrawAction(500, "-1.0000 XPR", 1);
    await pipeline.processAction(a, { endpointName: "e1", retrievedAt: "t", libBlock: 0 });
    await pipeline.processAction(a, { endpointName: "e2", retrievedAt: "t", libBlock: 0 }); // re-fetched from failover
    expect(metrics.render()).toMatch(/xpr_sentinel_duplicate_actions_total 1/);
  });

  it("does not double-count a transfer that carries a notification receipt", async () => {
    const { pipeline, metrics } = buildPipeline();
    await pipeline.processAction(notifTransfer(600), { endpointName: "e1", retrievedAt: "t", libBlock: 0 });
    // exactly one action processed; the notification receipt is not a separate value event
    expect(metrics.render()).toMatch(/xpr_sentinel_actions_processed_total 1/);
  });

  it("survives fork re-inclusion (same trx+ordinal, new global_sequence) without duplicate", async () => {
    const { pipeline, metrics } = buildPipeline();
    await pipeline.processAction(withdrawAction(700, "-1.0000 XPR", 1), { endpointName: "e1", retrievedAt: "t", libBlock: 0 });
    // fork: same trx_id + action_ordinal + contract + action, but a new global_sequence after re-inclusion
    await pipeline.processAction(withdrawAction(999999, "-1.0000 XPR", 1), { endpointName: "e1", retrievedAt: "t", libBlock: 0 });
    expect(metrics.render()).toMatch(/xpr_sentinel_duplicate_actions_total 1/);
  });
});
