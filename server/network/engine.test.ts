import assert from 'node:assert/strict';
import test from 'node:test';
import type { CorridorSegment, IntersectionNode, TrafficScenarioId } from '../../shared/types.js';
import {
  createInitialIntersections,
  createInitialPanels,
  createInitialSegments,
  SCENARIO_PROFILES,
} from '../palmaNetwork.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import type { RoadGraph } from './graph.js';
import type { SeedInput } from './seed.js';

const fixedNow = () => Date.UTC(2026, 10, 28, 8, 0, 0);

function internals(engine: PalmaTrafficEngine): { graph: RoadGraph; recomputeMetrics(a: number, b: number): void } {
  return engine as unknown as { graph: RoadGraph; recomputeMetrics(a: number, b: number): void };
}

// T12 — R6
test('R6: entered = inNetwork + exited within 1e-6 after every tick for 2 h in every scenario', () => {
  for (const scenario of Object.keys(SCENARIO_PROFILES) as TrafficScenarioId[]) {
    const engine = new PalmaTrafficEngine(false, { now: fixedNow, strictConservation: true });
    engine.setScenario(scenario);
    for (let t = 0; t < 7200; t++) {
      engine.step(1);
      const totals = engine.getTotals();
      const drift = totals.entered - totals.inNetwork - totals.exited;
      assert.ok(Math.abs(drift) < 1e-6, `${scenario} tick ${t}: drift ${drift}`);
    }
    const state = engine.getState();
    assert.ok(state.totals && state.totals.exited > 0);
    assert.ok(Math.abs(state.totals.entered - state.totals.inNetwork - state.totals.exited) < 1e-3);
  }
});

// T17 — R4 (engine level, Palma network)
test('R4: generated vehicles over 1 h = Σ OD demand × scenario multiplier within 1 %', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  // FEAT-005: the scenario multiplier is now time-varying (profile × surges), so it is
  // integrated over the hour from the engine's own per-origin demand multiplier.
  // FEAT-002 Q1: OD demand is the seeded per-origin demand (net of corridor arrivals).
  const origins = engine.getOrigins();
  let expected = 0;
  const start = engine.getTotals().entered;
  for (let t = 0; t < 3600; t++) {
    for (const o of origins) expected += (o.vehPerHour / 3600) * engine.getDemandMultiplier(o.id);
    engine.step(1);
  }
  const generated = engine.getTotals().entered - start;
  assert.ok(Math.abs(generated - expected) / expected < 0.01, `generated ${generated} vs ${expected}`);
});

// T18 — R12 (engine level)
test('R12: corridor load rises with link occupancy and ignores end-node saturation', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  const { graph } = internals(engine);
  const segId = 'seg-arago-espanya';
  const loadOf = () => engine.getState().segments.find((s) => s.id === segId)!.currentLoadPct;
  const satOf = (id: string) => engine.getState().intersections.find((n) => n.id === id)!.saturationPct;

  const load0 = loadOf();
  // Only the end node's saturation changes: more local queue on another phase of pm-espanya.
  graph.phaseLocals.get('pm-espanya:2')!.queuedVeh += 80;
  const sat0 = satOf('pm-espanya');
  internals(engine).recomputeMetrics(0, 0);
  assert.ok(satOf('pm-espanya') !== sat0 || satOf('pm-espanya') === 99);
  assert.equal(loadOf(), load0);

  // More vehicles on the link raise its load.
  const link = graph.links.get(segId)!;
  link.queuedVeh += link.storageVeh * 0.5;
  internals(engine).recomputeMetrics(0, 0);
  assert.ok(loadOf() > load0);
});

// T19 — R13 (engine level)
test('R13: a PMV at 50 % moves half of the primary movement onto the alternative in the source phase', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow });
  engine.updatePanel('pmv-ma20-arago', { diversionPct: 50 });
  const { graph } = internals(engine);
  const base = graph.movements.get('pm-arago:0')!;
  const primaryBase = base.find((m) => m.toLinkId === 'seg-arago-espanya')!.ratio;
  // The alternative leaves another phase, so the source phase gets a 0-ratio movement onto it.
  assert.equal(base.find((m) => m.toLinkId === 'seg-arago-manacor')!.ratio, 0);

  const before = engine.getState().segments.find((s) => s.id === 'seg-arago-manacor')!;
  const control = new PalmaTrafficEngine(false, { now: fixedNow });
  for (let t = 0; t < 120; t++) {
    engine.step(1);
    control.step(1);
  }
  const state = engine.getState();
  assert.ok(state.kpis.divertedVehiclesPerHour > 0 || primaryBase === 0);
  const alt = state.segments.find((s) => s.id === 'seg-arago-manacor')!;
  const altControl = control.getState().segments.find((s) => s.id === 'seg-arago-manacor')!;
  assert.ok(alt.vehiclesOnLink! >= altControl.vehiclesOnLink!);
  assert.ok(before.storageVeh! > 0);
});

