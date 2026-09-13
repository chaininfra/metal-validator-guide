import type { Config } from "../config";
import type { NormalizedEvent } from "../types/events";
import type { Incident, RuleHit, SerializedEvent } from "../types/incidents";
import { serializeEvent } from "../types/incidents";
import { RULES } from "./rules";
import { DetectionState, msOf, tokenKey } from "./state";
import { computeScore, severityForScore } from "./scoring";
import { sha256Hex } from "../util/hash";

const FINANCIAL_ACTIONS = new Set([
  "transfer", "withdraw", "withdrawall", "borrow", "repay", "redeem",
  "deposit", "depositprep", "entermarkets", "exitmarkets",
  "liquidityadd", "liquidityrmv", "makeorder1", "takeorder1", "swaplog",
]);

export type SignalKind = "NEW" | "ESCALATION" | "UPDATE" | "PROMOTION";

export interface AlertSignal {
  incident: Incident;
  triggerEvent: SerializedEvent | null;
  kind: SignalKind;
  reason: string;
}

export class DetectionEngine {
  readonly state: DetectionState;
  private incidents = new Map<string, Incident>(); // key: account
  private incidentMaxBlock = new Map<string, number>();
  private recentEvents = new Map<string, SerializedEvent>(); // gs -> serialized
  private libBlock = 0;

  constructor(private config: Config, state?: DetectionState) {
    this.state =
      state ??
      new DetectionState(undefined, undefined, config.detection.windows);
  }

  setLib(libBlock: number) {
    this.libBlock = Math.max(this.libBlock, libBlock);
  }

  /** Ingest one normalized event; returns alert signals to route. */
  ingest(e: NormalizedEvent): AlertSignal[] {
    const nowMs = msOf(e);
    this.rememberEvent(e);
    this.updateStateBefore(e, nowMs);

    const hits: RuleHit[] = [];
    for (const r of RULES) {
      try {
        hits.push(...r.run({ event: e, state: this.state, config: this.config, nowMs }));
      } catch {
        /* a rule failure must never crash ingestion */
      }
    }

    const signals = this.correlate(hits, e);
    // After correlation, propagate flags for downstream rules.
    this.propagateFlags();
    return signals;
  }

  private rememberEvent(e: NormalizedEvent) {
    this.recentEvents.set(e.globalSequence.toString(), serializeEvent(e));
    if (this.recentEvents.size > 5000) {
      const first = this.recentEvents.keys().next().value;
      if (first) this.recentEvents.delete(first);
    }
  }

