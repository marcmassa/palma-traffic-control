import type { Forecast } from '../../shared/types.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';
import { ForecastAccuracyTracker, runForecastWithMeta, type ForecastRun, type LiveFactors } from './forecaster.js';

/** Refresh period of the forecast while the simulation runs (R10). */
export const FORECAST_INTERVAL_MS = 60_000;
/** Wall-time budget of one forecast (R12); a slower run skips the next one (design backoff). */
export const FORECAST_BUDGET_MS = 1_000;

export interface ForecastSchedulerOptions {
  engine: PalmaTrafficEngine;
  intervalMs?: number;
  /** Wall clock (default Date.now, read at call time so fake timers apply). */
  now?: () => number;
  /** Defers a run off the hot path (default setImmediate, read at call time). */
  defer?: (fn: () => void) => void;
  /** Forecast function (tests may stub it). */
  run?: (engine: PalmaTrafficEngine, live: LiveFactors | undefined, minutes: number, nowMs: number) => ForecastRun;
  /** Called after each run (e.g. to broadcast the state). */
  onForecast?: (forecast: Forecast) => void;
  log?: (message: string) => void;
}

/**
 * Runs the forecast off the hot path (design): after a broadcast when 60 s have
 * passed or a command marked it dirty, deferred with setImmediate, one at a time.
 */
export class ForecastScheduler {
  readonly accuracy = new ForecastAccuracyTracker();
  private readonly engine: PalmaTrafficEngine;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private readonly defer: (fn: () => void) => void;
  private readonly runFn: NonNullable<ForecastSchedulerOptions['run']>;
  private readonly onForecast?: (forecast: Forecast) => void;
  private readonly log: (message: string) => void;
  private lastRunAt = Number.NEGATIVE_INFINITY;
  private dirty = false;
  private queued = false;
  private skipNext = false;
  private stopped = false;
  private latestRun?: ForecastRun;
  runs = 0;

  constructor(opts: ForecastSchedulerOptions) {
    this.engine = opts.engine;
    this.intervalMs = opts.intervalMs ?? FORECAST_INTERVAL_MS;
    this.now = opts.now ?? (() => Date.now());
    this.defer = opts.defer ?? ((fn) => void setImmediate(fn));
    this.runFn = opts.run ?? ((engine, live, minutes, nowMs) => runForecastWithMeta(engine, live, minutes, { nowMs }));
    this.onForecast = opts.onForecast;
    this.log = opts.log ?? ((m) => console.warn(m));
  }

  /** An operator command changed demand, signals, panels or incidents (R10). */
  markDirty(): void {
    this.dirty = true;
    this.maybeSchedule();
  }

  /** Called after each broadcast/tick: checks horizons (R14) and schedules a due run (R10). */
  afterTick(): void {
    this.accuracy.observe(this.engine.getSimMs(), this.engine.getNodeLoads());
    this.engine.setForecast(this.latestRun?.forecast, this.accuracy.summary());
    this.maybeSchedule();
  }

  private maybeSchedule(): void {
    if (this.stopped || this.queued) return;
    const due = this.dirty || this.now() - this.lastRunAt >= this.intervalMs;
    if (!due) return;
    this.queued = true;
    this.defer(() => {
      this.queued = false;
      if (this.stopped) return;
      if (this.skipNext && !this.dirty) {
        this.skipNext = false;
        this.lastRunAt = this.now();
        return;
      }
      this.runNow();
    });
  }

  /** Runs a forecast synchronously and publishes it (POST /api/forecast, scheduler). */
  runNow(): Forecast {
    this.dirty = false;
    this.skipNext = false;
    this.lastRunAt = this.now();
    const run = this.runFn(this.engine, this.engine.getLiveFactors(), 60, this.now());
    this.runs++;
    this.latestRun = run;
    this.accuracy.register(run);
    this.engine.setForecast(run.forecast, this.accuracy.summary());
    if (run.forecast.wallMs > FORECAST_BUDGET_MS) {
      this.skipNext = true;
      this.log(`Forecast over budget: wallMs=${run.forecast.wallMs}; skipping the next scheduled run`);
    }
    this.onForecast?.(run.forecast);
    return run.forecast;
  }

  /** Clock jumped (either way): forecast and accuracy samples reset (design, D5-2). */
  resetAccuracy(): void {
    this.accuracy.reset();
    this.latestRun = undefined;
    this.engine.setForecast(undefined, this.accuracy.summary());
  }

  get latest(): Forecast | undefined {
    return this.latestRun?.forecast;
  }

  stop(): void {
    this.stopped = true;
  }
}
