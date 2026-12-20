/** Exponential backoff with full jitter. Deterministic when a rng is injected. */
export interface BackoffOpts {
  baseMs: number;
  maxMs: number;
  factor?: number;
  /** injectable RNG in [0,1) for deterministic tests */
  rng?: () => number;
}

export class Backoff {
  private attempt = 0;
  private readonly factor: number;
  private readonly rng: () => number;
  constructor(private opts: BackoffOpts) {
    this.factor = opts.factor ?? 2;
    this.rng = opts.rng ?? Math.random;
  }
  reset() {
    this.attempt = 0;
  }
  /** Next delay in ms using full jitter: random in [0, min(max, base*factor^attempt)]. */
  next(): number {
    const ceil = Math.min(this.opts.maxMs, this.opts.baseMs * Math.pow(this.factor, this.attempt));
    this.attempt += 1;
    return Math.floor(this.rng() * ceil);
  }
  get attempts(): number {
    return this.attempt;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