  private updateStateBefore(e: NormalizedEvent, nowMs: number) {
    // touch actor account
    const actor = e.authorization[0]?.actor;
    if (actor) {
      const a = this.state.account(actor, nowMs);
      a.actionCount += 1;
      if (e.asset || FINANCIAL_ACTIONS.has(e.action)) a.hasFinancialActivity = true;
    }

    // account creation (Proton uses newact; classic uses name)
    if (e.contract === "eosio" && e.action === "newaccount") {
      const d = e.data as any;
      const created = d.newact ?? d.name ?? d.account;
      if (typeof created === "string") this.state.recordCreation(created, nowMs);
    }

    // blocklist changes
    if (e.contract === "blocklist") {
      const name = (e.data as any).account_name;
      if (typeof name === "string") {
        if (e.action === "adduser") {
          this.state.blocklisted.add(name);
          this.state.blocklistAddedAtMs.set(name, nowMs);
        } else if (e.action === "removeuser") {
          this.state.blocklisted.delete(name);
        }
      }
    }

    // deposits INTO monitored protocols (legitimate credit)
    if (e.action === "transfer" && e.asset && e.to && e.from) {
      if ((e.to === "proton.swaps" || e.to === "lending.loan") && e.from !== e.to) {
        this.state.recordDeposit(e.from, e.to, tokenKey(e.asset.tokenContract, e.asset.symbol, e.asset.precision), nowMs);
      }
      // received (positive) — tag fromFlagged if source is a flagged protocol/account
      if (e.asset.rawAmount > 0n) {
        const fromFlagged =
          this.state.flaggedAccounts.has(e.from) ||
          (this.state.flaggedProtocols.has(e.from));
        const sourceProtocol =
          e.from === "proton.swaps" || e.from === "lending.loan" ? e.from : undefined;
        const rec: import("./state").ReceivedAsset = {
          tokenKey: tokenKey(e.asset.tokenContract, e.asset.symbol, e.asset.precision),
          symbol: e.asset.symbol,
          tokenContract: e.asset.tokenContract,
          rawAmount: e.asset.rawAmount,
          from: e.from,
          tMs: nowMs,
          fromFlagged,
        };
        if (sourceProtocol) rec.sourceProtocol = sourceProtocol;
        this.state.recordReceived(e.to, rec);
      }
    }

    // intermediate account creation attribution
    if (e.contract === "eosio" && e.action === "newaccount" && actor) {
      const d = e.data as any;
      const created = d.newact ?? d.name ?? d.account;
      const a = this.state.accounts.get(actor);
      if (a && typeof created === "string") a.createdIntermediateAccounts.push(created);
    }

    // record withdraw for pair / escalation / multi-asset windows (BEFORE rules)
    if (e.contract === "proton.swaps" && e.action === "withdraw" && e.asset) {
      this.state.recordWithdraw({
        account: actor ?? "unknown",
        protocol: e.contract,
        tokenKey: tokenKey(e.asset.tokenContract, e.asset.symbol, e.asset.precision),
        rawAmount: e.asset.rawAmount,
        tMs: nowMs,
        event: e,
      });
    }
  }