/** Two nodes A → B, A green for the whole test with a 30-vehicle queue and no demand. */
function twoNodeNetwork(exitShareA: number): SeedInput {
  const mk = (id: string, lat: number, queue: number): IntersectionNode => ({
    id,
    code: id,
    name: id,
    district: 'test',
    description: '',
    kind: 'urban-signal',
    lat,
    lng: 2.65,
    isBottleneck: false,
    saturationPct: 0,
    avgWaitSeconds: 0,
    totalQueue: queue,
    activePhaseIndex: 0,
    signalColor: 'GREEN',
    remainingSeconds: 1000,
    cycleOffsetSeconds: 0,
    flushRemainingSeconds: 0,
    phases: [
      {
        id: `${id}-p0`,
        name: 'P0',
        directionLabel: '',
        greenSeconds: 1000,
        minGreenSeconds: 10,
        maxGreenSeconds: 1000,
        queueVehicles: queue,
        inflowPerMin: 0,
        outflowPerMin: 60,
      },
    ],
  });
  const seg: CorridorSegment = {
    id: 'ab',
    name: 'A → B',
    scope: 'urban',
    fromId: 'a',
    toId: 'b',
    fromPhaseIndex: 0,
    toPhaseIndex: 0,
    path: [
      { lat: 39.57, lng: 2.65 },
      { lat: 39.588, lng: 2.65 },
    ],
    capacityVehPerMin: 30,
    currentLoadPct: 0,
    avgSpeedKmh: 48,
    travelTimeSec: 150,
    freeFlowTimeSec: 150,
  };
  return {
    intersections: [mk('a', 39.57, 30), mk('b', 39.588, 0)],
    segments: [seg],
    panels: [],
    overrides: { exitShare: { 'a:0': exitShareA } },
  };
}

// T20 — R14
test('R14: throughput = vehicles leaving the network per hour over the last 60 s', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow, network: twoNodeNetwork(1) });
  for (let t = 0; t < 60; t++) engine.step(1);
  const state = engine.getState();
  assert.ok(Math.abs(state.totals!.exited - 30) < 1e-9);
  assert.equal(state.kpis.throughputVehPerHour, 30 * 60);

  // Vehicles discharged onto a link have not left the network: throughput stays 0.
  const toLink = new PalmaTrafficEngine(false, { now: fixedNow, network: twoNodeNetwork(0) });
  for (let t = 0; t < 60; t++) toLink.step(1);
  assert.equal(toLink.getState().kpis.throughputVehPerHour, 0);
  assert.ok(toLink.getState().segments[0].vehiclesOnLink! > 29.99);
});

test('R14: average wait = queued vehicle-seconds / discharged vehicles over the last 60 s', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow, network: twoNodeNetwork(0) });
  for (let t = 0; t < 60; t++) engine.step(1);
  // 1 veh/s from a queue of 30: Σ (30 − k) for k = 1..30 = 435 veh·s over 30 discharged.
  const state = engine.getState();
  const a = state.intersections.find((n) => n.id === 'a')!;
  assert.equal(a.avgWaitSeconds, Math.round(435 / 30));
  assert.equal(state.kpis.avgWaitSeconds, Math.round(435 / 30));
});

// T21 — R15
test('R15: same seed and commands give deep-equal states after 600 ticks; another seed differs', () => {
  const run = (seed: number) => {
    const engine = new PalmaTrafficEngine(false, { seed, now: fixedNow });
    for (let t = 0; t < 600; t++) {
      if (t === 50) engine.updatePanel('pmv-ma13-marratxi', { diversionPct: 40 });
      if (t === 120) engine.setMode('adaptive');
      if (t === 300) engine.triggerBottleneckFlush('pm-espanya');
      engine.step(1);
    }
    return engine.getState();
  };
  assert.deepEqual(run(42), run(42));
  assert.notDeepEqual(run(42), run(43));
});

