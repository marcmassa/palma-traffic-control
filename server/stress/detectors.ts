/**
 * Online invariant detectors of the stress harness (FEAT-007 R2–R5, FEAT-011
 * R1–R4). Each one consumes one sample per simulated tick (growth detectors: per
 * simulated minute) and returns the first failure of that call; an optional `all`
 * array receives every failure of the call (FEAT-011 R9). They keep only the
 * state they need, so a 2 h run stays cheap.
 */

/** Conservation tolerance per tick, in vehicles (R2). */
export const STRESS_CONSERVATION_TOLERANCE = 1e-6;
/** A queue above storage must keep growing this long to count as unbounded (R3). */
export const UNBOUNDED_WINDOW_SEC = 30 * 60;
/** Zero network throughput this long with vehicles inside is a gridlock (R5). */
export const GRIDLOCK_ZERO_SEC = 5 * 60;
/** A gridlock must clear within this time after demand returns to 1× (R5). */
export const GRIDLOCK_RECOVERY_SEC = 15 * 60;

/** FEAT-011: growth window in per-minute samples (R1, R2): 30 one-minute intervals. */
export const GROWTH_WINDOW_MIN = 30;
/**
 * FEAT-011 R1, R2 (amendment 2026-11-29 (b)): "keeps growing" needs a least-squares slope over the
 * window above this, in vehicles per minute, so a queue that filled and stays flat is not growth.
 */
export const GROWTH_MIN_SLOPE_VEH_PER_MIN = 0.5;
/** FEAT-011 R1: an entry queue counts only while it holds more than this much of its origin's demand. */
export const ENTRY_FLOOR_SEC = 5 * 60;
/** FEAT-011 R2: a stop-line queue counts only while it holds more than this share of its approach storage. */
export const PHASE_FLOOR_SHARE = 0.8;
/** FEAT-011 R3: zero discharge this long with queued vehicles is a node gridlock. */
export const NODE_ZERO_SEC = 5 * 60;
/** FEAT-011 R4: district discharge below `DISTRICT_LOW_SHARE` of its baseline this long is a district gridlock. */
export const DISTRICT_LOW_SEC = 10 * 60;
export const DISTRICT_LOW_SHARE = 0.1;
/** FEAT-011 R4: a district gridlock clears when its discharge is back above this share of its baseline. */
export const DISTRICT_RECOVER_SHARE = 0.5;

export type FailureKind =
  | 'lost'
  | 'unbounded'
  | 'unbounded-entry'
  | 'starvation'
  | 'gridlock'
  | 'gridlock-node'
  | 'gridlock-district';

export interface StressFailure {
  kind: FailureKind;
  /** Simulated second of the failing tick. */
  at: number;
  /** Link, phase, origin, node or district id, when the failure belongs to one. */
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

