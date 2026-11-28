/**
 * FEAT-001 (palma-traffic-mvp) behaviour tests for R1–R8.
 *
 * They assert the behaviours of the requirements as relations (bounds,
 * monotonic effects, references) rather than exact numbers, so they stay valid
 * while the flow model underneath changes (FEAT-002).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { GreenWaveCorridorId, IntersectionNode, SimulationState, TrafficScenarioId } from '../shared/types.js';
import { GREEN_WAVE_PRESETS } from './palmaNetwork.js';
import { PalmaTrafficEngine } from './trafficEngine.js';

const SCENARIOS: TrafficScenarioId[] = [
  'morning-peak',
  'cruise-port',
  'rain-incident',
  'weekend-beaches',
  'night-flow',
];

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

function stepN(engine: PalmaTrafficEngine, n: number): void {
  for (let i = 0; i < n; i++) engine.step(1);
}

/** Collects states over every scenario and a few moments of each. */
function sampleStates(stepsPerSample = 15, samples = 4): SimulationState[] {
  const out: SimulationState[] = [];
  for (const scenario of SCENARIOS) {
    const engine = new PalmaTrafficEngine(false);
    engine.setScenario(scenario);
    out.push(engine.getState());
    for (let s = 0; s < samples; s++) {
      stepN(engine, stepsPerSample);
      out.push(engine.getState());
    }
  }
  return out;
}

test('R1: bundled network has 15 Palma signals, 10 gateways, 40 corridors and 7 PMV panels', () => {
  const state = new PalmaTrafficEngine(false).getState();
  assert.equal(state.intersections.filter((n) => n.kind === 'urban-signal').length, 15);
  assert.equal(state.intersections.filter((n) => n.kind === 'island-gateway').length, 10);
  assert.equal(state.intersections.length, 25);
  assert.equal(state.segments.length, 40);
  assert.equal(state.panels.length, 7);
});

test('R1: every corridor and panel references an existing node, phase and corridor', () => {
  const state = new PalmaTrafficEngine(false).getState();
  const nodes = new Map(state.intersections.map((n) => [n.id, n]));
  const segments = new Map(state.segments.map((s) => [s.id, s]));
  assert.equal(nodes.size, state.intersections.length, 'node ids are unique');
  assert.equal(segments.size, state.segments.length, 'corridor ids are unique');
  assert.equal(new Set(state.panels.map((p) => p.id)).size, state.panels.length, 'panel ids are unique');

  for (const seg of state.segments) {
    const from = nodes.get(seg.fromId);
    const to = nodes.get(seg.toId);
    assert.ok(from, `${seg.id}: from node ${seg.fromId} exists`);
    assert.ok(to, `${seg.id}: to node ${seg.toId} exists`);
    assert.ok(seg.fromPhaseIndex >= 0 && seg.fromPhaseIndex < from.phases.length, `${seg.id}: from phase`);
    assert.ok(seg.toPhaseIndex >= 0 && seg.toPhaseIndex < to.phases.length, `${seg.id}: to phase`);
    assert.ok(seg.path.length >= 2, `${seg.id}: has a path`);
  }
  for (const panel of state.panels) {
    assert.ok(nodes.has(panel.sourceNodeId), `${panel.id}: source node exists`);
    assert.ok(segments.has(panel.primarySegmentId), `${panel.id}: primary corridor exists`);
    assert.ok(segments.has(panel.alternativeSegmentId), `${panel.id}: alternative corridor exists`);
    assert.notEqual(panel.primarySegmentId, panel.alternativeSegmentId);
  }
  for (const node of state.intersections) {
    assert.ok(node.phases.length >= 1, `${node.id}: has phases`);
    for (const p of node.phases) assert.ok(p.minGreenSeconds <= p.maxGreenSeconds, `${node.id}/${p.id}`);
  }
});

test('R2: GREEN reaching zero shows AMBER for 3 s, then the next phase gets GREEN', () => {
  const engine = new PalmaTrafficEngine(false);
  const start = engine.getState().intersections.find((n) => n.signalColor === 'GREEN');
  assert.ok(start, 'some signal starts in GREEN');
  const id = start.id;
  const get = () => engine.getState().intersections.find((n) => n.id === id)!;

  stepN(engine, start.remainingSeconds);
  const amber = get();
  assert.equal(amber.signalColor, 'AMBER');
  assert.equal(amber.remainingSeconds, 3);
  assert.equal(amber.activePhaseIndex, start.activePhaseIndex, 'amber keeps the phase');

  stepN(engine, 2);
  assert.equal(get().signalColor, 'AMBER', 'still amber before 3 s');
  engine.step(1);
  // FEAT-003 R8: AMBER is followed by ALL_RED (default 2 s) before the next green.
  assert.equal(get().signalColor, 'ALL_RED');
  stepN(engine, 2);
  const next = get();
  assert.equal(next.signalColor, 'GREEN');
  assert.equal(next.activePhaseIndex, (start.activePhaseIndex + 1) % start.phases.length);
  assert.ok(next.remainingSeconds > 0);
});

