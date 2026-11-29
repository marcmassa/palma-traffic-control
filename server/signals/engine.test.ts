/** FEAT-003 engine and API tests: actuated signals on the FEAT-002 flow model. */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { ControlMode, GreenWaveCorridorId, IntersectionNode, SimulationState } from '../../shared/types.js';
import { createServer } from '../index.js';
import {
  createInitialIntersections,
  createInitialPanels,
  createInitialSegments,
  GREEN_WAVE_PRESETS,
  NETWORK_FLOW_OVERRIDES,
} from '../palmaNetwork.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { AMBER_SEC, type SignalTransition } from './controller.js';
import { makeNode, type PhaseSpec } from './testkit.js';

const fixedNow = () => Date.UTC(2026, 10, 28, 8, 0, 0);

/** Engine on a single isolated node (every phase exits locally). */
function soloEngine(phases: PhaseSpec[]): PalmaTrafficEngine {
  return new PalmaTrafficEngine(false, {
    seed: 11,
    now: fixedNow,
    network: { intersections: [makeNode('solo', phases)], segments: [], panels: [] },
  });
}

function solo(engine: PalmaTrafficEngine): IntersectionNode {
  return engine.getState().intersections[0];
}

async function withServer(engine: PalmaTrafficEngine, fn: (post: (path: string, body: unknown) => Promise<{ status: number; json: Record<string, unknown> }>) => Promise<void>) {
  const srv = createServer({ engine });
  await new Promise<void>((resolve) => srv.http.listen(0, '127.0.0.1', resolve));
  const { port } = srv.http.address() as AddressInfo;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  try {
    await fn(post);
  } finally {
    await srv.close();
  }
}

test('R1: POST /api/mode {mode:"actuated"} switches every signal to actuated control', async () => {
  const engine = new PalmaTrafficEngine(false, { seed: 3, now: fixedNow });
  await withServer(engine, async (post) => {
    const res = await post('/api/mode', { mode: 'actuated' });
    assert.equal(res.status, 200);
    assert.equal((res.json as unknown as SimulationState).mode, 'actuated');
  });
  assert.equal(engine.getState().mode, 'actuated');
  const reasons = new Set<string>();
  const ended = new Set<string>();
  engine.onSignalTransition((id, t) => {
    // A clearance already running under fixed time when the mode changed keeps its reason.
    if (t.kind === 'end-green') ended.add(id);
    if (t.kind === 'green' && ended.has(id)) reasons.add(t.reason);
  });
  for (let i = 0; i < 300; i++) engine.step(1);
  assert.ok(reasons.size > 0, 'signals switch under actuated control');
  for (const r of reasons) assert.ok(['gap-out', 'max-out', 'skip', 'max-red'].includes(r), `actuated reason ${r}`);
});

test('R2 + R14: demand on one approach only → green held past max green, zero stops after the first green', () => {
  const engine = soloEngine([
    { min: 10, max: 30, green: 20, inflowPerMin: 20, queue: 4 },
    { min: 10, max: 30, green: 20, inflowPerMin: 0, queue: 0 },
  ]);
  engine.setMode('actuated');
  let stops = 0;
  let lastQueue = solo(engine).phases[0].queueVehicles;
  for (let i = 0; i < 600; i++) {
    engine.step(1);
    const node = solo(engine);
    const queue = node.phases[0].queueVehicles;
    const green = node.signalColor === 'GREEN' && node.activePhaseIndex === 0;
    if (!green && queue > lastQueue + 1e-9) stops++;
    assert.ok(green, `phase 0 stays green at t=${i + 1}`);
    lastQueue = queue;
  }
  assert.equal(stops, 0);
  assert.ok((solo(engine).greenElapsedSeconds ?? 0) > 30, 'green held beyond max green');

  // Fixed time on the same node stops that approach every cycle.
  const fixed = soloEngine([
    { min: 10, max: 30, green: 20, inflowPerMin: 20, queue: 4 },
    { min: 10, max: 30, green: 20, inflowPerMin: 0, queue: 0 },
  ]);
  let fixedRed = 0;
  for (let i = 0; i < 600; i++) {
    fixed.step(1);
    const node = solo(fixed);
    if (!(node.signalColor === 'GREEN' && node.activePhaseIndex === 0)) fixedRed++;
  }
  assert.ok(fixedRed > 0, 'manual fixed time does stop the approach');
});