  check(t: number, samples: Iterable<QueueSample>, all?: StressFailure[]): StressFailure | null {
    let failure: StressFailure | null = null;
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
        const f: StressFailure = {
          kind: 'unbounded',
          at: t,
          id: s.id,
          detail: `${s.id}: ${s.queue.toFixed(1)} veh above storage ${s.storage.toFixed(1)}, growing for ${t - first.t} s`,
        };
        failure ??= f;
        if (!all) break;
        all.push(f);
      }
    }
    return failure;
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

  check(t: number, samples: Iterable<PhaseSample>, all?: StressFailure[]): StressFailure | null {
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
      if ((all || !failure) && waited > s.boundSec) {
        const f: StressFailure = {
          kind: 'starvation',
          at: t,
          id: s.id,
          detail: `${s.id} waited ${waited} s with demand (bound ${s.boundSec} s)`,
        };
        failure ??= f;
        all?.push(f);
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

// ── FEAT-011: detectors that can fail on the reference network ──

/**
 * Per-minute samples of one queue over the growth window (design: `GrowthWindow`).
 * "Keeps growing" = a full window of `intervals + 1` samples (30 one-minute
 * intervals), a least-squares slope above `minSlope` units per sample (R1, R2: 0.5 veh/min) and
 * last sample ≥ first sample.
 */
export class GrowthWindow {
  private samples: number[] = [];

  constructor(
    private readonly intervals = GROWTH_WINDOW_MIN,
    private readonly minSlope = GROWTH_MIN_SLOPE_VEH_PER_MIN
  ) {}

  push(minuteSample: number): void {
    this.samples.push(minuteSample);
    if (this.samples.length > this.intervals + 1) this.samples.shift();
  }

  reset(): void {
    this.samples.length = 0;
  }

  get size(): number {
    return this.samples.length;
  }

  /** Least-squares slope in units per sample (0 with fewer than two samples). */
  slope(): number {
    const n = this.samples.length;
    if (n < 2) return 0;
    const meanX = (n - 1) / 2;
    let meanY = 0;
    for (const y of this.samples) meanY += y;
    meanY /= n;
    let num = 0;
    let den = 0;
    for (let x = 0; x < n; x++) {
      num += (x - meanX) * (this.samples[x] - meanY);
      den += (x - meanX) ** 2;
    }
    return num / den;
  }

  growing(): boolean {
    const n = this.samples.length;
    return n === this.intervals + 1 && this.samples[n - 1] >= this.samples[0] && this.slope() > this.minSlope;
  }
}

/** One queue sampled once per simulated minute, with the level above which it counts (R1, R2). */
export interface GrowthSample {
  id: string;
  queue: number;
  /** R1: 5 min of the origin's demand; R2: 80 % of the storage of the phase's approach. */
  floor: number;
}

/**
 * R1 (kind `unbounded-entry`, origin entry queues) and R2 (kind `unbounded`,
 * stop-line queues of phases, entry backlog excluded): fails when a queue stays above its floor for a whole growth
 * window and keeps growing (slope > 0.5 veh/min, last ≥ first). Dropping to the floor or below restarts the window.
 */
export class QueueGrowthDetector {
  private windows = new Map<string, GrowthWindow>();
  /** Largest queue seen, for the report (R7). */
  worst: { id: string; veh: number } | null = null;

  constructor(
    readonly kind: 'unbounded' | 'unbounded-entry',
    private readonly intervals = GROWTH_WINDOW_MIN
  ) {}

  /** Restarts every window (the harness changed the demand regime, so the floors changed). */
  reset(): void {
    this.windows.clear();
  }

  sample(t: number, samples: Iterable<GrowthSample>, all?: StressFailure[]): StressFailure | null {
    let failure: StressFailure | null = null;
    for (const s of samples) {
      if (!this.worst || s.queue > this.worst.veh) this.worst = { id: s.id, veh: s.queue };
      if (!(s.queue > s.floor)) {
        this.windows.delete(s.id);
        continue;
      }
      let window = this.windows.get(s.id);
      if (!window) {
        window = new GrowthWindow(this.intervals);
        this.windows.set(s.id, window);
      }
      window.push(s.queue);
      if ((all || !failure) && window.growing()) {
        const what = this.kind === 'unbounded-entry' ? 'entry queue of origin' : 'stop-line queue of phase';
        const f: StressFailure = {
          kind: this.kind,
          at: t,
          id: s.id,
          detail:
            `${what} ${s.id}: ${s.queue.toFixed(1)} veh above ${s.floor.toFixed(1)}, growing ` +
            `${window.slope().toFixed(2)} veh/min for ${this.intervals} min`,
        };
        failure ??= f;
        all?.push(f);
      }
    }
    return failure;
  }
}

/** A node's discharge this tick and its stop-line queue (R3). */
export interface NodeSample {
  id: string;
  discharged: number;
  /** Largest phase queue of the node, in vehicles. */
  queued: number;
}

/** Vehicles a phase queue must hold to count as "holds vehicles" (same threshold as FEAT-007 demand). */
const HOLDS_VEHICLES = 0.5;

/**
 * R3 (design: `NodeGridlockTracker`, one per node): zero discharge for
 * `zeroSec` while a phase queue holds vehicles locks the node; it fails when the
 * node has not discharged again `recoverySec` after demand returned to 1× (or
 * when the run ends locked).
 */
export class NodeGridlockDetector {
  private zeroSince = new Map<string, number>();
  private lockedSince = new Map<string, number>();
  private normalAt?: number;

  constructor(
    private readonly zeroSec = NODE_ZERO_SEC,
    private readonly recoverySec = GRIDLOCK_RECOVERY_SEC
  ) {}

  markDemandNormal(t: number): void {
    this.normalAt ??= t;
  }

  /** Ids of the nodes currently locked. */
  get locked(): string[] {
    return [...this.lockedSince.keys()];
  }

  check(t: number, samples: Iterable<NodeSample>, all?: StressFailure[]): StressFailure | null {
    let failure: StressFailure | null = null;
    for (const s of samples) {
      if (s.discharged > 1e-9 || !(s.queued > HOLDS_VEHICLES)) {
        this.zeroSince.delete(s.id);
        this.lockedSince.delete(s.id);
        continue;
      }
      let since = this.zeroSince.get(s.id);
      if (since === undefined) {
        // The zero window started during the previous tick.
        since = t - 1;
        this.zeroSince.set(s.id, since);
      }
      let locked = this.lockedSince.get(s.id);
      if (locked === undefined && t - since >= this.zeroSec) {
        locked = since;
        this.lockedSince.set(s.id, locked);
      }
      if ((all || !failure) && locked !== undefined && this.normalAt !== undefined) {
        const clock = Math.max(this.normalAt, locked + this.zeroSec);
        if (t - clock >= this.recoverySec) {
          const f: StressFailure = {
            kind: 'gridlock-node',
            at: t,
            id: s.id,
            detail: `node ${s.id}: zero discharge since ${locked} s with ${s.queued.toFixed(1)} veh queued, no discharge ${this.recoverySec} s after demand returned to 1×`,
          };
          failure ??= f;
          all?.push(f);
        }
      }
    }
    return failure;
  }

  finish(t: number, all?: StressFailure[]): StressFailure | null {
    let failure: StressFailure | null = null;
    for (const [id, since] of this.lockedSince) {
      const f: StressFailure = { kind: 'gridlock-node', at: t, id, detail: `run ended with node ${id} gridlocked (zero discharge since ${since} s)` };
      failure ??= f;
      if (!all) break;
      all.push(f);
    }
    return failure;
  }
}

/** Recovery of one district after demand returned to 1× (R7). */
export interface DistrictRecovery {
  id: string;
  /** Seconds after demand returned to 1× until a full minute above 50 % of baseline; null = not recovered. */
  recoverySec: number | null;
  /** Lowest per-minute discharge seen, as % of the 1× baseline. */
  minSharePct: number;
}

interface DistrictState {
  lowSince?: number;
  lockedSince?: number;
  minShare: number;
  recoveredAt?: number;
}

/**
 * R4 (design: `DistrictTracker`): per-minute discharge of each district against
 * its 1× baseline (vehicles per minute). Below 10 % for 10 min locks the
 * district; it clears above 50 %, and fails when still locked 15 min after
 * demand returned to 1× (or when the run ends locked). Districts with baseline 0
 * are skipped (the runner reports them as warnings).
 */
export class DistrictGridlockDetector {
  private bucket = new Map<string, number>();
  private bucketTicks = 0;
  private states = new Map<string, DistrictState>();
  private normalAt?: number;

  constructor(
    private readonly baselinePerMin: ReadonlyMap<string, number>,
    private readonly lowSec = DISTRICT_LOW_SEC,
    private readonly recoverySec = GRIDLOCK_RECOVERY_SEC
  ) {
    for (const [id, base] of baselinePerMin) if (base > 0) this.states.set(id, { minShare: Number.POSITIVE_INFINITY });
  }

  markDemandNormal(t: number): void {
    this.normalAt ??= t;
  }

  get recoveryMeasured(): boolean {
    return this.normalAt !== undefined;
  }

  /** Feeds one tick of discharge per district; evaluates on every full simulated minute. */
  check(t: number, dischargeByDistrict: ReadonlyMap<string, number>, all?: StressFailure[]): StressFailure | null {
    for (const [id, v] of dischargeByDistrict) this.bucket.set(id, (this.bucket.get(id) ?? 0) + v);
    this.bucketTicks++;
    if (t % 60 !== 0) return null;
    const minutes = this.bucketTicks / 60;
    let failure: StressFailure | null = null;
    for (const [id, state] of this.states) {
      const base = this.baselinePerMin.get(id) as number;
      const share = (this.bucket.get(id) ?? 0) / minutes / base;
      if (share < state.minShare) state.minShare = share;
      if (this.normalAt !== undefined && state.recoveredAt === undefined && share >= DISTRICT_RECOVER_SHARE) {
        state.recoveredAt = t;
      }
      if (state.lockedSince !== undefined) {
        if (share > DISTRICT_RECOVER_SHARE) {
          state.lockedSince = undefined;
          state.lowSince = undefined;
          continue;
        }
        if ((all || !failure) && this.normalAt !== undefined) {
          const clock = Math.max(this.normalAt, state.lockedSince + this.lowSec);
          if (t - clock >= this.recoverySec) {
            const f: StressFailure = {
              kind: 'gridlock-district',
              at: t,
              id,
              detail: `district ${id}: discharge ${(share * 100).toFixed(1)} % of its 1× baseline since ${state.lockedSince} s, not above ${DISTRICT_RECOVER_SHARE * 100} % ${this.recoverySec} s after demand returned to 1×`,
            };
            failure ??= f;
            all?.push(f);
          }
        }
        continue;
      }
      if (share < DISTRICT_LOW_SHARE) {
        state.lowSince ??= t - 60;
        if (t - state.lowSince >= this.lowSec) state.lockedSince = state.lowSince;
      } else {
        state.lowSince = undefined;
      }
    }
    this.bucket.clear();
    this.bucketTicks = 0;
    return failure;
  }

  finish(t: number, all?: StressFailure[]): StressFailure | null {
    let failure: StressFailure | null = null;
    for (const [id, state] of this.states) {
      if (state.lockedSince === undefined) continue;
      const f: StressFailure = { kind: 'gridlock-district', at: t, id, detail: `run ended with district ${id} gridlocked (since ${state.lockedSince} s)` };
      failure ??= f;
      if (!all) break;
      all.push(f);
    }
    return failure;
  }

  /** Recovery of every district (R7). */
  recoveries(): DistrictRecovery[] {
    return [...this.states].map(([id, s]) => ({
      id,
      recoverySec: this.normalAt !== undefined && s.recoveredAt !== undefined ? s.recoveredAt - this.normalAt : null,
      minSharePct: Number.isFinite(s.minShare) ? Math.round(s.minShare * 1000) / 10 : 100,
    }));
  }

  /**
   * The slowest-recovering district (R7): longest time back above 50 % (never
   * recovered first), ties broken by the lowest discharge share. Without a
   * recovery tail, the district with the lowest share.
   */
  slowest(): DistrictRecovery | null {
    const all = this.recoveries();
    if (all.length === 0) return null;
    const rank = (r: DistrictRecovery) => (r.recoverySec === null ? Number.POSITIVE_INFINITY : r.recoverySec);
    all.sort((a, b) =>
      this.recoveryMeasured
        ? rank(b) - rank(a) || a.minSharePct - b.minSharePct || a.id.localeCompare(b.id)
        : a.minSharePct - b.minSharePct || a.id.localeCompare(b.id)
    );
    return all[0];
  }
}

export interface MonitorSample {
  t: number;
  totals: { entered: number; exited: number; inNetwork: number };
  links: Iterable<QueueSample>;
  phases: Iterable<PhaseSample>;
  /** FEAT-011 R1: origin entry queues, passed once per simulated minute. */
  entries?: Iterable<GrowthSample>;
  /** FEAT-011 R2: stop-line queues of phases, passed once per simulated minute. */
  phaseQueues?: Iterable<GrowthSample>;
  /** FEAT-011 R3: per-node discharge of this tick. */
  nodes?: Iterable<NodeSample>;
  /** FEAT-011 R4: per-district discharge of this tick. */
  districts?: ReadonlyMap<string, number>;
}

export interface MonitorOptions {
  unboundedWindowSec?: number;
  gridlockZeroSec?: number;
  gridlockRecoverySec?: number;
  /** FEAT-011 R4: 1× district baselines in vehicles per minute. */
  districtBaselines?: ReadonlyMap<string, number>;
}

/**
 * Every detector together. `failure` is the first failure of the run; `failures`
 * keeps, in order, the first failure of every (detector, element) pair, so a run
 * evaluated to the end reports every detector failure with its element and time
 * (FEAT-011 R9). The same element failing again later is not repeated.
 */
export class StressMonitor {
  readonly conservation = new ConservationDetector();
  readonly unbounded: UnboundedGrowthDetector;
  readonly starvation = new StarvationDetector();
  readonly gridlock: GridlockDetector;
  readonly entryGrowth = new QueueGrowthDetector('unbounded-entry');
  readonly phaseGrowth = new QueueGrowthDetector('unbounded');
  readonly nodeGridlock: NodeGridlockDetector;
  readonly districtGridlock: DistrictGridlockDetector;
  failure: StressFailure | null = null;
  readonly failures: StressFailure[] = [];
  private failed = new Set<string>();
  private lastExited?: number;
  /** Scratch buffer: every failure of the current call of one detector. */
  private scratch: StressFailure[] = [];

  constructor(opts: MonitorOptions = {}) {
    this.unbounded = new UnboundedGrowthDetector(opts.unboundedWindowSec);
    this.gridlock = new GridlockDetector(opts.gridlockZeroSec, opts.gridlockRecoverySec);
    this.nodeGridlock = new NodeGridlockDetector(undefined, opts.gridlockRecoverySec);
    this.districtGridlock = new DistrictGridlockDetector(opts.districtBaselines ?? new Map(), undefined, opts.gridlockRecoverySec);
  }

  /**
   * The harness calls this when demand returns to 1× (start of the recovery
   * tail). Growth windows restart: "keeps growing for 30 min" is judged under one
   * demand regime, and R1's floor (5 min of demand) changes with it.
   */
  markDemandNormal(t: number): void {
    this.entryGrowth.reset();
    this.phaseGrowth.reset();
    this.gridlock.markDemandNormal(t);
    this.nodeGridlock.markDemandNormal(t);
    this.districtGridlock.markDemandNormal(t);
  }

  /** Records the new (detector, element) failures and empties the list. */
  private record(detector: string, failures: StressFailure[]): void {
    for (const f of failures) {
      const key = `${detector}|${f.id ?? ''}`;
      if (this.failed.has(key)) continue;
      this.failed.add(key);
      this.failures.push(f);
      this.failure ??= f;
    }
    failures.length = 0;
  }

  /** Wraps a single-failure result as a list for `record`. */
  private one(failure: StressFailure | null): StressFailure[] {
    if (failure) this.scratch.push(failure);
    return this.scratch;
  }

  check(sample: MonitorSample): StressFailure | null {
    const exitedThisTick = this.lastExited === undefined ? 1 : sample.totals.exited - this.lastExited;
    this.lastExited = sample.totals.exited;
    const t = sample.t;
    const all = this.scratch;
    const before = this.failures.length;
    this.record('conservation', this.one(this.conservation.check(t, sample.totals)));
    this.unbounded.check(t, sample.links, all);
    this.record('unbounded', all);
    this.starvation.check(t, sample.phases, all);
    this.record('starvation', all);
    this.record('gridlock', this.one(this.gridlock.check(t, exitedThisTick, sample.totals.inNetwork)));
    if (sample.entries) {
      this.entryGrowth.sample(t, sample.entries, all);
      this.record('entry', all);
    }
    if (sample.phaseQueues) {
      this.phaseGrowth.sample(t, sample.phaseQueues, all);
      this.record('phase', all);
    }
    if (sample.nodes) {
      this.nodeGridlock.check(t, sample.nodes, all);
      this.record('node', all);
    }
    if (sample.districts) {
      this.districtGridlock.check(t, sample.districts, all);
      this.record('district', all);
    }
    return this.failures[before] ?? null;
  }

  finish(t: number): StressFailure | null {
    this.record('gridlock', this.one(this.gridlock.finish(t)));
    this.nodeGridlock.finish(t, this.scratch);
    this.record('node', this.scratch);
    this.districtGridlock.finish(t, this.scratch);
    this.record('district', this.scratch);
    return this.failure;
  }
}
