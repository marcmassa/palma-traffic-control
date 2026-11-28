/**
 * Online invariant detectors of the stress harness (FEAT-007 R2–R5). Each one
 * consumes one sample per simulated tick and reports the first failure; they
 * keep only the state they need, so a 2 h run stays cheap.
 */

/** Conservation tolerance per tick, in vehicles (R2). */
export const STRESS_CONSERVATION_TOLERANCE = 1e-6;
/** A queue above storage must keep growing this long to count as unbounded (R3). */
export const UNBOUNDED_WINDOW_SEC = 30 * 60;
/** Zero network throughput this long with vehicles inside is a gridlock (R5). */
export const GRIDLOCK_ZERO_SEC = 5 * 60;
/** A gridlock must clear within this time after demand returns to 1× (R5). */
export const GRIDLOCK_RECOVERY_SEC = 15 * 60;

export type FailureKind = 'lost' | 'unbounded' | 'starvation' | 'gridlock';

export interface StressFailure {
  kind: FailureKind;
  /** Simulated second of the failing tick. */
  at: number;
  /** Link or phase id, when the failure belongs to one. */
  id?: string;
  detail: string;
}

/** R2: `entered = inNetwork + exited` on every tick, and per-step balance. */
export class ConservationDetector {
  private prev?: { entered: number; exited: number; inNetwork: number };

  constructor(private readonly tolerance = STRESS_CONSERVATION_TOLERANCE) {}

  check(t: number, totals: { entered: number; exited: number; inNetwork: number }): StressFailure | null {
    const drift = totals.entered - totals.inNetwork - totals.exited;
    let stepDrift = 0;
    if (this.prev) {
      stepDrift =
        totals.entered - this.prev.entered - (totals.exited - this.prev.exited) - (totals.inNetwork - this.prev.inNetwork);
    }
    this.prev = { entered: totals.entered, exited: totals.exited, inNetwork: totals.inNetwork };
    if (!(Math.abs(drift) <= this.tolerance) || !(Math.abs(stepDrift) <= this.tolerance)) {
      return {
        kind: 'lost',
        at: t,
        detail: `conservation drift ${drift} (step ${stepDrift}) at tick ${t}`,
      };
    }
    return null;
  }
}

export interface QueueSample {
  id: string;
  /** Vehicles on the link (or in the queue). */
  queue: number;
  /** Storage capacity of the link, in vehicles. */
  storage: number;
}

/**
 * R3: a queue that stays above its storage and is still larger than it was
 * `windowSec` ago (with no break below storage in between) is unbounded.
 */
export class UnboundedGrowthDetector {
  /** Per id: samples since the queue went above storage, trimmed to the window. */
  private runs = new Map<string, Array<{ t: number; queue: number }>>();

  constructor(private readonly windowSec = UNBOUNDED_WINDOW_SEC) {}

  check(t: number, samples: Iterable<QueueSample>): StressFailure | null {
    for (const s of samples) {
      if (!(s.queue > s.storage)) {
        this.runs.delete(s.id);
        continue;
      }
      let run = this.runs.get(s.id);
      if (!run) {
        run = [];
        this.runs.set(s.id, run);
      }
      run.push({ t, queue: s.queue });
      // Keep exactly one sample at or before t − window as the comparison point.
      while (run.length > 1 && run[1].t <= t - this.windowSec) run.shift();
      const first = run[0];
      if (first.t <= t - this.windowSec && s.queue > first.queue) {
        return {
          kind: 'unbounded',
          at: t,
          id: s.id,
          detail: `${s.id}: ${s.queue.toFixed(1)} veh above storage ${s.storage.toFixed(1)}, growing for ${t - first.t} s`,
        };
      }
    }
    return null;
  }
}

export interface PhaseSample {
  id: string;
  /** Vehicles waiting at the stop line. */
  demand: boolean;
  /** True while the phase shows GREEN. */
  green: boolean;
  /** Max red wait + max green + clearance for this phase, in seconds (R4). */
  boundSec: number;
}

/** R4: a phase with demand must get green within its bound. */
export class StarvationDetector {
  private redSince = new Map<string, number>();
  /** Longest red wait with demand seen so far, in seconds. */
  worstRedWaitSec = 0;

