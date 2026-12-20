import { describe, it, expect } from "vitest";
import { decodeAction, extractTokenMovement, type HyperionAction } from "../src/chain/decoder";

const ctx = { chainId: "cid", ingestionEndpoint: "test", firstSeen: "2026-09-12T00:00:00.000Z", irreversible: false };

function transfer(from: string, to: string, quantity: string, ord = 1, creator = 0, amount = 1.23): HyperionAction {
  return {
    timestamp: "2026-09-12T17:24:03.000",
    block_num: 403087440,
    block_id: "blk",
    trx_id: "tx1",
    act: { account: "eosio.token", name: "transfer", authorization: [{ actor: from, permission: "active" }], data: { from, to, quantity, amount, symbol: quantity.split(" ")[1], memo: "m" } },
    receipts: [{ receiver: "eosio.token", global_sequence: 100 }, { receiver: to, global_sequence: 101 }],
    global_sequence: 100,
    action_ordinal: ord,
    creator_action_ordinal: creator,
  };
}

describe("decoder", () => {
  it("uses the quantity string, not the lossy float amount", () => {
    const a = transfer("proton.swaps", "nobreed", "1526084924.3129 XPR", 3, 2, 1526084924.3129);
    const e = decodeAction(a, ctx);
    expect(e.asset?.rawAmount).toBe(15260849243129n);
    expect(e.asset?.formatted).toBe("1526084924.3129 XPR");
  });

  it("classifies top-level vs inline via creator ordinal", () => {
    expect(decodeAction(transfer("a", "b", "1.0000 XPR", 1, 0), ctx).kind).toBe("TOP_LEVEL");
    expect(decodeAction(transfer("a", "b", "1.0000 XPR", 3, 2), ctx).kind).toBe("INLINE");
  });

  it("marks irreversibility from context", () => {
    expect(decodeAction(transfer("a", "b", "1.0000 XPR"), { ...ctx, irreversible: true }).libStatus).toBe("IRREVERSIBLE");
    expect(decodeAction(transfer("a", "b", "1.0000 XPR"), ctx).libStatus).toBe("TENTATIVE");
  });

  it("extracts negative withdraw tokens[] preserving sign", () => {
    const mv = extractTokenMovement("proton.swaps", "withdraw", { owner: "nobreed", tokens: [{ quantity: "-1.0000 XPR", contract: "eosio.token" }] });
    expect(mv.asset?.rawAmount).toBe(-10000n);
    expect(mv.to).toBe("nobreed");
  });

  it("extracts lending borrow underlying", () => {
    const mv = extractTokenMovement("lending.loan", "borrow", { borrower: "nobreed", underlying: { quantity: "570000.0000 XPR", contract: "eosio.token" } });
    expect(mv.asset?.rawAmount).toBe(5700000000n);
    expect(mv.to).toBe("nobreed");
  });

  it("computes a stable raw-action hash", () => {
    const a = transfer("a", "b", "1.0000 XPR");
    const h1 = decodeAction(a, ctx).rawActionHash;
    const h2 = decodeAction(a, ctx).rawActionHash;
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });
});
