import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import type { Store } from "../store/types";
import type { Metrics } from "./metrics";
import { RULES } from "../detect/rules";
import { Logger } from "../util/logger";

/** Optional scam-intelligence read API (implemented by the scam module). */
export interface ScamApiProvider {
  listCampaigns(limit: number, offset: number): Promise<unknown[]>;
  getCampaign(id: string): Promise<unknown | null>;
  getAccount(account: string): Promise<unknown>;
  getDomain(domain: string): Promise<unknown>;
  getToken(contract: string, symbol: string): Promise<unknown>;
  feed(limit: number): Promise<unknown[]>;
}

export interface ApiProviders {
  store: Store;
  metrics: Metrics;
  readiness: () => Promise<boolean>;
  scam?: ScamApiProvider;
  ruleDocs: Array<{ id: string; title: string; severity: string; description: string }>;
  /** shadow/production banner shown on health responses. */
  modeBanner: string;
}

function json(res: ServerResponse, code: number, body: unknown) {
  const s = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2);
  res.writeHead(code, { "content-type": "application/json" });
  res.end(s);
}

function notFound(res: ServerResponse) {
  json(res, 404, { error: "not found" });
}

/** Read-only API server. No mutating routes exist (MVP safety boundary). */
export class ApiServer {
  private server: Server;
  private log: Logger;
  constructor(private providers: ApiProviders, logger?: Logger) {
    this.log = (logger ?? new Logger()).child("api");
    this.server = createServer((req, res) => this.handle(req, res).catch((e) => json(res, 500, { error: String(e) })));
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    // Enforce read-only: only GET/HEAD permitted.
    if (req.method !== "GET" && req.method !== "HEAD") {
      json(res, 405, { error: "method not allowed (read-only API)" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const q = url.searchParams;
    const limit = Math.min(Number(q.get("limit") ?? "50"), 500);
    const offset = Math.max(Number(q.get("offset") ?? "0"), 0);

    if (path === "/health/live") return json(res, 200, { status: "live", mode: this.providers.modeBanner });
    if (path === "/health/ready") {
      const ready = await this.providers.readiness();
      return json(res, ready ? 200 : 503, { status: ready ? "ready" : "not-ready", mode: this.providers.modeBanner });
    }
    if (path === "/metrics") {
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      res.end(this.providers.metrics.render());
      return;
    }
    if (path === "/api/v1/incidents") {
      return json(res, 200, { incidents: await this.providers.store.listIncidents(limit, offset) });
    }
    const incMatch = /^\/api\/v1\/incidents\/([^/]+)$/.exec(path);
    if (incMatch) {
      const inc = await this.providers.store.getIncident(decodeURIComponent(incMatch[1] as string));
      return inc ? json(res, 200, inc) : notFound(res);
    }
    if (path === "/api/v1/endpoints") {
      return json(res, 200, { endpoints: await this.providers.store.getEndpointHealth() });
    }
    if (path === "/api/v1/rules") {
      const docs = this.providers.ruleDocs.length
        ? this.providers.ruleDocs
        : RULES.map((r) => ({ id: r.id, title: r.id, severity: "-", description: "" }));
      return json(res, 200, { rules: docs, note: "read-only; observe & alert" });
    }

    // ---- scam intelligence (optional) ----
    const scam = this.providers.scam;
    if (path.startsWith("/api/v1/scams")) {
      if (!scam) return json(res, 501, { error: "scam module not enabled" });
      if (path === "/api/v1/scams/campaigns") return json(res, 200, { campaigns: await scam.listCampaigns(limit, offset) });
      let m = /^\/api\/v1\/scams\/campaigns\/([^/]+)$/.exec(path);
      if (m) {
        const c = await scam.getCampaign(decodeURIComponent(m[1] as string));
        return c ? json(res, 200, c) : notFound(res);
      }
      m = /^\/api\/v1\/scams\/accounts\/([^/]+)$/.exec(path);
      if (m) return json(res, 200, await scam.getAccount(decodeURIComponent(m[1] as string)));
      m = /^\/api\/v1\/scams\/domains\/(.+)$/.exec(path);
      if (m) return json(res, 200, await scam.getDomain(decodeURIComponent(m[1] as string)));
      m = /^\/api\/v1\/scams\/tokens\/([^/]+)\/([^/]+)$/.exec(path);
      if (m) return json(res, 200, await scam.getToken(decodeURIComponent(m[1] as string), decodeURIComponent(m[2] as string)));
      if (path === "/api/v1/scams/feed") return json(res, 200, { feed: await scam.feed(limit) });
    }

    return notFound(res);
  }

  listen(host: string, port: number): Promise<void> {
    return new Promise((resolve) => {
      this.server.listen(port, host, () => {
        this.log.info("api listening", { host, port });
        resolve();
      });
    });
  }
  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}
