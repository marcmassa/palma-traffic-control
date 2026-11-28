/** FEAT-005 T19, T21, T22, T23, T24 — forecast on a clone, bottlenecks, budget, live blending, accuracy. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { IntersectionNode } from '../../shared/types.js';
import { profileMultiplier } from '../demand/profiles.js';
import { LOCAL_STORAGE_VEH, type SeedInput } from '../network/seed.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import {
  blendedFactor,
  ForecastAccuracyTracker,
  isLiveFresh,
  runForecast,
  runForecastWithMeta,
  type ForecastRun,
} from './forecaster.js';

const NOW = Date.UTC(2026, 5, 17, 6, 0, 0);
const fixedNow = () => NOW;

test('T19/R9: a forecast leaves the live engine deep-equal to before', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  for (let i = 0; i < 90; i++) engine.step(1);
  const reference = engine.clone();
  const stateBefore = engine.getState();

  const forecast = runForecast(engine, undefined, 60, { nowMs: NOW });
  assert.equal(forecast.horizonsMin.join(','), '15,30,60');
  for (const values of Object.values(forecast.saturationByNode)) assert.equal(values.length, 60);

  assert.deepStrictEqual(engine.getState(), stateBefore);
  assert.deepStrictEqual(engine, reference);
  // The seeded RNG and the flow state were untouched: both keep evolving identically.
  for (let i = 0; i < 30; i++) {
    engine.step(1);
    reference.step(1);
  }
  assert.deepStrictEqual(engine.getState(), reference.getState());
});

test('T19/R9: a forecast of a paused engine still simulates ahead and keeps it paused', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  engine.setPaused(true);
  const tick = engine.getState().tick;
  const forecast = runForecast(engine, undefined, 15, { nowMs: NOW });
  assert.equal(Object.values(forecast.saturationByNode)[0].length, 15);
  assert.equal(engine.getState().paused, true);
  assert.equal(engine.getState().tick, tick);
});

/** One always-green node fed only by its local origin. */
function singleNode(inflowPerMin: number, outflowPerMin: number): SeedInput {
  const node: IntersectionNode = {
    id: 'solo',
    code: 'SOLO',
    name: 'Solo',
    district: 'test',
    description: '',
    kind: 'urban-signal',
    lat: 39.57,
    lng: 2.65,
    isBottleneck: false,
    saturationPct: 0,
    avgWaitSeconds: 0,
    totalQueue: 0,
    activePhaseIndex: 0,
    signalColor: 'GREEN',
    remainingSeconds: 20_000,
    cycleOffsetSeconds: 0,
    flushRemainingSeconds: 0,
    phases: [
      {
        id: 'solo-p0',
        name: 'P0',
        directionLabel: '',
        greenSeconds: 20_000,
        minGreenSeconds: 10,
        maxGreenSeconds: 20_000,
        queueVehicles: 0,
        inflowPerMin,
        outflowPerMin,
      },
    ],
  };
  return { intersections: [node], segments: [], panels: [] };
}

test('T21/R11: a demand step on one origin yields a predicted bottleneck at the expected minute ± 2', () => {
  const base = 10;
  const capacity = 20;
  const engine = new PalmaTrafficEngine(false, {
    now: fixedNow,
    network: singleNode(base, capacity),
    startIso: '2026-06-17T10:00:00',
  });
  for (let i = 0; i < 60; i++) engine.step(1);
  // Without the step the node stays well below 72 %.
  const calm = runForecast(engine, undefined, 60, { nowMs: NOW });
  assert.equal(calm.bottlenecks.length, 0);

  const stepAtMin = 20;
  const startMs = engine.getSimMs() + stepAtMin * 60_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  engine.addSurge({
    id: 'step',
    type: 'custom',
    label: 'demand step',
    startIso: iso(startMs),
    endIso: iso(startMs + 3 * 3_600_000),
    originIds: ['local:solo:0'],
    multiplier: 3,
  });
  const forecast = runForecast(engine, undefined, 60, { nowMs: NOW });
  assert.equal(forecast.bottlenecks.length, 1);
  const b = forecast.bottlenecks[0];
  assert.equal(b.nodeId, 'solo');

  // Expected onset: from the step, the queue grows at demand − capacity until the
  // saturation formula reaches 72 % (flow ratio capped at 1.35 → queue ≥ 38.3 % of storage).
  const demandPerMin = base * 3 * profileMultiplier('solo', 'weekday', 10 * 60 + 1 + stepAtMin + 2);
  const capacityPerMin = capacity * (20_000 / 20_003);
  const queueNeeded = ((72 / 88 - 1.35 * 0.45) / 0.55) * LOCAL_STORAGE_VEH;
  const expectedMin = stepAtMin + queueNeeded / (demandPerMin - capacityPerMin);
  assert.ok(Math.abs((b.onsetMin ?? -1) - expectedMin) <= 2, `onset ${b.onsetMin} vs expected ${expectedMin.toFixed(1)}`);
  assert.ok(b.peakSaturationPct >= 72);
  assert.ok(b.peakQueue > queueNeeded);
  assert.match(b.onsetIso, /^2026-06-17T10:\d{2}:\d{2}\+02:00$/);
  assert.ok(Math.abs(Date.parse(b.onsetIso) - engine.getSimMs() - b.onsetMin! * 60_000) <= 6_000, 'onsetIso matches onsetMin');
});

