import type { ScamApiProvider } from "../api/server";
import type { ScamEngine } from "./engine";
import { buildWalletWarning } from "./warnings";
import { defangDomain } from "./text";

/** Read-only scam intelligence API. Exposes classifications + evidence, never PII or speculative human attribution. */
export function buildScamApi(engine: ScamEngine): ScamApiProvider {
  return {
    async listCampaigns(limit, offset) {
      return engine.listCampaigns(limit, offset).map(feedView);
    },
    async getCampaign(id) {
      const c = engine.getCampaign(id);
      return c ? { ...feedView(c), walletWarning: buildWalletWarning(c) } : null;
    },
    async getAccount(account) {
      const campaigns = engine.getAccountCampaigns(account);
      return { account, campaigns: campaigns.map(feedView) };
    },
    async getDomain(domain) {
      const campaigns = engine.getDomainCampaigns(domain);
      return { domain, defanged: defangDomain(domain), campaigns: campaigns.map(feedView) };
    },
    async getToken(contract, symbol) {
      const campaigns = engine.getTokenCampaigns(contract, symbol);
      return { contract, symbol, campaigns: campaigns.map(feedView) };
    },
    async feed(limit) {
      return engine.listCampaigns(limit, 0).map(feedView);
    },
  };
}

/** Wallet/explorer-facing feed projection (matches the documented schema). */
function feedView(c: ReturnType<ScamEngine["getCampaign"]> extends infer T ? NonNullable<T> : never) {
  return {
    id: c.id,
    classification: c.classification,
    confidence: c.confidence,
    severity: c.severity,
    reasons: c.signals,
    firstSeen: c.firstSeen,
    lastSeen: c.lastSeen,
    sender: c.sender,
    token: { contract: c.tokenContract, symbol: c.symbol, precision: c.precision, symbolStatus: c.symbolStatus },
    recipientCount: c.recipientCount,
    transfersPerMinute: c.transfersPerMinute,
    evidence: {
      transactions: c.sampleTransactions.map((t) => t.trxId),
      memoFingerprint: c.memoFingerprint,
      domain: c.primaryDomain,
      defangedDomain: c.primaryDomain ? defangDomain(c.primaryDomain) : null,
    },
  };
}
