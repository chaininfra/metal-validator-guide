import type { NormalizedEvent } from "../types/events";
import type { RuleHit } from "../types/incidents";
import type { Config } from "../config";
import type { DetectionState } from "./state";

export interface RuleContext {
  event: NormalizedEvent;
  state: DetectionState;
  config: Config;
  nowMs: number;
}

export type Rule = (ctx: RuleContext) => RuleHit[];

export interface NamedRule {
  id: string;
  run: Rule;
}
