import { describe, it, expect } from "vitest";
import { DetectionEngine } from "../src/detect/engine";
import { DetectionState } from "../src/detect/state";
import { cfg, evt, withAsset } from "./helpers";

function eng() {
  const c = cfg();
  const state = new DetectionState({ getCreatedAtMs: () => Date.parse("2026-09-12T11:00:00.000Z") }, { getReserveBaseUnits: () => 1000000_0000n }, c.detection.windows);
  return new DetectionEngine(c, state);
}

describe("incident correlation & scoring", () => {
  it("scores distinct signals once and reaches CRITICAL", () => {
    const e = eng();
    const w = (q: string) => evt({ contract: "proton.swaps", action: "withdraw", actor: "a1", asset: withAsset(q, "eosio.token"), data: { owner: "a1", tokens: [{ quantity: q, contract: "eosio.token" }] } });
    e.ingest(w("-1.0000 XPR"));
    e.ingest(w("1.0000 XPR"));
    const inc = e.getIncidentByAccount("a1")!;
    expect(inc.severity).toBe("CRITICAL");
    // nonPositiveInput once + negPosPair once
    expect(inc.scoreBreakdown.nonPositiveInput).toBe(100);
    expect(inc.scoreBreakdown.negPosPair).toBe(100);
  });

  it("promotes TENTATIVE -> IRREVERSIBLE when LIB advances", () => {
    const e = eng();
    const a = evt({ contract: "proton.swaps", action: "withdraw", actor: "a2", blockNum: 500, asset: withAsset("-1.0000 XPR", "eosio.token"), data: { owner: "a2", tokens: [{ quantity: "-1.0000 XPR", contract: "eosio.token" }] } });
    e.ingest(a);
    expect(e.getIncidentByAccount("a2")?.status).toBe("TENTATIVE");
    const proms = e.promote(600);
    expect(proms.length).toBe(1);
    expect(e.getIncidentByAccount("a2")?.status).toBe("IRREVERSIBLE");
  });

  it("does not open incidents for low-signal fresh-only interactions", () => {
    const e = eng();
    e.ingest(evt({ contract: "xtokens", action: "transfer", actor: "benign", from: "benign", to: "proton.swaps", asset: withAsset("1.000000 XUSDC", "xtokens") }));
    // fresh + deposit is not enough to materialize an incident
    expect(e.getIncidentByAccount("benign")).toBeUndefined();
  });

  it("is deterministic in incident id for the same first-trigger", () => {
    const build = () => {
      const e = eng();
      e.ingest(evt({ contract: "proton.swaps", action: "withdraw", actor: "det", globalSequence: 42n, asset: withAsset("-1.0000 XPR", "eosio.token"), data: { owner: "det", tokens: [{ quantity: "-1.0000 XPR", contract: "eosio.token" }] } }));
      return e.getIncidentByAccount("det")!.id;
    };
    expect(build()).toBe(build());
  });
});
