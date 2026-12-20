/** Thin XPR/Antelope HTTP client (Hyperion v2 + nodeos v1). Timeouts + size guards. */

const DEFAULT_TIMEOUT_MS = 10000;
const MAX_BYTES = 25 * 1024 * 1024;

async function httpJson(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<any> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const len = Number(res.headers.get("content-length") ?? "0");
    if (len > MAX_BYTES) throw new Error(`response too large: ${len}`);
    const text = await res.text();
    if (text.length > MAX_BYTES) throw new Error("response body exceeds size limit");
    return JSON.parse(text);
  } finally {
    clearTimeout(t);
  }
}

export interface ChainInfo {
  chain_id: string;
  head_block_num: number;
  last_irreversible_block_num: number;
  head_block_time: string;
}

export async function getInfo(base: string, timeoutMs?: number): Promise<ChainInfo> {
  return httpJson(`${base}/v1/chain/get_info`, { method: "POST", body: "{}", timeoutMs });
}

export interface GetActionsParams {
  account?: string;
  filter?: string; // e.g. "proton.swaps:*"
  after?: string; // ISO time
  before?: string;
  limit?: number;
  sort?: "asc" | "desc";
  skip?: number;
}

export async function getActions(base: string, params: GetActionsParams, timeoutMs?: number): Promise<any> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
  return httpJson(`${base}/v2/history/get_actions?${qs.toString()}`, { timeoutMs });
}

export async function getAccount(base: string, account: string, timeoutMs?: number): Promise<any> {
  return httpJson(`${base}/v1/chain/get_account`, { method: "POST", body: JSON.stringify({ account_name: account }), timeoutMs });
}

export async function getCurrencyBalance(base: string, code: string, account: string, symbol: string, timeoutMs?: number): Promise<string[]> {
  return httpJson(`${base}/v1/chain/get_currency_balance`, { method: "POST", body: JSON.stringify({ code, account, symbol }), timeoutMs });
}

export async function getTableRows(base: string, req: Record<string, unknown>, timeoutMs?: number): Promise<any> {
  return httpJson(`${base}/v1/chain/get_table_rows`, { method: "POST", body: JSON.stringify({ json: true, ...req }), timeoutMs });
}

export async function getCodeHash(base: string, account: string, timeoutMs?: number): Promise<any> {
  return httpJson(`${base}/v1/chain/get_code_hash`, { method: "POST", body: JSON.stringify({ account_name: account }), timeoutMs });
}

export async function getAbi(base: string, account: string, timeoutMs?: number): Promise<any> {
  return httpJson(`${base}/v1/chain/get_abi`, { method: "POST", body: JSON.stringify({ account_name: account }), timeoutMs });
}

/** Hyperion v2 transaction trace (read-only). Used to enrich attribution when SHIP ancestry is absent. */
export async function getTransaction(base: string, trxId: string, timeoutMs?: number): Promise<any> {
  return httpJson(`${base}/v2/history/get_transaction?id=${encodeURIComponent(trxId)}`, { timeoutMs });
}