test('R3: an operator green time is clamped to the phase [min, max] range', () => {
  const engine = new PalmaTrafficEngine(false);
  for (const node of engine.getState().intersections) {
    const high = Object.fromEntries(node.phases.map((p) => [p.id, p.maxGreenSeconds + 500]));
    const afterHigh = engine.updateIntersectionTiming(node.id, { phaseDurations: high });
    assert.ok(afterHigh);
    afterHigh.phases.forEach((p) => assert.equal(p.greenSeconds, p.maxGreenSeconds, `${node.id}/${p.id} max`));

    const low = Object.fromEntries(node.phases.map((p) => [p.id, -40]));
    const afterLow = engine.updateIntersectionTiming(node.id, { phaseDurations: low });
    assert.ok(afterLow);
    afterLow.phases.forEach((p) => assert.equal(p.greenSeconds, p.minGreenSeconds, `${node.id}/${p.id} min`));

    const mid = node.phases[0];
    const target = Math.round((mid.minGreenSeconds + mid.maxGreenSeconds) / 2);
    const inRange = engine.updateIntersectionTiming(node.id, { phaseDurations: { [mid.id]: target } });
    assert.equal(inRange?.phases[0].greenSeconds, target, 'in-range values are kept');
  }
});

test('R4: bottleneck flag ⇔ saturation ≥ 72 % or a phase queue ≥ 26', () => {
  let flagged = 0;
  let clear = 0;
  for (const state of sampleStates()) {
    for (const node of state.intersections) {
      const maxQueue = Math.max(...node.phases.map((p) => p.queueVehicles));
      const expected = node.saturationPct >= 72 || maxQueue >= 26;
      assert.equal(
        node.isBottleneck,
        expected,
        `${state.scenario}@${state.tick} ${node.id}: sat ${node.saturationPct}, max queue ${maxQueue}`
      );
      if (expected) flagged++;
      else clear++;
    }
  }
  assert.ok(flagged > 0, 'some node is a bottleneck in the samples');
  assert.ok(clear > 0, 'some node is not a bottleneck in the samples');
});

/** Phase A dominates B when it has at least B's queue and inflow, and more of one. */
function dominates(a: IntersectionNode['phases'][number], b: IntersectionNode['phases'][number]): boolean {
  return (
    a.queueVehicles >= b.queueVehicles &&
    a.inflowPerMin >= b.inflowPerMin &&
    (a.queueVehicles > b.queueVehicles || a.inflowPerMin > b.inflowPerMin)
  );
}

function assertPressureProportional(before: SimulationState, after: SimulationState): number {
  let compared = 0;
  for (const node of after.intersections) {
    const prior = before.intersections.find((n) => n.id === node.id)!;
    node.phases.forEach((p) => {
      assert.ok(p.greenSeconds >= p.minGreenSeconds && p.greenSeconds <= p.maxGreenSeconds, `${node.id}/${p.id} in bounds`);
    });
    // Pressure is read from the state the redistribution was computed from
    prior.phases.forEach((pa, ia) => {
      prior.phases.forEach((pb, ib) => {
        if (ia === ib || !dominates(pa, pb)) return;
        const ga = node.phases[ia];
        const gb = node.phases[ib];
        const boundBlocked = ga.greenSeconds === ga.maxGreenSeconds || gb.greenSeconds === gb.minGreenSeconds;
        assert.ok(
          ga.greenSeconds >= gb.greenSeconds || boundBlocked,
          `${node.id}: higher-pressure ${pa.id} (${ga.greenSeconds}s) vs ${pb.id} (${gb.greenSeconds}s)`
        );
        compared++;
      });
    });
  }
  return compared;
}

test('R5: adaptive mode gives more green to the higher-pressure phase within bounds', () => {
  const engine = new PalmaTrafficEngine(false);
  stepN(engine, 30);
  const before = engine.getState();
  engine.setMode('adaptive');
  const after = engine.getState();
  assert.equal(after.mode, 'adaptive');
  assert.ok(assertPressureProportional(before, after) > 0, 'some phase pair is comparable');
});

