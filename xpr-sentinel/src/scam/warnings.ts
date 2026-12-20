import type { Campaign, WalletWarning, WalletDisplayState } from "./types";

/**
 * Build an advisory wallet-facing warning object for a campaign.
 * DESIGN ONLY — never auto-deployed; the monitor does not modify balances,
 * remove tokens, or block accounts.
 */
export function buildWalletWarning(c: Campaign): WalletWarning {
  const map: Record<string, WalletDisplayState> = {
    "confirmed-malicious": "confirmed-malicious",
    "high-confidence-phishing": "suspected-phishing",
    suspicious: "suspected-phishing",
    "unverified-token": "unverified",
    "likely-legitimate-campaign": "verified",
    "insufficient-evidence": "unverified",
  };
  const displayState = map[c.classification] ?? "unverified";
  const message =
    "Warning: This token or transfer is associated with an unsolicited " +
    "airdrop campaign. Do not open links in the memo, connect your wallet, " +
    "or provide recovery information.";
  return {
    displayState,
    title: displayState === "verified" ? "Verified" : `Caution: ${displayState}`,
    message,
    advisory: true,
  };
}
