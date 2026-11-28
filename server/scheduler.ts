/**
 * Simulation scheduler (FEAT-007 R14, R16): ticks on a drift-corrected
 * monotonic schedule, broadcasts on its own fixed timer (at most 2 per real
 * second whatever the speed), and drops the backlog when it falls behind.
 */

export interface SchedulerClock {
  /** Monotonic milliseconds. */
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: SchedulerClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface SchedulerOptions {
  /** Real ticks per second (one tick advances the engine by its speed multiplier). */
  hz?: number;
  /** Lag in seconds beyond which the backlog is dropped (R16). */
  maxLagSec?: number;
  /** Broadcast period in ms (R14: 500 → at most 2 per second). */
  broadcastMs?: number;
  broadcast?: () => void;
  /** Called when the backlog is dropped: lag in seconds and ticks skipped. */
  onLag?: (lagSec: number, droppedTicks: number) => void;
  clock?: SchedulerClock;
}

export interface SchedulerStats {
  ticks: number;
  broadcasts: number;
  droppedTicks: number;
  lagEvents: number;
}

export class Scheduler {
  private readonly periodMs: number;
  private readonly maxLagTicks: number;
  private readonly broadcastMs: number;
  private readonly clock: SchedulerClock;
  private t0 = 0;
  private done = 0;
  private broadcastsDone = 0;
  private tickHandle: unknown;
  private broadcastHandle: unknown;
  private running = false;
  readonly stats: SchedulerStats = { ticks: 0, broadcasts: 0, droppedTicks: 0, lagEvents: 0 };

  constructor(
    private readonly stepFn: () => void,
    private readonly opts: SchedulerOptions = {}
  ) {
    const hz = opts.hz ?? 1;
    this.periodMs = 1000 / hz;
    this.maxLagTicks = (opts.maxLagSec ?? 5) * hz;
    this.broadcastMs = opts.broadcastMs ?? 500;
    this.clock = opts.clock ?? realClock;
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.t0 = this.clock.now();
    this.done = 0;
    this.broadcastsDone = 0;
    this.scheduleTick();
    if (this.opts.broadcast) this.scheduleBroadcast();
  }

  stop(): void {
    this.running = false;
    if (this.tickHandle !== undefined) this.clock.clearTimeout(this.tickHandle);
    if (this.broadcastHandle !== undefined) this.clock.clearTimeout(this.broadcastHandle);
    this.tickHandle = undefined;
    this.broadcastHandle = undefined;
  }

  /** Ticks owed at `now`: whole periods elapsed since start minus ticks already run. */
  private onTick = (): void => {
    if (!this.running) return;
    let due = Math.floor((this.clock.now() - this.t0) / this.periodMs) - this.done;
    if (due > this.maxLagTicks) {
      // R16: drop the backlog, keep one tick, continue from the current time.
      const dropped = due - 1;
      this.done += dropped;
      this.stats.droppedTicks += dropped;
      this.stats.lagEvents++;
      this.opts.onLag?.(due * (this.periodMs / 1000), dropped);
      due = 1;
    }
    for (let i = 0; i < due && this.running; i++) {
      this.stepFn();
      this.done++;
      this.stats.ticks++;
    }
    this.scheduleTick();
  };

  private onBroadcast = (): void => {
    if (!this.running) return;
    // Missed broadcasts are not replayed: one per firing, never a burst (R14).
    this.broadcastsDone = Math.max(this.broadcastsDone + 1, Math.floor((this.clock.now() - this.t0) / this.broadcastMs));
    this.stats.broadcasts++;
    this.opts.broadcast?.();
    this.scheduleBroadcast();
  };

  private scheduleTick(): void {
    if (!this.running) return;
    const nextAt = this.t0 + (this.done + 1) * this.periodMs;
    this.tickHandle = this.clock.setTimeout(this.onTick, Math.max(0, nextAt - this.clock.now()));
  }

  private scheduleBroadcast(): void {
    if (!this.running) return;
    const nextAt = this.t0 + (this.broadcastsDone + 1) * this.broadcastMs;
    this.broadcastHandle = this.clock.setTimeout(this.onBroadcast, Math.max(1, nextAt - this.clock.now()));
  }
}
