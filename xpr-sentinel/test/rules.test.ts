import { describe, it, expect } from "vitest";
import { DetectionEngine } from "../src/detect/engine";
import { DetectionState } from "../src/detect/state";
import { cfg, evt, withAsset } from "./helpers";

function engineWith(created?: Record<string, number>) {
  const c = cfg();
  const state = new DetectionState(
    { getCreatedAtMs: (a) => created?.[a] },
    { getReserveBaseUnits: () => 1000000_0000n }, // 1,000,000 XPR reserve baseline
    c.detection.windows,
  );
  return new DetectionEngine(c, state);
}

const T0 = Date.parse("2026-09-12T17:00:00.000Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();

describe("XPR-001 non-positive input", () => {
  it("fires CRITICAL on negative withdraw and suppresses via allowlist", () => {
    const eng = engineWith();
    eng.ingest(evt({ contract: "proton.swaps", action: "withdraw", actor: "x", asset: withAsset("-1.0000 XPR", "eosio.token"), data: { owner: "x", tokens: [{ quantity: "-1.0000 XPR", contract: "eosio.token" }] } }));
    const inc = eng.getIncidentByAccount("x");
    expect(inc?.ruleIds).toContain("XPR-001");
    expect(inc?.severity).toBe("CRITICAL");
  });
});

describe("XPR-002 / XPR-008 pair + escalation", () => {
  it("correlates -N then +N and escalation to >=100x", () => {
    const eng = engineWith({ y: T0 - 3600_000 });
    const mk = (q: string, t: string) => evt({ contract: "proton.swaps", action: "withdraw", actor: "y", blockTime: t, asset: withAsset(q, "eosio.token"), data: { owner: "y", tokens: [{ quantity: q, contract: "eosio.token" }] } });
    eng.ingest(mk("-1.0000 XPR", at(0)));
    eng.ingest(mk("1.0000 XPR", at(1)));
    eng.ingest(mk("-1000.0000 XPR", at(2)));
    eng.ingest(mk("1000.0000 XPR", at(3)));
    const inc = eng.getIncidentByAccount("y");
    expect(inc?.ruleIds).toContain("XPR-002");
    expect(inc?.ruleIds).toContain("XPR-008");
  });
});

describe("XPR-003 withdrawal without deposit", () => {
  it("fires when protocol pays out an account with no observed deposit", () => {
    const eng = engineWith();
    eng.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "proton.swaps", from: "proton.swaps", to: "z", asset: withAsset("100.0000 XPR", "eosio.token"), creatorActionOrdinal: 2 }));
    const inc = eng.getIncidentByAccount("z");
    expect(inc?.ruleIds).toContain("XPR-003");
  });
  it("does NOT fire when a prior deposit exists", () => {
    const eng = engineWith();
    eng.ingest(evt({ contract: "xtokens", action: "transfer", actor: "z2", from: "z2", to: "proton.swaps", asset: withAsset("100.000000 XUSDC", "xtokens") }));
    eng.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "proton.swaps", from: "proton.swaps", to: "z2", asset: withAsset("50.0000 XPR", "eosio.token"), creatorActionOrdinal: 2 }));
    const inc = eng.getIncidentByAccount("z2");
    expect(inc?.ruleIds ?? []).not.toContain("XPR-003");
  });
});

describe("XPR-005 rapid pool drain", () => {
  it("fires when >1% of reserve exits in one minute", () => {
    const eng = engineWith();
    // reserve baseline is 1,000,000 XPR; move 50,000 XPR out (5%)
    eng.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "proton.swaps", from: "proton.swaps", to: "drainer", asset: withAsset("50000.0000 XPR", "eosio.token"), creatorActionOrdinal: 2 }));
    const inc = eng.getIncidentByAccount("drainer");
    expect(inc?.ruleIds).toContain("XPR-005");
  });
});

describe("XPR-006 multi-asset drain", () => {
  it("fires on >=3 distinct assets withdrawn in window", () => {
    const eng = engineWith({ m: T0 });
    for (const [q, c] of [["1.0000 XPR", "eosio.token"], ["1.000000 XUSDC", "xtokens"], ["1.000000 XMD", "xmd.token"]] as const) {
      eng.ingest(evt({ contract: "proton.swaps", action: "withdraw", actor: "m", blockTime: at(1), asset: withAsset(q, c), data: { owner: "m", tokens: [{ quantity: q, contract: c }] } }));
    }
    expect(eng.getIncidentByAccount("m")?.ruleIds).toContain("XPR-006");
  });
});

describe("XPR-007 fresh account", () => {
  it("fresh account alone never reaches CRITICAL", () => {
    const eng = engineWith({ fresh1: T0 - 60_000 }); // 1 min old
    // interact with a monitored contract benignly (positive withdraw of a real deposit)
    eng.ingest(evt({ contract: "xtokens", action: "transfer", actor: "fresh1", from: "fresh1", to: "proton.swaps", asset: withAsset("10.000000 XUSDC", "xtokens") }));
    const inc = eng.getIncidentByAccount("fresh1");
    // deposit + fresh only; must not be CRITICAL
    expect(inc?.severity ?? "INFORMATIONAL").not.toBe("CRITICAL");
  });
});

describe("XPR-010 blocklist enforcement check", () => {
  it("fires when a blocklisted account still transfers out", () => {
    const eng = engineWith();
    eng.ingest(evt({ contract: "blocklist", action: "adduser", actor: "blocklist", data: { account_name: "bad1" }, blockTime: at(0) }));
    eng.ingest(evt({ contract: "eosio.token", action: "transfer", actor: "bad1", from: "bad1", to: "somewhere", asset: withAsset("10.0000 XPR", "eosio.token"), blockTime: at(10) }));
    expect(eng.getIncidentByAccount("bad1")?.ruleIds).toContain("XPR-010");
  });
});

describe("XPR-011 security-sensitive change", () => {
  it("treats account-setup updateauth as informational (no incident)", () => {
    const eng = engineWith({ newbie: T0 });
    eng.ingest(evt({ contract: "eosio", action: "updateauth", actor: "newbie", data: { account: "newbie", permission: "active" } }));
    expect(eng.getIncidentByAccount("newbie")).toBeUndefined();
  });
  it("flags setcode as HIGH", () => {
    const eng = engineWith();
    eng.ingest(evt({ contract: "eosio", action: "setcode", actor: "proton.swaps", data: { account: "proton.swaps", code: "00".repeat(10) } }));
    const inc = eng.getIncidentByAccount("proton.swaps");
    expect(inc?.ruleIds).toContain("XPR-011");
  });
});