test('R3: three-phase node with an empty middle phase → the middle phase is skipped', () => {
  const engine = soloEngine([
    { min: 10, max: 30, inflowPerMin: 30, queue: 6 },
    { min: 10, max: 30, inflowPerMin: 0, queue: 0 },
    { min: 10, max: 30, inflowPerMin: 30, queue: 6 },
  ]);
  engine.setMode('actuated');
  const greens: SignalTransition[] = [];
  engine.onSignalTransition((_id, t) => {
    if (t.kind === 'green') greens.push(t);
  });
  for (let i = 0; i < 900; i++) engine.step(1);
  assert.ok(greens.length >= 4, 'the node keeps cycling');
  assert.ok(greens.every((g) => g.toPhase !== 1), 'phase 1 never gets green');
  assert.ok(greens.some((g) => g.fromPhase === 0 && g.toPhase === 2 && g.reason === 'skip'));
});

test('R8: every controller phase change passes AMBER 3 s then ALL_RED, in every mode', () => {
  const modes: ControlMode[] = ['manual', 'actuated', 'adaptive', 'green-wave'];
  for (const mode of modes) {
    const engine = new PalmaTrafficEngine(false, { seed: 5, now: fixedNow });
    engine.setMode(mode);
    const last = new Map<string, SignalTransition>();
    let changes = 0;
    engine.onSignalTransition((id, t) => {
      const prev = last.get(id);
      const allRed = engine.getState().intersections.find((n) => n.id === id)!.actuation!.allRedSec;
      if (!prev) {
        // Signals may start mid-clearance (manual cycle clock at t = 0).
      } else if (t.kind === 'all-red') {
        assert.equal(prev?.kind, 'end-green', `${mode}/${id}: all-red follows amber`);
        assert.equal(t.atSec - prev!.atSec, AMBER_SEC, `${mode}/${id}: amber lasts 3 s`);
      } else if (t.kind === 'green') {
        assert.equal(prev?.kind, 'all-red', `${mode}/${id}: green follows all-red`);
        assert.equal(t.atSec - prev!.atSec, allRed, `${mode}/${id}: all-red lasts ${allRed} s`);
        if (t.toPhase !== t.fromPhase) changes++;
      } else {
        assert.ok(!prev || prev.kind === 'green', `${mode}/${id}: a green ends only after it started`);
      }
      last.set(id, t);
    });
    for (let i = 0; i < 600; i++) engine.step(1);
    assert.ok(changes > 20, `${mode}: phases change (${changes})`);
  }
});

test('R11: green wave — favoured green start times differ by the preset offsets', () => {
  for (const corridor of Object.keys(GREEN_WAVE_PRESETS) as GreenWaveCorridorId[]) {
    const engine = new PalmaTrafficEngine(false, { seed: 9, now: fixedNow });
    engine.setMode('green-wave', corridor);
    const plan = GREEN_WAVE_PRESETS[corridor].plan;
    const schedules = engine.getGreenWaveSchedules();
    const cycles = new Set(Object.values(schedules).map((s) => s.cycleSec));
    assert.equal(cycles.size, 1, `${corridor}: one common cycle`);
    const cycle = [...cycles][0];
    const starts = new Map<string, number[]>();
    engine.onSignalTransition((id, t) => {
      if (t.kind === 'green' && plan[id] && t.toPhase === plan[id].favoredPhaseIndex) {
        starts.set(id, [...(starts.get(id) ?? []), t.atSec]);
      }
    });
    for (let i = 0; i < 6 * cycle; i++) engine.step(1);
    const ids = Object.keys(plan);
    const reference = ids.find((id) => plan[id].offset === 0)!;
    // After two warm-up cycles every node runs on the common clock.
    const refStart = starts.get(reference)!.filter((t) => t > 2 * cycle)[0];
    for (const id of ids) {
      const nodeStarts = starts.get(id)!.filter((t) => t > 2 * cycle);
      assert.ok(nodeStarts.length >= 2, `${corridor}/${id}: favoured green starts every cycle`);
      for (const start of nodeStarts) {
        const diff = (((start - refStart) % cycle) + cycle) % cycle;
        assert.equal(diff, plan[id].offset % cycle, `${corridor}/${id}: offset`);
      }
      assert.equal(nodeStarts[1] - nodeStarts[0], cycle, `${corridor}/${id}: common cycle`);
    }
  }
});