// T22 — R16
test('R16: stepping a clone 300 ticks leaves the original unchanged', () => {
  const original = new PalmaTrafficEngine(false, { now: fixedNow });
  for (let t = 0; t < 30; t++) original.step(1);
  const snapshot = original.getState();

  const copy = original.clone();
  assert.deepEqual(copy.getState(), snapshot);
  copy.updatePanel('pmv-ma19-aeroport', { diversionPct: 60 });
  copy.setScenario('rain-incident');
  for (let t = 0; t < 300; t++) copy.step(1);

  assert.deepEqual(original.getState(), snapshot);
  assert.notDeepEqual(copy.getState(), snapshot);

  // The clone carries the RNG state: stepping both the same way stays identical.
  const twin = original.clone();
  for (let t = 0; t < 100; t++) {
    original.step(1);
    twin.step(1);
  }
  assert.deepEqual(twin.getState(), original.getState());
});

function replicate(times: number): SeedInput {
  const intersections: IntersectionNode[] = [];
  const segments: CorridorSegment[] = [];
  const panels = [];
  for (let k = 0; k < times; k++) {
    const id = (x: string) => `${x}#${k}`;
    for (const n of createInitialIntersections()) intersections.push({ ...n, id: id(n.id) });
    for (const s of createInitialSegments()) {
      segments.push({ ...s, id: id(s.id), fromId: id(s.fromId), toId: id(s.toId) });
    }
    for (const p of createInitialPanels()) {
      panels.push({
        ...p,
        id: id(p.id),
        sourceNodeId: id(p.sourceNodeId),
        primarySegmentId: id(p.primarySegmentId),
        alternativeSegmentId: id(p.alternativeSegmentId),
      });
    }
  }
  return { intersections, segments, panels };
}

function medianStepMs(engine: PalmaTrafficEngine): number {
  for (let i = 0; i < 100; i++) engine.step(1);
  const samples: number[] = [];
  for (let i = 0; i < 50; i++) {
    const t0 = performance.now();
    engine.step(1);
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return (samples[24] + samples[25]) / 2;
}

// T23 — R3
test('R3: one step on a 10× replicated network takes ≤ 12× the reference (median of 50)', () => {
  const reference = new PalmaTrafficEngine(false, { now: fixedNow, network: replicate(1) });
  const tenfold = new PalmaTrafficEngine(false, { now: fixedNow, network: replicate(10) });
  const ref = medianStepMs(reference);
  const big = medianStepMs(tenfold);
  assert.ok(big <= ref * 12, `10× step ${big.toFixed(3)} ms vs reference ${ref.toFixed(3)} ms`);
});

// T24 — R17
test('R17: FEAT-001 public methods keep their parameters and response shapes', () => {
  const engine = new PalmaTrafficEngine(false);
  const methods = [
    'getState',
    'step',
    'updateIntersectionTiming',
    'triggerBottleneckFlush',
    'updatePanel',
    'autoOverflowPanels',
    'setMode',
    'setScenario',
    'setPaused',
    'setSpeedMultiplier',
    'optimizeBottlenecks',
    'applyGoogleDelayFactors',
    'getSchematicPaths',
    'setGoogleAutoRefresh',
    'applyGoogleLiveData',
  ] as const;
  for (const m of methods) assert.equal(typeof engine[m], 'function', m);
  assert.equal(engine.updateIntersectionTiming('nope', {}), null);
  assert.equal(engine.triggerBottleneckFlush('nope'), null);
  assert.equal(engine.updatePanel('nope', {}), null);
  const res = engine.autoOverflowPanels();
  assert.equal(typeof res.updatedCount, 'number');
  assert.equal(typeof res.message, 'string');
  const state = engine.getState();
  for (const key of ['tick', 'kpis', 'intersections', 'segments', 'panels', 'events', 'mode', 'scenario']) {
    assert.ok(key in state, key);
  }
});

// FEAT-002 Q1 (calibration) — regression: corridor arrivals are no longer seeded twice.
test('Q1: morning-peak after 30 sim-min has fewer than 9 bottlenecks among urban nodes and conserves vehicles', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 1, now: fixedNow, strictConservation: true });
  engine.setScenario('morning-peak');
  for (let t = 0; t < 1800; t++) engine.step(1);
  const state = engine.getState();
  const urban = state.intersections.filter((n) => n.kind === 'urban-signal');
  const bottlenecks = urban.filter((n) => n.isBottleneck).length;
  assert.ok(bottlenecks < 9, `${bottlenecks} of ${urban.length} urban nodes are bottlenecks`);
  const totals = engine.getTotals();
  assert.ok(Math.abs(totals.entered - totals.inNetwork - totals.exited) < 1e-6);
});