test('T22/R12: a 60-minute forecast on the reference network takes < 1 s (median of 5)', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  for (let i = 0; i < 60; i++) engine.step(1);
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const f = runForecast(engine, undefined, 60, { nowMs: NOW });
    times.push(performance.now() - t0);
    assert.ok(f.wallMs >= 0);
  }
  times.sort((a, b) => a - b);
  assert.ok(times[2] < 1000, `median ${times[2].toFixed(0)} ms`);
});

test('T23/R13: a fresh live factor is used at minute 0, half-decayed at 15, gone at 30; stale ignored', () => {
  assert.equal(blendedFactor(2, 0), 2);
  assert.equal(blendedFactor(2, 15), 1.5);
  assert.equal(blendedFactor(2, 30), 1);
  assert.equal(blendedFactor(2, 45), 1);

  const segId = 'seg-arago-espanya';
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  engine.applyGoogleDelayFactors({ [segId]: 2 });
  const live = engine.getLiveFactors();
  assert.ok(live);
  assert.equal(live.bySegmentId[segId], 2);
  assert.ok(isLiveFresh(live, NOW + 14 * 60_000));
  assert.ok(!isLiveFresh(live, NOW + 15 * 60_000));

  const factorAt = (clone: PalmaTrafficEngine) => clone.getState().segments.find((s) => s.id === segId)!.googleDelayFactor;
  const seen = new Map<number, number | undefined>();
  const fresh = runForecast(engine, live, 35, {
    nowMs: NOW + 5 * 60_000,
    onMinute: (minute, clone) => {
      if ([0, 15, 30].includes(minute)) seen.set(minute, factorAt(clone));
    },
  });
  assert.equal(fresh.usedLiveData, true);
  assert.equal(seen.get(0), 2);
  assert.equal(seen.get(15), 1.5);
  assert.equal(seen.get(30), undefined, 'back to the simulated value');

  const staleSeen = new Map<number, number | undefined>();
  const stale = runForecast(engine, live, 5, {
    nowMs: NOW + 20 * 60_000,
    onMinute: (minute, clone) => staleSeen.set(minute, factorAt(clone)),
  });
  assert.equal(stale.usedLiveData, false);
  assert.equal(staleSeen.get(0), undefined, 'stale factors are ignored');
  // The live engine keeps its own factor.
  assert.equal(engine.getState().segments.find((s) => s.id === segId)!.googleDelayFactor, 2);
});

test('T24/R14: the error is recorded when each horizon passes and averaged per horizon', () => {
  const tracker = new ForecastAccuracyTracker();
  const t0 = Date.UTC(2026, 5, 17, 8, 0, 0);
  const sat = (v15: number, v30: number, v60: number) => {
    const arr = new Array<number>(60).fill(0);
    arr[14] = v15;
    arr[29] = v30;
    arr[59] = v60;
    return arr;
  };
  const run: ForecastRun = {
    createdAtSimMs: t0,
    forecast: {
      createdAtIso: '',
      horizonsMin: [15, 30, 60],
      saturationByNode: { a: sat(50, 60, 70), b: sat(40, 40, 40) },
      bottlenecks: [],
      usedLiveData: false,
      wallMs: 0,
    },
  };
  tracker.register(run);
  const measured = (a: number, b: number) => [
    { id: 'a', saturationPct: a },
    { id: 'b', saturationPct: b },
  ];
  assert.equal(tracker.observe(t0 + 14 * 60_000, measured(0, 0)).length, 0, 'not before the horizon');
  const at15 = tracker.observe(t0 + 15 * 60_000, measured(54, 38));
  assert.equal(at15.length, 1);
  assert.equal(at15[0].horizonMin, 15);
  assert.deepEqual(at15[0].errors, { a: 4, b: 2 });
  assert.equal(at15[0].meanAbsErrorPct, 3);
  assert.equal(tracker.observe(t0 + 16 * 60_000, measured(0, 0)).length, 0, 'recorded once');
  tracker.observe(t0 + 30 * 60_000, measured(60, 50));
  tracker.observe(t0 + 61 * 60_000, measured(80, 40));
  assert.equal(tracker.pendingCount, 0);
  assert.deepEqual(tracker.summary().horizons, [
    { horizonMin: 15, meanAbsErrorPct: 3, samples: 1 },
    { horizonMin: 30, meanAbsErrorPct: 5, samples: 1 },
    { horizonMin: 60, meanAbsErrorPct: 5, samples: 1 },
  ]);
  // Samples older than 24 simulated hours drop out of the mean.
  tracker.observe(t0 + 26 * 3_600_000, measured(0, 0));
  assert.ok(tracker.summary().horizons.every((h) => h.samples === 0 && h.meanAbsErrorPct === null));
  // A backwards clock jump resets pending forecasts and samples.
  tracker.register(run);
  tracker.observe(t0, measured(0, 0));
  assert.equal(tracker.pendingCount, 0);
});

test('T24/R14: on the live engine, the 15-minute error appears once 15 simulated minutes pass', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  const tracker = new ForecastAccuracyTracker();
  const run = runForecastWithMeta(engine, undefined, 60, { nowMs: NOW });
  tracker.register(run);
  for (let i = 0; i < 15 * 60; i++) {
    engine.step(1);
    tracker.observe(engine.getSimMs(), engine.getNodeLoads());
  }
  const h15 = tracker.summary().horizons.find((h) => h.horizonMin === 15)!;
  assert.equal(h15.samples, 1);
  // No live data and the same seed: the clone reproduces the live run exactly.
  assert.equal(h15.meanAbsErrorPct, 0);
});
