import { describe, it, expect } from "vitest";
import { runReplay } from "../src/replay/replay";
import { runXprdropsReplay } from "../src/replay/xprdrops";

describe("nobreed historical replay (acceptance)", () => {
  it("fires the first CRITICAL alert on the -1 XPR probe at block 403086898 and passes all criteria", async () => {
    const r = await runReplay();
    expect(r.firstCriticalTrigger?.blockNum).toBe(403086898);
    expect(r.firstCriticalTrigger?.quantity).toBe("-1.0000 XPR");
    expect(r.acceptance["1_first_critical_is_minus1_probe"]).toBe(true);
    expect(r.distinctWithdrawSymbols).toBeGreaterThanOrEqual(14);
    expect(r.nobreedRuleIds).toEqual(expect.arrayContaining(["XPR-001", "XPR-002", "XPR-003", "XPR-006", "XPR-007", "XPR-008", "XPR-009"]));
    expect(r.restartNewSignals).toBe(0);
    expect(r.manifestOk).toBe(true);
    expect(r.deterministic).toBe(true);
    expect(r.allPass).toBe(true);
  }, 30000);
});

describe("xprdrops phishing replay (acceptance)", () => {
  it("groups into one campaign, defangs the domain, detects reward mismatch, and passes all criteria", async () => {
    const r = await runXprdropsReplay();
    expect(r.classification).toBe("high-confidence-phishing");
    expect(r.severity).toBe("HIGH");
    expect(r.defangedDomain).toBe("qrcodedynamic[.]com");
    expect(r.nativeXprTreatedLegit).toBe(true);
    expect(r.uniqueRecipients).toBeGreaterThan(900);
    expect(r.manifestOk).toBe(true);
    expect(r.allPass).toBe(true);
  }, 30000);
});