  private correlate(hits: RuleHit[], e: NormalizedEvent): AlertSignal[] {
    const signals: AlertSignal[] = [];
    // group attaching hits by account (skip INFORMATIONAL)
    const byAccount = new Map<string, RuleHit[]>();
    for (const h of hits) {
      if (h.severity === "INFORMATIONAL") continue;
      const arr = byAccount.get(h.account) ?? [];
      arr.push(h);
      byAccount.set(h.account, arr);
    }

    for (const [account, accountHits] of byAccount) {
      let inc = this.incidents.get(account);
      const isNew = !inc;
      const prevSeverity = inc?.severity ?? "INFORMATIONAL";
      const prevRuleIds = new Set(inc?.ruleIds ?? []);

      // Materialization gate for NEW incidents: avoid opening noisy incidents for
      // low-signal cases (e.g. a fresh account merely touching a contract).
      if (!inc) {
        const provisional = computeScore(accountHits, this.config).score;
        const hasCritical = accountHits.some((h) => h.severity === "CRITICAL");
        const hasHighNullScore = accountHits.some((h) => h.severity === "HIGH" && h.scoreKey === null);
        const materialize = provisional >= this.config.scoring.thresholds.medium || hasCritical || hasHighNullScore;
        if (!materialize) continue;
      }

      if (!inc) {
        const id = this.makeIncidentId(e.chainId, account, e.globalSequence.toString());
        inc = {
          id,
          chainId: e.chainId,
          account,
          protocol: accountHits[0]?.protocol ?? e.contract,
          severity: "INFORMATIONAL",
          score: 0,
          status: "TENTATIVE",
          createdAt: e.firstSeen,
          updatedAt: e.firstSeen,
          ruleIds: [],
          hits: [],
          scoreBreakdown: {},
          actionKeys: [],
          firstBlockNum: e.blockNum,
          firstTrxId: e.trxId,
          firstDetectionTime: e.firstSeen,
          ingestionEndpoint: e.ingestionEndpoint,
          keyEvents: [],
        };
        this.incidents.set(account, inc);
      }

      // merge hits (dedup identical ruleId+detail)
      for (const h of accountHits) {
        const dup = inc.hits.find((x) => x.ruleId === h.ruleId && x.detail === h.detail);
        if (!dup) inc.hits.push(h);
        if (!inc.ruleIds.includes(h.ruleId)) inc.ruleIds.push(h.ruleId);
        // upgrade protocol to a CRITICAL protocol if applicable
        if (h.severity === "CRITICAL" && h.protocol) inc.protocol = h.protocol;
        // attach key events referenced by evidence
        for (const seq of h.evidenceSeqs) {
          const se = this.recentEvents.get(seq);
          if (se && !inc.keyEvents.find((k) => k.globalSequence === seq)) {
            inc.keyEvents.push(se);
          }
        }
      }

      // recompute score & severity
      const { score, breakdown } = computeScore(inc.hits, this.config);
      inc.score = score;
      inc.scoreBreakdown = breakdown;
      inc.severity = severityForScore(score, this.config);
      inc.updatedAt = e.firstSeen;

      // track blocks for LIB promotion
      const maxBlk = Math.max(this.incidentMaxBlock.get(inc.id) ?? 0, e.blockNum);
      this.incidentMaxBlock.set(inc.id, maxBlk);
      inc.status = maxBlk <= this.libBlock ? "IRREVERSIBLE" : "TENTATIVE";

      // decide signal
      const sevRank = (s: string) => ["INFORMATIONAL", "MEDIUM", "HIGH", "CRITICAL"].indexOf(s);
      const newCriticalRule = accountHits.some((h) => h.severity === "CRITICAL" && !prevRuleIds.has(h.ruleId));
      if (isNew && sevRank(inc.severity) >= sevRank("HIGH")) {
        signals.push({ incident: inc, triggerEvent: serializeEvent(e), kind: "NEW", reason: `incident opened at ${inc.severity}` });
      } else if (sevRank(inc.severity) > sevRank(prevSeverity)) {
        signals.push({ incident: inc, triggerEvent: serializeEvent(e), kind: "ESCALATION", reason: `severity ${prevSeverity} -> ${inc.severity}` });
      } else if (newCriticalRule && inc.severity === "CRITICAL") {
        signals.push({ incident: inc, triggerEvent: serializeEvent(e), kind: "UPDATE", reason: `new critical rule ${accountHits.filter((h) => h.severity === "CRITICAL").map((h) => h.ruleId).join(",")}` });
      }
    }
    return signals;
  }

  private propagateFlags() {
    for (const inc of this.incidents.values()) {
      if (inc.severity === "CRITICAL") {
        this.state.markFlaggedAccount(inc.account);
        for (const h of inc.hits) {
          if (h.severity === "CRITICAL" && h.protocol) this.state.markFlaggedProtocol(h.protocol);
        }
      }
    }
  }

  /** Promote incidents to IRREVERSIBLE as LIB advances; returns promotion signals. */
  promote(libBlock: number): AlertSignal[] {
    this.setLib(libBlock);
    const out: AlertSignal[] = [];
    for (const inc of this.incidents.values()) {
      const maxBlk = this.incidentMaxBlock.get(inc.id) ?? inc.firstBlockNum;
      if (inc.status === "TENTATIVE" && maxBlk <= this.libBlock && inc.severity !== "INFORMATIONAL") {
        inc.status = "IRREVERSIBLE";
        out.push({ incident: inc, triggerEvent: null, kind: "PROMOTION", reason: `LIB ${this.libBlock} >= incident max block ${maxBlk}` });
      }
    }
    return out;
  }

  private makeIncidentId(chainId: string, account: string, firstSeq: string): string {
    return "INC-" + sha256Hex(`${chainId}|${account}|${firstSeq}`).slice(0, 16);
  }

  listIncidents(): Incident[] {
    return [...this.incidents.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  }
  getIncident(id: string): Incident | undefined {
    return [...this.incidents.values()].find((i) => i.id === id);
  }
  getIncidentByAccount(account: string): Incident | undefined {
    return this.incidents.get(account);
  }
}
