import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { attributeAction, initiatorDisplay, type TraceAction } from "../src/detect/attribution";

const A = (actor: string, permission = "active") => ({ actor, permission });
function act(ord: number, creator: number, account: string, name: string, auth: { actor: string; permission: string }[], receiver?: string): TraceAction {
  return { actionOrdinal: ord, creatorActionOrdinal: creator, account, name, receiver: receiver ?? account, authorization: auth };
}

describe("trace attribution", () => {
  it("1. direct top-level user authorization", () => {
    const trace = [act(1, 0, "eosio.token", "transfer", [A("alice")])];
    const r = attributeAction(trace, 1, { from: "alice", to: "bob" });
    expect(r.method).toBe("direct root authorization");
    expect(r.initiator).toBe("alice@active");
    expect(r.transferOrigin).toBe("root");
    expect(r.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("2. contract-generated inline token transfer (from is a contract, initiator is the caller)", () => {
    const trace = [
      act(1, 0, "swap.alcor", "swap", [A("alice")]),          // user calls the DEX
      act(2, 1, "loan.token", "transfer", [A("swap.alcor")]), // contract pays out inline
    ];
    const r = attributeAction(trace, 2, { from: "swap.alcor", to: "alice" });
    expect(r.method).toBe("contract-generated inline action");
    expect(r.initiator).toBe("alice@active");        // initiator is the caller, NOT swap.alcor
    expect(r.transferFrom).toBe("swap.alcor");
    expect(r.transferOrigin).toBe("contract-generated-inline");
  });

  it("3. nested inline ancestry — real Alcor swap fixture (ord 18)", () => {
    const fx = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/alcor-swap-b9be824f.json"), "utf8"));
    const trace: TraceAction[] = fx.trace;
    const r = attributeAction(trace, 18, { from: "swap.alcor", to: "ammu" });
    expect(r.rootContract).toBe("xminers");
    expect(r.rootAction).toBe("mine");
    expect(r.initiator).toBe("ammk@active");          // root authorizer, not swap.alcor, not ammu
    expect(r.method).toBe("contract-generated inline action");
    expect(r.transferFrom).toBe("swap.alcor");
    expect(r.transferTo).toBe("ammu");
    expect(r.inlinePath[0]).toBe(1);                  // root
    expect(r.inlinePath[r.inlinePath.length - 1]).toBe(18); // target
  });

  it("4. multiple DISTINCT top-level authorizers → unresolved initiator", () => {
    const trace = [act(1, 0, "msig.acct", "exec", [A("alice"), A("bob")])];
    const r = attributeAction(trace, 1);
    expect(r.method).toBe("multi-authorizer root action");
    expect(r.initiator).toBeNull();
    expect(initiatorDisplay(r)).toMatch(/unresolved \(multiple root authorizers/);
  });

  it("4b. same actor listed twice on root is a single authorizer (not multi)", () => {
    const trace = [act(1, 0, "xminers", "mine", [A("ammk"), A("ammk")])];
    const r = attributeAction(trace, 1);
    expect(r.method).toBe("direct root authorization");
    expect(r.initiator).toBe("ammk@active");
  });

  it("5. notified receiver vs token-transfer sender are tracked separately", () => {
    const trace = [
      act(1, 0, "somedapp", "act", [A("carol")]),
      act(2, 1, "eosio.token", "transfer", [A("carol")], "eosio.token"),
    ];
    const r = attributeAction(trace, 2, { from: "carol", to: "dave" });
    expect(r.transferFrom).toBe("carol");
    expect(r.transferTo).toBe("dave");
    expect(r.executingReceiver).toBe("eosio.token"); // receiver != from/to
    expect(r.initiator).toBe("carol@active");
  });

  it("6. deferred/system transaction (no root authorization) → unresolved human initiator", () => {
    const trace = [act(1, 0, "eosio", "onblock", [])];
    const r = attributeAction(trace, 1);
    expect(r.method).toBe("deferred/system execution");
    expect(r.initiator).toBeNull();
    expect(r.ambiguityReason).toMatch(/no authorization|deferred|system/i);
  });

  it("10. missing target in trace → unresolved, never guessed", () => {
    const trace = [act(1, 0, "eosio.token", "transfer", [A("alice")])];
    const r = attributeAction(trace, 99);
    expect(r.method).toBe("unresolved");
    expect(r.initiator).toBeNull();
    expect(r.ambiguityReason).toMatch(/not present/);
  });

  it("broken ancestry (parent missing) → unresolved root, not a wrong guess", () => {
    const trace = [act(5, 3, "loan.token", "transfer", [A("swap.alcor")])]; // creator 3 missing
    const r = attributeAction(trace, 5, { from: "swap.alcor", to: "x" });
    expect(r.method).toBe("unresolved");
    expect(r.initiator).toBeNull();
  });
});
