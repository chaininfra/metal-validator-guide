/**
 * Trace-based actor attribution.
 *
 * Given a transaction's action traces and a target action ordinal, derive WHO initiated
 * the transaction (from the root action's declared authorization + trace ancestry) and how
 * the target action relates to it. Antelope semantics we respect:
 *
 *  - Authorization declares the permission used for execution — it is NOT proof of a
 *    cryptographic signer. We never call an authorizer "the signer".
 *  - A token transfer's `from` is NOT necessarily the initiator; an inline transfer emitted
 *    by a contract represents normal contract execution.
 *  - Deferred / scheduled / system / multi-authorizer transactions do not have a single
 *    obvious human initiator — those are reported explicitly, never guessed.
 *  - We never infer a human attacker from an account name, and never label an account
 *    malicious for a single suspicious transaction.
 */

export interface TraceAction {
  actionOrdinal: number;
  creatorActionOrdinal: number;
  account: string; // contract
  name: string;    // action
  receiver: string;
  authorization: { actor: string; permission: string }[];
}

export type AttributionMethod =
  | "direct root authorization"
  | "multi-authorizer root action"
  | "contract-generated inline action"
  | "deferred/system execution"
  | "unresolved";

export type TransferOrigin = "root" | "user-authorized-inline" | "contract-generated-inline" | "unknown";

export interface Attribution {
  /** "actor@permission" only when confidently derived from a single root authorizer; else null. */
  initiator: string | null;
  method: AttributionMethod;
  confidence: number; // 0..1
  rootContract: string | null;
  rootAction: string | null;
  rootAuthorizations: string[]; // distinct "actor@permission"
  inlinePath: number[];         // ordinals root..target
  executingReceiver: string | null;
  transferFrom: string | null;
  transferTo: string | null;
  transferAuthorizer: string | null; // target action's declared authorizer(s)
  transferOrigin: TransferOrigin;
  ambiguityReason: string | null;
}

function authStr(a: { actor: string; permission: string }): string {
  return `${a.actor}@${a.permission}`;
}
function distinctAuthorizers(auths: { actor: string; permission: string }[]): string[] {
  return [...new Set(auths.map(authStr))];
}
function distinctActors(auths: { actor: string; permission: string }[]): string[] {
  return [...new Set(auths.map((a) => a.actor))];
}

/**
 * Attribute `targetOrdinal` within `trace`. `transferFrom`/`transferTo` are the decoded
 * token transfer parties (optional; used only for display, never for initiator inference).
 */
export function attributeAction(
  trace: TraceAction[],
  targetOrdinal: number,
  transfer?: { from?: string | null; to?: string | null },
): Attribution {
  const byOrdinal = new Map<number, TraceAction>();
  for (const a of trace) byOrdinal.set(a.actionOrdinal, a);

  const base: Attribution = {
    initiator: null, method: "unresolved", confidence: 0,
    rootContract: null, rootAction: null, rootAuthorizations: [], inlinePath: [],
    executingReceiver: null, transferFrom: transfer?.from ?? null, transferTo: transfer?.to ?? null,
    transferAuthorizer: null, transferOrigin: "unknown", ambiguityReason: null,
  };

  const target = byOrdinal.get(targetOrdinal);
  if (!target) {
    return { ...base, ambiguityReason: "target action not present in provided trace" };
  }
  base.executingReceiver = target.receiver;
  base.transferAuthorizer = distinctAuthorizers(target.authorization).join(", ") || null;

  // Walk creator ancestry from target up to the root (creatorActionOrdinal === 0).
  const path: number[] = [target.actionOrdinal];
  let cur: TraceAction | undefined = target;
  const seen = new Set<number>([target.actionOrdinal]);
  while (cur && cur.creatorActionOrdinal !== 0) {
    const parent = byOrdinal.get(cur.creatorActionOrdinal);
    if (!parent || seen.has(parent.actionOrdinal)) { cur = undefined; break; } // broken/cyclic chain
    path.push(parent.actionOrdinal);
    seen.add(parent.actionOrdinal);
    cur = parent;
  }
  const root = cur && cur.creatorActionOrdinal === 0 ? cur : undefined;
  if (!root) {
    return { ...base, inlinePath: path.reverse(), ambiguityReason: "root action (creator=0) not resolvable from provided trace" };
  }
  base.inlinePath = path.reverse(); // root..target
  base.rootContract = root.account;
  base.rootAction = root.name;
  base.rootAuthorizations = distinctAuthorizers(root.authorization);

  // Nature of the TARGET action relative to the initiator.
  const targetActors = distinctActors(target.authorization);
  const rootActors = distinctActors(root.authorization);
  if (target.actionOrdinal === root.actionOrdinal) base.transferOrigin = "root";
  else if (targetActors.length === 1 && rootActors.includes(targetActors[0]!)) base.transferOrigin = "user-authorized-inline";
  else base.transferOrigin = "contract-generated-inline";

  // Initiator derivation from ROOT authorization only.
  if (root.authorization.length === 0) {
    return { ...base, method: "deferred/system execution", confidence: 0.3,
      ambiguityReason: "root action carries no authorization (deferred/scheduled/system) — no human initiator" };
  }
  if (rootActors.length > 1) {
    return { ...base, method: "multi-authorizer root action", confidence: 0.5, initiator: null,
      ambiguityReason: `root action has multiple authorizers (${base.rootAuthorizations.join(", ")}); no single initiator` };
  }
  // Single distinct root authorizer → confident initiator.
  return {
    ...base,
    method: base.transferOrigin === "contract-generated-inline" ? "contract-generated inline action" : "direct root authorization",
    initiator: base.rootAuthorizations[0] ?? null,
    confidence: base.transferOrigin === "contract-generated-inline" ? 0.85 : 0.9,
    ambiguityReason: null,
  };
}

/** Display string for the Initiator line: the resolved initiator, or an explicit unresolved reason. */
export function initiatorDisplay(a: Attribution): string {
  if (a.initiator) return a.initiator;
  if (a.method === "multi-authorizer root action") return `unresolved (multiple root authorizers: ${a.rootAuthorizations.join(", ")})`;
  if (a.method === "deferred/system execution") return "unresolved (deferred/system execution)";
  return "unresolved";
}
