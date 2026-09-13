import type { NamedRule } from "../rule";
import { xpr001 } from "./xpr001";
import { xpr002 } from "./xpr002";
import { xpr003 } from "./xpr003";
import { xpr005 } from "./xpr005";
import { xpr006 } from "./xpr006";
import { xpr007 } from "./xpr007";
import { xpr008 } from "./xpr008";
import { xpr009 } from "./xpr009";
import { xpr010 } from "./xpr010";
import { xpr011 } from "./xpr011";

/**
 * Rule registry. XPR-004 is implemented separately in the invariant engine
 * (src/invariant/engine.ts) because it operates on periodic state snapshots
 * rather than the per-action stream.
 */
export const RULES: NamedRule[] = [
  { id: "XPR-001", run: xpr001 },
  { id: "XPR-002", run: xpr002 },
  { id: "XPR-003", run: xpr003 },
  { id: "XPR-005", run: xpr005 },
  { id: "XPR-006", run: xpr006 },
  { id: "XPR-007", run: xpr007 },
  { id: "XPR-008", run: xpr008 },
  { id: "XPR-009", run: xpr009 },
  { id: "XPR-010", run: xpr010 },
  { id: "XPR-011", run: xpr011 },
];
