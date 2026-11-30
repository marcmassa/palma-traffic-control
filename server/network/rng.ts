/** Default seed when the caller does not pass one (R15). */
export const DEFAULT_SEED = 0x5eed2026;

/** Seeded PRNG (mulberry32). The whole state is one uint32, so it clones trivially (R15, R16). */
export class SeededRng {
  private state: number;

  constructor(seed: number = DEFAULT_SEED) {
    this.state = seed >>> 0;
  }

  /** Uniform number in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  getState(): number {
    return this.state;
  }

  setState(state: number): void {
    this.state = state >>> 0;
  }

  clone(): SeededRng {
    const copy = new SeededRng(0);
    copy.setState(this.state);
    return copy;
  }
}

/** Demand wave around 1 (±amplitude), mean 1, replacing the MVP's `Math.sin(tick)`. */
export function demandWave(rng: SeededRng, amplitude = 0.06): number {
  return 1 + amplitude * (2 * rng.next() - 1);
}
