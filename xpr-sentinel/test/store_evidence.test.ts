import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../src/store/memory";
import { writeEvidenceBundle, verifyManifest } from "../src/evidence/bundle";
import type { Incident } from "../src/types/incidents";

const tmp = mkdtempSync(join(tmpdir(), "xpr-sentinel-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("cursor recovery", () => {
  it("persists and returns the cursor", async () => {
    const s = new MemoryStore();
    await s.init();
    expect(await s.getCursor()).toBeNull();
    await s.setCursor({ lastGlobalSequence: "42", lastBlockNum: 100, updatedAt: "2026-09-12T00:00:00.000Z" });
    const c = await s.getCursor();
    expect(c?.lastGlobalSequence).toBe("42");
    expect(c?.lastBlockNum).toBe(100);
  });

  it("dedups markSeen", async () => {
    const s = new MemoryStore();
    expect(await s.markSeen("k1")).toBe(true);
    expect(await s.markSeen("k1")).toBe(false);
    expect(await s.hasSeen("k1")).toBe(true);
  });
});

function fakeIncident(id: string): Incident {
  return {
    id, chainId: "cid", account: "acct", protocol: "proton.swaps", severity: "CRITICAL", score: 300,
    status: "TENTATIVE", createdAt: "2026-09-12T00:00:00.000Z", updatedAt: "2026-09-12T00:00:00.000Z",
    ruleIds: ["XPR-001"], hits: [], scoreBreakdown: { nonPositiveInput: 100 }, actionKeys: [],
    firstBlockNum: 1, firstTrxId: "tx", firstDetectionTime: "2026-09-12T00:00:00.000Z",
    ingestionEndpoint: "test", keyEvents: [],
  };
}

describe("evidence bundle + manifest", () => {
  it("writes a bundle whose manifest validates", () => {
    const dir = writeEvidenceBundle(tmp, fakeIncident("INC-a"), { rawApiResponse: { hello: "world" }, normalizedActions: [{ a: 1 }] });
    const v = verifyManifest(dir);
    expect(v.ok).toBe(true);
    expect(v.checked).toBeGreaterThan(0);
  });

  it("is idempotent on reprocessing (same bytes, no corruption)", () => {
    const inc = fakeIncident("INC-b");
    const d1 = writeEvidenceBundle(tmp, inc, { rawApiResponse: { x: 1 } });
    const m1 = readFileSync(join(d1, "manifest.sha256"), "utf8");
    const d2 = writeEvidenceBundle(tmp, inc, { rawApiResponse: { x: 1 } });
    const m2 = readFileSync(join(d2, "manifest.sha256"), "utf8");
    expect(m1).toBe(m2);
    expect(verifyManifest(d2).ok).toBe(true);
  });

  it("detects tampering", () => {
    const dir = writeEvidenceBundle(tmp, fakeIncident("INC-c"), { rawApiResponse: { x: 1 } });
    writeFileSync(join(dir, "incident.json"), "TAMPERED", "utf8");
    const v = verifyManifest(dir);
    expect(v.ok).toBe(false);
    expect(v.failures.some((f) => f.includes("hash mismatch"))).toBe(true);
  });
});