test('R11/T5: manual fixed time runs each node on its own cycle clock shifted by cycleOffsetSeconds', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 9, now: fixedNow });
  const startsOf = (id: string) => {
    const starts: number[] = [];
    engine.onSignalTransition((nodeId, t) => {
      if (nodeId === id && t.kind === 'green' && t.toPhase === 0) starts.push(t.atSec);
    });
    return starts;
  };
  const node = () => engine.getState().intersections.find((n) => n.id === 'pm-arago')!;
  const cycle = node().phases.reduce((acc, p) => acc + p.greenSeconds + AMBER_SEC + node().actuation!.allRedSec, 0);
  let starts = startsOf('pm-arago');
  for (let i = 0; i < 3 * cycle; i++) engine.step(1);
  assert.ok(starts.length >= 2);
  for (const t of starts) assert.equal(((t - node().cycleOffsetSeconds) % cycle + cycle) % cycle, 0);

  engine.updateIntersectionTiming('pm-arago', { cycleOffsetSeconds: node().cycleOffsetSeconds + 17 });
  starts = startsOf('pm-arago');
  for (let i = 0; i < 4 * cycle; i++) engine.step(1);
  const late = starts.filter((t) => t > engine.getState().tick - 2 * cycle);
  assert.ok(late.length >= 1);
  for (const t of late) assert.equal(((t - node().cycleOffsetSeconds) % cycle + cycle) % cycle, 0, 'new offset applies');
});

test('R12: timing endpoint clamps gap / all-red / max red and rejects non-numeric values', async () => {
  const engine = new PalmaTrafficEngine(false, { seed: 3, now: fixedNow });
  await withServer(engine, async (post) => {
    const high = await post('/api/intersections/pm-arago/timing', { gapSec: 99, allRedSec: 9, maxRedSec: 1000 });
    assert.equal(high.status, 200);
    assert.deepEqual((high.json.intersection as IntersectionNode).actuation, { gapSec: 10, allRedSec: 5, maxRedSec: 300 });
    const low = await post('/api/intersections/pm-arago/timing', { gapSec: 0, allRedSec: -2, maxRedSec: 1 });
    assert.deepEqual((low.json.intersection as IntersectionNode).actuation, { gapSec: 1, allRedSec: 0, maxRedSec: 30 });
    const partial = await post('/api/intersections/pm-arago/timing', { gapSec: 4.5 });
    assert.deepEqual((partial.json.intersection as IntersectionNode).actuation, { gapSec: 4.5, allRedSec: 0, maxRedSec: 30 });
    for (const bad of [{ gapSec: 'x' }, { allRedSec: null }, { maxRedSec: [120] }, { gapSec: '3' }]) {
      const res = await post('/api/intersections/pm-arago/timing', bad);
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
  });
  const node = engine.getState().intersections.find((n) => n.id === 'pm-arago')!;
  assert.deepEqual(node.actuation, { gapSec: 4.5, allRedSec: 0, maxRedSec: 30 });
});

test('R13: 2 h morning-peak at 1.5× demand keeps every red wait within max red + max green + clearance', () => {
  for (const mode of ['actuated', 'adaptive'] as const) {
    const intersections = createInitialIntersections();
    for (const node of intersections) for (const phase of node.phases) phase.inflowPerMin *= 1.5;
    const engine = new PalmaTrafficEngine(false, {
      seed: 7,
      now: fixedNow,
      network: {
        intersections,
        segments: createInitialSegments(),
        panels: createInitialPanels(),
        overrides: NETWORK_FLOW_OVERRIDES,
      },
    });
    engine.setScenario('morning-peak');
    engine.setMode(mode);
    const nodes = new Map(engine.getState().intersections.map((n) => [n.id, n]));
    const bound = (node: IntersectionNode) =>
      node.actuation!.maxRedSec + Math.max(...node.phases.map((p) => p.maxGreenSeconds)) + AMBER_SEC + node.actuation!.allRedSec;
    let served = 0;
    engine.onSignalTransition((id, t) => {
      if (t.kind !== 'green') return;
      served++;
      const node = nodes.get(id)!;
      assert.ok(t.waitedSec! <= bound(node), `${mode}/${id} phase ${t.toPhase} waited ${t.waitedSec}s > ${bound(node)}s`);
    });
    for (let i = 0; i < 7200; i++) engine.step(1);
    assert.ok(served > 1000, `${mode}: signals keep switching`);
    for (const node of engine.getState().intersections) {
      for (const wait of node.redWaitSeconds ?? []) assert.ok(wait <= bound(node), `${mode}/${node.id}: open wait ${wait}s`);
    }
  }
});

/** Colour and phase of every node, keyed by id. */
function signalSnapshot(engine: PalmaTrafficEngine): Map<string, { color: string; phase: number }> {
  return new Map(engine.getState().intersections.map((n) => [n.id, { color: n.signalColor, phase: n.activePhaseIndex }]));
}

/** No node may go from one green phase to a different green phase without AMBER → ALL_RED in between. */
function assertNoInstantSwitch(
  before: Map<string, { color: string; phase: number }>,
  after: Map<string, { color: string; phase: number }>,
  label: string
): void {
  for (const [id, a] of after) {
    const b = before.get(id)!;
    if (b.color === 'GREEN' && a.color === 'GREEN') assert.equal(a.phase, b.phase, `${label}: ${id} switched green ${b.phase}→${a.phase} instantly`);
    if (b.color === 'AMBER') assert.ok(a.color !== 'GREEN' || a.phase === b.phase, `${label}: ${id} skipped ALL_RED`);
  }
}

test('R8: operator priority goes AMBER 3 s → ALL_RED → requested green and holds it', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 3, now: fixedNow });
  engine.step(5);
  const node = engine.getState().intersections.find((n) => n.signalColor === 'GREEN' && n.phases.length >= 2)!;
  const target = (node.activePhaseIndex + 1) % node.phases.length;
  const updated = engine.updateIntersectionTiming(node.id, { activePhaseIndex: target })!;
  assert.equal(updated.signalColor, 'AMBER', 'no instant switch');
  assert.equal(updated.activePhaseIndex, node.activePhaseIndex);
  assert.equal(updated.requestedPhaseIndex, target);
  const allRed = updated.actuation!.allRedSec;
  const seq: string[] = [];
  for (let t = 0; t < AMBER_SEC + allRed + 3; t++) {
    engine.step(1);
    const n = engine.getState().intersections.find((x) => x.id === node.id)!;
    seq.push(`${n.signalColor}:${n.activePhaseIndex}`);
  }
  const from = node.activePhaseIndex;
  assert.deepEqual(seq, [
    ...Array(AMBER_SEC - 1).fill(`AMBER:${from}`),
    ...Array(allRed).fill(`ALL_RED:${from}`),
    ...Array(4).fill(`GREEN:${target}`),
  ]);
});

