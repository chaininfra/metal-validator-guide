export interface RuleDoc {
  id: string;
  title: string;
  severity: string;
  description: string;
}

/** Machine-readable rule catalogue served at /api/v1/rules. */
export const RULE_DOCS: RuleDoc[] = [
  { id: "XPR-001", title: "Non-positive financial input", severity: "CRITICAL", description: "A financial action expected to receive a positive asset contains amount <= 0. Honours a documented negative allowlist." },
  { id: "XPR-002", title: "Negative/positive withdrawal pair", severity: "CRITICAL", description: "Same account/contract/token submits a negative withdrawal followed by an equal positive withdrawal within a short window." },
  { id: "XPR-003", title: "Withdrawal without funded balance", severity: "CRITICAL", description: "Recipient receives protocol withdrawals with no observed deposit within retained history (not proof of zero balance)." },
  { id: "XPR-004", title: "Contract accounting divergence", severity: "CRITICAL", description: "Reported protocol reserve exceeds actual contract token balance beyond tolerance (negative solvency margin)." },
  { id: "XPR-005", title: "Rapid pool drain", severity: "CRITICAL", description: ">1% of reserve in 1m, >5% in 5m, or absolute token threshold. Works without price feeds." },
  { id: "XPR-006", title: "Multi-asset drain", severity: "HIGH", description: "One account withdraws >=3 distinct assets from a protocol within 5 minutes." },
  { id: "XPR-007", title: "Fresh-account protocol abuse", severity: "HIGH", description: "Behavioral scoring of fresh accounts; freshness alone never reaches CRITICAL. Includes deposit-tag transfer signal." },
  { id: "XPR-008", title: "Probe-to-drain escalation", severity: "CRITICAL", description: "Small successful primitive followed by the same primitive at >=100x. Correlates probe and drain." },
  { id: "XPR-009", title: "Stolen-fund lending correlation", severity: "HIGH", description: "Downstream use of critically-flagged funds as lending collateral/borrow. No lending vulnerability asserted." },
  { id: "XPR-010", title: "Blocklisted account still moving funds", severity: "CRITICAL", description: "A blocklisted account continues to authorize outbound transfers (blocklist not enforced)." },
  { id: "XPR-011", title: "Security-sensitive contract change", severity: "HIGH", description: "setcode/setabi/updateauth/linkauth, pause, blocklist and msig/recovery actions. Setup updateauth is informational." },
  { id: "XPR-012", title: "Phishing memo", severity: "HIGH/CRITICAL", description: "URL + lure language + reward mismatch + untrusted/malicious domain in a transfer memo. URL alone is not malicious." },
  { id: "XPR-013", title: "Mass unsolicited distribution", severity: "HIGH", description: "Substantially identical transfers to many unique recipients across time windows." },
  { id: "XPR-014", title: "Reward-value mismatch", severity: "HIGH", description: "Promised reward grossly exceeds transferred value (e.g. $10,000 vs 1 XPR)." },
  { id: "XPR-015", title: "Counterfeit trusted symbol", severity: "CRITICAL", description: "Untrusted contract issues/transfers a symbol impersonating a registered ecosystem token (contract+symbol+precision)." },
  { id: "XPR-016", title: "Ghost or unverified token", severity: "MEDIUM", description: "Newly deployed / low-reputation token with spam-distribution characteristics. UNVERIFIED unless combined with phishing." },
  { id: "XPR-017", title: "Malicious-domain campaign", severity: "CRITICAL/HIGH", description: "Domain reputation via configured providers/denylist. SSRF-safe; never fetches suspicious pages." },
  { id: "XPR-018", title: "Coordinated scam cluster", severity: "HIGH", description: "Correlates campaigns by memo/domain/funding/creator/keys. Reports a confidence score, not certain human ownership." },
  { id: "XPR-019", title: "Scam campaign resurgence", severity: "HIGH", description: "A previously quiet sender/token/domain/memo fingerprint resumes activity after dormancy." },
];
