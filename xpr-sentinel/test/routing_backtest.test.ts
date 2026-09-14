import { describe, it, expect } from "vitest";
import { runBacktest } from "../src/replay/routing-backtest";

describe("routing backtest (old vs new)", () => {
  const r = runBacktest();

  it("loses NO known true positive under new routing", () => {
    expect(r.knownTruePositivesLost).toEqual([]);
  });

  it("reduces (never increases) Telegram volume", () => {
    expect(r.newDelivered).toBeLessThanOrEqual(r.oldDelivered);
  });

  it("suppresses the documented false positives (XMT, ghost) that old routing delivered", () => {
    expect(r.falsePositivesSuppressed.length).toBeGreaterThanOrEqual(2);
  });

  it("still delivers every confirmed true positive", () => {
    const tpRows = r.rows.filter((row) => row.analyst === "confirmed_tp");
    expect(tpRows.length).toBeGreaterThanOrEqual(4);
    expect(tpRows.every((row) => row.new)).toBe(true);
  });
});