test('R8: flush, green wave, global optimisation and planner actions never switch a green instantly', async () => {
  const { applyActions } = await import('../planner/applier.js');
  const engine = new PalmaTrafficEngine(false, { seed: 5, now: fixedNow });
  engine.step(30);
  const commands: Array<[string, () => void]> = [
    ...engine.getState().intersections.map((n): [string, () => void] => [`flush ${n.id}`, () => engine.triggerBottleneckFlush(n.id)]),
    ...(Object.keys(GREEN_WAVE_PRESETS) as GreenWaveCorridorId[]).map((c): [string, () => void] => [`green-wave ${c}`, () => engine.setMode('green-wave', c)]),
    ['optimise', () => engine.optimizeBottlenecks()],
    [
      'planner flush + green wave',
      () =>
        applyActions(engine, [
          { kind: 'signal-plan', nodeId: engine.getState().intersections[0].id, greens: {}, flush: true },
          { kind: 'green-wave', corridorId: Object.keys(GREEN_WAVE_PRESETS)[0] as GreenWaveCorridorId },
        ]),
    ],
  ];
  let requested = 0;
  for (const [label, run] of commands) {
    const before = signalSnapshot(engine);
    run();
    const after = signalSnapshot(engine);
    assertNoInstantSwitch(before, after, label);
    requested += engine.getState().intersections.filter((n) => n.requestedPhaseIndex !== undefined).length;
    let prev = after;
    for (let t = 0; t < 7; t++) {
      engine.step(1);
      const next = signalSnapshot(engine);
      assertNoInstantSwitch(prev, next, `${label} +${t + 1}s`);
      prev = next;
    }
  }
  assert.ok(requested > 0, 'some command had to request a different phase');
});
