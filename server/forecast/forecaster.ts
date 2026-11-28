import type { Forecast, ForecastAccuracy, PredictedBottleneck } from '../../shared/types.js';
import { formatMadridIso } from '../time/simClock.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';

/** A node is a predicted bottleneck at this saturation … (requirements, terms) */
export const BOTTLENECK_SATURATION_PCT = 72;
/** … held for this many consecutive simulated seconds. */
export const BOTTLENECK_HOLD_SEC = 60;
export const FORECAST_HORIZONS_MIN = [15, 30, 60] as const;
/** Live factors younger than this are blended in (R13). */
export const LIVE_FRESH_MS = 15 * 60_000;
/** Live factors decay linearly to the simulated value over these forecast minutes (R13). */
export const LIVE_DECAY_MIN = 30;
/** Accuracy is averaged over the last 24 simulated hours (R14). */
export const ACCURACY_WINDOW_MS = 24 * 3_600_000;

/** Live delay factors by segment id and the wall time they were measured. */
export interface LiveFactors {
  bySegmentId: Record<string, number>;
  measuredAtMs: number;
}

export interface RunForecastOptions {
  /** Wall clock used to judge live data freshness (default Date.now). */
  nowMs?: number;
  /** Called after each simulated minute with the clone (tests, diagnostics). */
  onMinute?(minute: number, clone: PalmaTrafficEngine): void;
}

/** Forecast with its simulated creation instant, kept server-side for accuracy checks. */
export interface ForecastRun {
  forecast: Forecast;
  createdAtSimMs: number;
}

export function isLiveFresh(live: LiveFactors | undefined, nowMs: number): live is LiveFactors {
  return Boolean(live) && nowMs - (live as LiveFactors).measuredAtMs < LIVE_FRESH_MS && Object.keys((live as LiveFactors).bySegmentId).length > 0;
}

/** Live factor blended toward the simulated value (1) at forecast minute `minute` (R13). */
export function blendedFactor(liveFactor: number, minute: number): number {
  if (minute >= LIVE_DECAY_MIN) return 1;
  const keep = 1 - Math.max(0, minute) / LIVE_DECAY_MIN;
  return 1 + (liveFactor - 1) * keep;
}

function blendedFactors(live: LiveFactors | undefined, minute: number, segmentIds: readonly string[]): Record<string, number | undefined> {
  const out: Record<string, number | undefined> = {};
  for (const id of segmentIds) {
    const f = live?.bySegmentId[id];
    out[id] = live && typeof f === 'number' && minute < LIVE_DECAY_MIN ? blendedFactor(f, minute) : undefined;
  }
  return out;
}

/**
 * Simulates a quiet clone of `engine` `minutes` simulated minutes ahead (R9) and
 * extracts the predicted bottlenecks (R11). The live engine is never modified.
 */
export function runForecastWithMeta(
  engine: PalmaTrafficEngine,
  live: LiveFactors | undefined,
  minutes = 60,
  options: RunForecastOptions = {}
): ForecastRun {
  const t0 = performance.now();
  const nowMs = options.nowMs ?? Date.now();
  const createdAtSimMs = engine.getSimMs();
  const clone = engine.clone({ events: false, history: false });
  clone.setPaused(false);

  const usedLiveData = isLiveFresh(live, nowMs);
  const segmentIds = clone.getState().segments.map((s) => s.id);
  const liveData = usedLiveData ? live : undefined;
  // Stale or absent live data: the forecast runs on simulated link times only.
  clone.setLinkDelayFactors(blendedFactors(liveData, 0, segmentIds));
  options.onMinute?.(0, clone);

  const nodeIds = clone.getNodeLoads().map((n) => n.id);
  const saturationByNode: Record<string, number[]> = Object.fromEntries(nodeIds.map((id) => [id, []]));
  const runStart = new Map<string, number>();
  const found = new Map<string, PredictedBottleneck & { onsetSec: number }>();

  const totalSec = Math.round(minutes * 60);
  for (let s = 1; s <= totalSec; s++) {
    clone.step(1);
    const loads = clone.getNodeLoads();
    for (const load of loads) {
      const hit = found.get(load.id);
      if (hit) {
        hit.peakSaturationPct = Math.max(hit.peakSaturationPct, load.saturationPct);
        hit.peakQueue = Math.max(hit.peakQueue, load.totalQueue);
        continue;
      }
      if (load.saturationPct >= BOTTLENECK_SATURATION_PCT) {
        const start = runStart.get(load.id) ?? s;
        runStart.set(load.id, start);
        if (s - start + 1 >= BOTTLENECK_HOLD_SEC) {
          found.set(load.id, {
            nodeId: load.id,
            onsetSec: start,
            onsetIso: formatMadridIso(createdAtSimMs + start * 1000),
            onsetMin: Math.round((start / 60) * 10) / 10,
            peakSaturationPct: load.saturationPct,
            peakQueue: load.totalQueue,
          });
        }
      } else {
        runStart.delete(load.id);
      }
    }
    if (s % 60 === 0) {
      const minute = s / 60;
      for (const load of loads) saturationByNode[load.id].push(load.saturationPct);
      if (liveData && minute <= LIVE_DECAY_MIN) clone.setLinkDelayFactors(blendedFactors(liveData, minute, segmentIds));
      options.onMinute?.(minute, clone);
    }
  }

  const bottlenecks = [...found.values()]
    .sort((a, b) => a.onsetSec - b.onsetSec || b.peakSaturationPct - a.peakSaturationPct)
    .map(({ onsetSec: _onset, ...rest }) => rest);

  return {
    createdAtSimMs,
    forecast: {
      createdAtIso: formatMadridIso(createdAtSimMs),
      horizonsMin: [15, 30, 60],
      saturationByNode,
      bottlenecks,
      usedLiveData,
      wallMs: Math.round(performance.now() - t0),
    },
  };
}

