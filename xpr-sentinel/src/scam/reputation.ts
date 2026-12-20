import type { Config } from "../config";

export type DomainVerdict = "allowlisted" | "known-malicious" | "suspicious" | "unverified";

export interface ReputationResult {
  domain: string;
  verdict: DomainVerdict;
  sources: Array<{ provider: string; verdict: string; retrievedAt: string; detail?: string }>;
  cachedUntil: string;
}

/**
 * SSRF guard: reject hostnames that resolve to loopback, private, link-local,
 * or cloud metadata addresses. Used before ANY outbound reputation lookup.
 * (Reputation lookups NEVER fetch the suspicious page itself.)
 */
export function isForbiddenHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (h === "metadata.google.internal") return true;
  // literal IP checks
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true; // link-local + 169.254.169.254 metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/reserved
  }
  if (h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80")) return true;
  return false;
}

/**
 * Domain reputation service. Order of authority:
 *   1. internal denylist  -> known-malicious
 *   2. official allowlist  -> allowlisted
 *   3. optional providers (only if API keys / flags configured) -> may set known-malicious/suspicious
 *   4. default -> unverified
 *
 * NEVER fetches the suspicious page. Provider calls hit the provider API only.
 * Results are cached per provider cacheTtlSec. API keys are never returned.
 */
export class DomainReputation {
  private cache = new Map<string, ReputationResult>();
  private allow: Set<string>;
  private deny: Set<string>;
  constructor(private cfg: Config, private now: () => number = Date.now, private fetchImpl: typeof fetch = fetch) {
    this.allow = new Set(cfg.scam.allowlistDomains.map((d) => d.toLowerCase()));
    this.deny = new Set(cfg.scam.denylistDomains.map((d) => d.toLowerCase()));
  }

  private registrable(domain: string): string {
    return domain.toLowerCase().replace(/^www\./, "");
  }

  private cached(domain: string): ReputationResult | undefined {
    const c = this.cache.get(domain);
    if (!c) return undefined;
    if (Date.parse(c.cachedUntil) <= this.now()) {
      this.cache.delete(domain);
      return undefined;
    }
    return c;
  }

  async lookup(domainRaw: string): Promise<ReputationResult> {
    const domain = this.registrable(domainRaw);
    const hit = this.cached(domain);
    if (hit) return hit;

    const nowIso = new Date(this.now()).toISOString();
    const ttl = this.cfg.scam.reputation.cacheTtlSec * 1000;
    const sources: ReputationResult["sources"] = [];
    let verdict: DomainVerdict = "unverified";

    if (this.deny.has(domain)) {
      verdict = "known-malicious";
      sources.push({ provider: "internal-denylist", verdict: "known-malicious", retrievedAt: nowIso });
    } else if (this.allow.has(domain)) {
      verdict = "allowlisted";
      sources.push({ provider: "official-allowlist", verdict: "allowlisted", retrievedAt: nowIso });
    } else {
      // optional providers (safe: query provider API, never the suspicious site)
      const provResults = await this.queryProviders(domain, nowIso).catch(() => []);
      sources.push(...provResults);
      if (provResults.some((r) => r.verdict === "malicious")) verdict = "known-malicious";
      else if (provResults.some((r) => r.verdict === "suspicious")) verdict = "suspicious";
      else verdict = "unverified";
    }

    const result: ReputationResult = { domain, verdict, sources, cachedUntil: new Date(this.now() + ttl).toISOString() };
    this.cache.set(domain, result);
    return result;
  }

  private async queryProviders(domain: string, nowIso: string): Promise<ReputationResult["sources"]> {
    const out: ReputationResult["sources"] = [];
    const rep = this.cfg.scam.reputation;
    // Guard: never look up forbidden hosts (SSRF safety).
    if (isForbiddenHost(domain)) {
      out.push({ provider: "ssrf-guard", verdict: "rejected", retrievedAt: nowIso, detail: "forbidden host (private/loopback/metadata)" });
      return out;
    }
    // URLhaus (host lookup API — does not fetch the target site).
    if (rep.urlhausEnabled) {
      try {
        const res = await this.fetchImpl("https://urlhaus-api.abuse.ch/v1/host/", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: `host=${encodeURIComponent(domain)}`,
        });
        const j: any = await res.json();
        const v = j?.query_status === "ok" && (j.urls?.length ?? 0) > 0 ? "malicious" : "clean";
        out.push({ provider: "urlhaus", verdict: v, retrievedAt: nowIso });
      } catch {
        out.push({ provider: "urlhaus", verdict: "error", retrievedAt: nowIso });
      }
    }
    // Google Safe Browsing (only if key configured). Key is never logged/returned.
    if (rep.googleSafeBrowsingKey) {
      out.push({ provider: "google-safe-browsing", verdict: "not-queried-in-mvp", retrievedAt: nowIso, detail: "integration point; key present" });
    }
    if (rep.virusTotalKey) {
      out.push({ provider: "virustotal", verdict: "not-queried-in-mvp", retrievedAt: nowIso, detail: "integration point; key present" });
    }
    return out;
  }
}