  check(t: number, samples: Iterable<PhaseSample>): StressFailure | null {
    let failure: StressFailure | null = null;
    for (const s of samples) {
      if (s.green || !s.demand) {
        this.redSince.delete(s.id);
        continue;
      }
      let since = this.redSince.get(s.id);
      if (since === undefined) {
        // The wait started during the previous tick.
        since = t - 1;
        this.redSince.set(s.id, since);
      }
      const waited = t - since;
      if (waited > this.worstRedWaitSec) this.worstRedWaitSec = waited;
      if (!failure && waited > s.boundSec) {
        failure = {
          kind: 'starvation',
          at: t,
          id: s.id,
          detail: `${s.id} waited ${waited} s with demand (bound ${s.boundSec} s)`,
        };
      }
    }
    return failure;
  }
}

/**
 * R5: zero throughput for `zeroSec` with vehicles in the network starts a
 * gridlock; it fails when it has not cleared `recoverySec` after demand
 * returned to 1× (or when the run ends gridlocked).
 */
export class GridlockDetector {
  private zeroSince?: number;
  private gridlockSince?: number;
  private normalAt?: number;

  constructor(
    private readonly zeroSec = GRIDLOCK_ZERO_SEC,
    private readonly recoverySec = GRIDLOCK_RECOVERY_SEC
  ) {}

  /** The harness calls this when demand returns to 1× (start of the recovery tail). */
  markDemandNormal(t: number): void {
    this.normalAt ??= t;
  }

  get gridlocked(): boolean {
    return this.gridlockSince !== undefined;
  }

  check(t: number, exitedThisTick: number, inNetwork: number): StressFailure | null {
    if (exitedThisTick > 1e-9 || inNetwork <= 1e-9) {
      this.zeroSince = undefined;
      this.gridlockSince = undefined;
      return null;
    }
    // The zero window started during the previous tick.
    this.zeroSince ??= t - 1;
    if (this.gridlockSince === undefined && t - this.zeroSince >= this.zeroSec) this.gridlockSince = this.zeroSince;
    if (this.gridlockSince !== undefined && this.normalAt !== undefined) {
      const clock = Math.max(this.normalAt, this.gridlockSince + this.zeroSec);
      if (t - clock >= this.recoverySec) {
        return {
          kind: 'gridlock',
          at: t,
          detail: `zero throughput since ${this.gridlockSince} s, no recovery ${this.recoverySec} s after demand returned to 1×`,
        };
      }
    }
    return null;
  }

  /** End of run: a gridlock still in place is a failure. */
  finish(t: number): StressFailure | null {
    if (this.gridlockSince === undefined) return null;
    return { kind: 'gridlock', at: t, detail: `run ended gridlocked (zero throughput since ${this.gridlockSince} s)` };
  }
}

export interface MonitorSample {
  t: number;
  totals: { entered: number; exited: number; inNetwork: number };
  links: Iterable<QueueSample>;
  phases: Iterable<PhaseSample>;
}

/** All four detectors together; keeps the first failure. */
export class StressMonitor {
  readonly conservation = new ConservationDetector();
  readonly unbounded: UnboundedGrowthDetector;
  readonly starvation = new StarvationDetector();
  readonly gridlock: GridlockDetector;
  failure: StressFailure | null = null;
  private lastExited?: number;

  constructor(opts: { unboundedWindowSec?: number; gridlockZeroSec?: number; gridlockRecoverySec?: number } = {}) {
    this.unbounded = new UnboundedGrowthDetector(opts.unboundedWindowSec);
    this.gridlock = new GridlockDetector(opts.gridlockZeroSec, opts.gridlockRecoverySec);
  }

  check(sample: MonitorSample): StressFailure | null {
    const exitedThisTick = this.lastExited === undefined ? 1 : sample.totals.exited - this.lastExited;
    this.lastExited = sample.totals.exited;
    const failure =
      this.conservation.check(sample.t, sample.totals) ??
      this.unbounded.check(sample.t, sample.links) ??
      this.starvation.check(sample.t, sample.phases) ??
      this.gridlock.check(sample.t, exitedThisTick, sample.totals.inNetwork);
    if (failure && !this.failure) this.failure = failure;
    return failure;
  }

  finish(t: number): StressFailure | null {
    const failure = this.gridlock.finish(t);
    if (failure && !this.failure) this.failure = failure;
    return this.failure;
  }
}