/** Design signature: forecast of the next `minutes` simulated minutes (R9, R11, R13). */
export function runForecast(
  engine: PalmaTrafficEngine,
  live: LiveFactors | undefined,
  minutes = 60,
  options: RunForecastOptions = {}
): Forecast {
  return runForecastWithMeta(engine, live, minutes, options).forecast;
}

interface AccuracySample {
  atSimMs: number;
  horizonMin: 15 | 30 | 60;
  /** Absolute error per node, in saturation percentage points. */
  errors: Record<string, number>;
  meanAbsErrorPct: number;
}

/**
 * Compares forecasts with the measured saturation when each horizon arrives and
 * keeps the errors of the last 24 simulated hours (R14).
 */
export class ForecastAccuracyTracker {
  private pending: Array<{ run: ForecastRun; checked: Set<number> }> = [];
  private samples: AccuracySample[] = [];
  private lastSimMs = Number.NaN;

  register(run: ForecastRun): void {
    this.pending.push({ run, checked: new Set() });
  }

  /** Feeds the live engine's measured saturation at `simMs`; returns the samples recorded now. */
  observe(simMs: number, measured: ReadonlyArray<{ id: string; saturationPct: number }>): AccuracySample[] {
    if (simMs < this.lastSimMs) {
      // Clock jumped backwards: forecasts and samples no longer line up (design).
      this.reset();
    }
    this.lastSimMs = simMs;
    const recorded: AccuracySample[] = [];
    for (const entry of this.pending) {
      for (const horizonMin of FORECAST_HORIZONS_MIN) {
        if (entry.checked.has(horizonMin)) continue;
        if (simMs < entry.run.createdAtSimMs + horizonMin * 60_000) continue;
        entry.checked.add(horizonMin);
        const errors: Record<string, number> = {};
        let total = 0;
        let count = 0;
        for (const node of measured) {
          const predicted = entry.run.forecast.saturationByNode[node.id]?.[horizonMin - 1];
          if (predicted === undefined) continue;
          const err = Math.abs(predicted - node.saturationPct);
          errors[node.id] = err;
          total += err;
          count++;
        }
        if (count === 0) continue;
        const sample: AccuracySample = { atSimMs: simMs, horizonMin, errors, meanAbsErrorPct: total / count };
        this.samples.push(sample);
        recorded.push(sample);
      }
    }
    this.pending = this.pending.filter((e) => e.checked.size < FORECAST_HORIZONS_MIN.length);
    const cutoff = simMs - ACCURACY_WINDOW_MS;
    if (this.samples.length > 0 && this.samples[0].atSimMs < cutoff) {
      this.samples = this.samples.filter((s) => s.atSimMs >= cutoff);
    }
    return recorded;
  }

  reset(): void {
    this.pending = [];
    this.samples = [];
    this.lastSimMs = Number.NaN;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  /** Mean absolute error per horizon over the kept window (R14). */
  summary(): ForecastAccuracy {
    return {
      horizons: FORECAST_HORIZONS_MIN.map((horizonMin) => {
        const list = this.samples.filter((s) => s.horizonMin === horizonMin);
        const mean = list.length > 0 ? list.reduce((acc, s) => acc + s.meanAbsErrorPct, 0) / list.length : null;
        return {
          horizonMin,
          meanAbsErrorPct: mean === null ? null : Math.round(mean * 10) / 10,
          samples: list.length,
        };
      }),
    };
  }
}
