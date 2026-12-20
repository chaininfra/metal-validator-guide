import { describe, it, expect } from "vitest";
import { EndpointManager } from "../src/chain/endpoints";
import { cfg } from "./helpers";

describe("endpoint health & failover", () => {
  it("rejects an endpoint reporting a different chain id and never picks it", async () => {
    const c = cfg();
    const wrong = c.chain.endpoints[1]!.url;
    const em = new EndpointManager(c, async (url) => ({
      chain_id: url === wrong ? "deadbeef".repeat(8) : c.chain.chainId,
      head_block_num: 100,
      last_irreversible_block_num: 90,
      head_block_time: "2026-09-12T00:00:00.000",
    }));
    await em.checkAll();
    const picked = em.pick();
    expect(picked).not.toBeNull();
    expect(picked!.url).not.toBe(wrong);
    expect(em.ordered().every((r) => r.chainIdOk)).toBe(true);
    expect(em.ordered().find((r) => r.url === wrong)).toBeUndefined();
  });

  it("fails over to a healthy endpoint when the primary errors", async () => {
    const c = cfg();
    const primary = c.chain.endpoints[0]!.url;
    const em = new EndpointManager(c, async (url) => {
      if (url === primary) throw new Error("connection refused");
      return { chain_id: c.chain.chainId, head_block_num: 200, last_irreversible_block_num: 190, head_block_time: "2026-09-12T00:00:00.000" };
    });
    await em.checkAll();
    const picked = em.pick();
    expect(picked).not.toBeNull();
    expect(picked!.url).not.toBe(primary);
    expect(em.maxLib()).toBe(190);
  });

  it("returns null when NO endpoint has the right chain id", async () => {
    const c = cfg();
    const em = new EndpointManager(c, async () => ({ chain_id: "00".repeat(32), head_block_num: 1, last_irreversible_block_num: 1, head_block_time: "x" }));
    await em.checkAll();
    expect(em.pick()).toBeNull();
  });
});