test('R5: "Optimizar Toda la Red" redistributes green by pressure and switches to adaptive', () => {
  const engine = new PalmaTrafficEngine(false);
  stepN(engine, 30);
  const before = engine.getState();
  const result = engine.optimizeBottlenecks();
  const after = engine.getState();
  assert.equal(after.mode, 'adaptive');
  assert.ok(result.updatedCount >= 1);
  assert.ok(assertPressureProportional(before, after) > 0);
});

test('R6: green wave applies the preset offsets and favoured green to every corridor node', () => {
  for (const corridor of Object.keys(GREEN_WAVE_PRESETS) as GreenWaveCorridorId[]) {
    const engine = new PalmaTrafficEngine(false);
    engine.setMode('green-wave', corridor);
    const state = engine.getState();
    assert.equal(state.mode, 'green-wave');
    assert.equal(state.greenWaveCorridor, corridor);
    const plan = GREEN_WAVE_PRESETS[corridor].plan;
    assert.ok(Object.keys(plan).length >= 2, `${corridor} has a corridor of nodes`);
    for (const [nodeId, cfg] of Object.entries(plan)) {
      const node = state.intersections.find((n) => n.id === nodeId);
      assert.ok(node, `${corridor}: ${nodeId} exists`);
      assert.equal(node.cycleOffsetSeconds, cfg.offset, `${nodeId} offset`);
      node.phases.forEach((p, idx) => {
        const target = idx === cfg.favoredPhaseIndex ? cfg.favoredGreen : cfg.otherGreen;
        assert.equal(p.greenSeconds, clamp(target, p.minGreenSeconds, p.maxGreenSeconds), `${nodeId}/${p.id}`);
      });
    }
  }
});

test('R7: a PMV diversion moves load from the primary to the alternative corridor', () => {
  const base = new PalmaTrafficEngine(false);
  let strict = 0;
  for (const panel of base.getState().panels) {
    const off = new PalmaTrafficEngine(false);
    const on = new PalmaTrafficEngine(false);
    off.updatePanel(panel.id, { diversionPct: 0, autoBalance: false });
    on.updatePanel(panel.id, { diversionPct: panel.maxDiversionPct, autoBalance: false });
    stepN(off, 60);
    stepN(on, 60);
    const s0 = off.getState();
    const s1 = on.getState();
    const load = (s: SimulationState, id: string) => s.segments.find((x) => x.id === id)!.currentLoadPct;
    const primaryDelta = load(s1, panel.primarySegmentId) - load(s0, panel.primarySegmentId);
    const altDelta = load(s1, panel.alternativeSegmentId) - load(s0, panel.alternativeSegmentId);
    assert.ok(primaryDelta <= 0, `${panel.id}: primary does not gain load (${primaryDelta})`);
    assert.ok(altDelta >= 0, `${panel.id}: alternative does not lose load (${altDelta})`);
    if (altDelta - primaryDelta > 0) strict++;
    assert.equal(s1.panels.find((p) => p.id === panel.id)!.diversionPct, panel.maxDiversionPct);
    assert.ok(s1.kpis.divertedVehiclesPerHour > 0, `${panel.id}: diverted vehicles counted`);
  }
  assert.ok(strict > 0, 'at least one diversion visibly shifts load');
});

test('R8: recommended diversion is 0 under 66 % primary pressure and never above the maximum', () => {
  let zeroCases = 0;
  let positiveCases = 0;
  for (const state of sampleStates()) {
    for (const panel of state.panels) {
      assert.ok(panel.recommendedDiversionPct >= 0, `${panel.id}: not negative`);
      assert.ok(panel.recommendedDiversionPct <= panel.maxDiversionPct, `${panel.id}: within max`);
      const primary = state.segments.find((s) => s.id === panel.primarySegmentId)!;
      const primaryEnd = state.intersections.find((n) => n.id === primary.toId)!;
      if (primary.currentLoadPct < 66 && primaryEnd.saturationPct < 66) {
        assert.equal(panel.recommendedDiversionPct, 0, `${state.scenario}: ${panel.id} under 66 %`);
        zeroCases++;
      }
      if (panel.recommendedDiversionPct > 0) positiveCases++;
    }
  }
  assert.ok(zeroCases > 0, 'samples include an uncongested primary corridor');
  assert.ok(positiveCases > 0, 'samples include a recommended diversion');

  // Applying the recommendation (auto-overflow) never exceeds the panel maximum
  const engine = new PalmaTrafficEngine(false);
  engine.autoOverflowPanels();
  for (const p of engine.getState().panels) assert.ok(p.diversionPct <= p.maxDiversionPct);
});
