import { sha256Hex } from "../util/hash";
import psl from "psl";

/** Remove zero-width / invisible characters and normalize to NFKC. */
export function normalizeUnicode(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[​-‍⁠﻿]/g, "") // zero-width / word-joiner / BOM
    .replace(/[︀-️]/g, ""); // variation selectors
}

/** Strip emoji and pictographs (used when building a memo fingerprint core). */
export function stripEmoji(s: string): string {
  return s.replace(
    /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{1F1E6}-\u{1F1FF}←-⇿⌀-⏿️⃣]/gu,
    " ",
  );
}

export interface ExtractedUrl {
  raw: string;
  domain: string; // registrable-ish host, lowercased
  path: string;
  hadScheme: boolean;
}

/** Strict IPv4: exactly four octets 0-255 (rejects decimals like 10.50 and versions like 2.14.0). */
function isValidIPv4(h: string): boolean {
  const parts = h.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255 && (p === "0" || !/^0/.test(p)));
}
/** Syntactic IPv6 (bracketed or bare). Conservative — requires ≥2 colons and only hex/colon. */
function isValidIPv6(h: string): boolean {
  const s = h.replace(/^\[|\]$/g, "");
  if ((s.match(/:/g) ?? []).length < 2) return false;
  return /^[0-9a-f:]+$/i.test(s) && /^([0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}$/i.test(s);
}
/**
 * A host is a valid URL/domain candidate ONLY if it is a syntactically valid IP OR a
 * registrable domain with a LISTED public suffix (Mozilla PSL). This rejects decimals
 * ("0.0000", "10.50"), token quantities, version numbers, malformed numeric IP-like strings,
 * and bare account names — none of which have a listed public suffix.
 */
export function isValidHostCandidate(h: string): boolean {
  const host = h.toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  if (isValidIPv4(host) || isValidIPv6(host)) return true;
  if (!host.includes(".")) return false;
  return psl.isValid(host); // PSL: requires a real, listed public suffix (alphabetic, not arbitrary)
}

/**
 * Extract URLs and bare domains from an arbitrary memo. Never fetches anything.
 * ONLY semantically appropriate free text should be passed in (transfer memos / declared text
 * fields) — never serialized quantities, assets, numeric or bookkeeping fields. Every candidate
 * is validated against the Public Suffix List (or valid-IP), so decimals/quantities/versions
 * embedded in a memo (e.g. an Alcor "swapexactin#...#0.0000 RC@..." instruction) are NOT domains.
 */
export function extractUrls(memo: string): ExtractedUrl[] {
  const norm = normalizeUnicode(memo);
  const out: ExtractedUrl[] = [];
  const seen = new Set<string>();

  // 1) explicit scheme URLs (also defanged hxxp / [.] variants)
  const schemeRe = /\b(?:h[xX]{2}ps?|https?):\/\/[^\s"'<>]+/gi;
  let m: RegExpExecArray | null;
  while ((m = schemeRe.exec(norm)) !== null) {
    pushUrl(m[0], true, out, seen);
  }

  // 2) explicit www. hosts
  const wwwRe = /\bwww(?:\s?\[?\.\]?\s?)[^\s"'<>]+/gi;
  while ((m = wwwRe.exec(norm)) !== null) {
    pushUrl(m[0], false, out, seen);
  }

  // 3) schemeless dotted hosts (tolerant of "[.]" defang), each validated via PSL/IP below
  const hostRe = /\b((?:xn--)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\s?\[?\.\]?\s?(?:xn--)?[a-z0-9-]+)+)(\/[^\s"'<>]*)?/gi;
  while ((m = hostRe.exec(norm)) !== null) {
    const hostRaw = (m[1] as string).replace(/\s?\[?\.\]?\s?/g, ".").replace(/\.+$/, "");
    pushUrl(hostRaw + (m[2] ?? ""), false, out, seen);
  }
  return out;
}

function pushUrl(raw: string, hadScheme: boolean, out: ExtractedUrl[], seen: Set<string>) {
  const cleaned = raw.replace(/h[xX]{2}p/gi, "http").replace(/\[\.\]/g, ".").replace(/\[:\]/g, ":").replace(/\s+/g, "");
  let host = cleaned.replace(/^https?:\/\//i, "");
  let path = "";
  const slash = host.indexOf("/");
  if (slash >= 0) {
    path = host.slice(slash);
    host = host.slice(0, slash);
  }
  host = host.replace(/[.,;:]+$/, "").toLowerCase();
  path = path.replace(/[).,;:]+$/, "");
  // STRICT: only accept a syntactically valid IP or a registrable domain with a listed
  // public suffix. Everything else (decimals, quantities, versions, account names) is rejected.
  if (!isValidHostCandidate(host)) return;
  const key = host + path;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({ raw: cleaned, domain: host, path, hadScheme });
}

/** Defang a domain for safe display: example.com -> example[.]com */
export function defangDomain(domain: string): string {
  return domain.replace(/\./g, "[.]");
}

/** Defang a full URL: scheme neutralized and dots bracketed. */
export function defangUrl(url: string): string {
  return url.replace(/https?/gi, "hxxp").replace(/\./g, "[.]").replace(/:\/\//g, "[://]");
}

/** True if a domain uses punycode (xn--) or contains non-ASCII homoglyphs. */
export function isPunycodeOrConfusable(domain: string): boolean {
  if (/(^|\.)xn--/i.test(domain)) return true;
  // any non-ascii letter after NFKC normalization
  return /[^\x00-\x7f]/.test(domain);
}

/** True if the host is a known URL-shortener. */
const SHORTENERS = new Set(["bit.ly", "t.co", "tinyurl.com", "goo.gl", "ow.ly", "is.gd", "buff.ly", "cutt.ly", "rb.gy", "shorturl.at"]);
export function isShortener(domain: string): boolean {
  return SHORTENERS.has(domain.toLowerCase());
}

export interface RewardPromise {
  hasPromise: boolean;
  usd?: number;
  text?: string;
}

/** Extract a promised USD reward from a memo (e.g. "$10,000", "10,000 worth"). */
export function extractRewardPromise(memo: string): RewardPromise {
  const norm = normalizeUnicode(memo);
  // $10,000 or $10k or $1.5m
  const dollar = /\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)\s?(k|m|thousand|million|bn|billion)?/i.exec(norm);
  if (dollar) {
    let val = parseFloat((dollar[1] as string).replace(/,/g, ""));
    const unit = (dollar[2] ?? "").toLowerCase();
    if (unit === "k" || unit === "thousand") val *= 1e3;
    else if (unit === "m" || unit === "million") val *= 1e6;
    else if (unit === "bn" || unit === "billion") val *= 1e9;
    return { hasPromise: true, usd: val, text: dollar[0].trim() };
  }
  // "10,000 worth of"
  const worth = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:usd|dollars?)?\s*worth/i.exec(norm);
  if (worth) {
    const val = parseFloat((worth[1] as string).replace(/,/g, ""));
    return { hasPromise: true, usd: val, text: worth[0].trim() };
  }
  return { hasPromise: false };
}

const LURE_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bclaim\b/i, label: "claim" },
  { re: /\bairdrop\b/i, label: "airdrop" },
  { re: /\breward|bonus\b/i, label: "reward/bonus" },
  { re: /\bverify\b/i, label: "verify" },
  { re: /\bconnect\s+wallet\b/i, label: "connect-wallet" },
  { re: /\b(seed\s*phrase|recovery\s*phrase|private\s*key|mnemonic)\b/i, label: "credential-request" },
  { re: /\b(urgent|expires?|hurry|now|today only|last chance)\b/i, label: "urgency" },
  { re: /\bcongratulat/i, label: "congratulations" },
];

export function detectLures(memo: string): string[] {
  const norm = normalizeUnicode(memo);
  return LURE_PATTERNS.filter((p) => p.re.test(norm)).map((p) => p.label);
}

export function requestsWalletConnectOrCredentials(memo: string): boolean {
  const lures = detectLures(memo);
  return lures.includes("connect-wallet") || lures.includes("credential-request");
}

/**
 * Build a fuzzy-stable fingerprint of a memo: NFKC, drop emoji, lowercase,
 * strip URLs' path/referral tails (keep domain), collapse digits and whitespace.
 * Minor punctuation/emoji/case/referral-code changes map to the same core.
 */
export function memoFingerprintCore(memo: string): string {
  let s = normalizeUnicode(memo);
  s = stripEmoji(s);
  // replace any URL with just its domain so path/referral codes don't fragment groups
  const urls = extractUrls(memo);
  for (const u of urls) {
    s = s.split(u.raw).join(` ${u.domain} `);
  }
  s = s.toLowerCase();
  s = s.replace(/[0-9]+/g, "#"); // referral codes / amounts -> placeholder
  s = s.replace(/[^a-z#.\s]/g, " "); // drop punctuation except . (domains) and #
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

export function memoFingerprint(memo: string): string {
  return sha256Hex(memoFingerprintCore(memo)).slice(0, 32);
}

/** Token-set Jaccard similarity of two memo cores in [0,1]. */
export function memoSimilarity(a: string, b: string): number {
  const ta = new Set(memoFingerprintCore(a).split(" ").filter(Boolean));
  const tb = new Set(memoFingerprintCore(b).split(" ").filter(Boolean));
  if (ta.size === 0 && tb.size === 0) return 1;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const union = ta.size + tb.size - inter;
  return union === 0 ? 0 : inter / union;
}
