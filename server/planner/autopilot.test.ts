import assert from 'node:assert/strict';
import test from 'node:test';
import type { CorridorSegment, DynamicMessagePanel } from '../../shared/types.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { Autopilot, generateCandidates, simulate } from './autopilot.js';
import { bfsUpstream, buildRoadVectors, dfsAlternatives, promoteRedirections } from './roadVectors.js';

function seg(
  id: string,
  fromId: string,
  toId: string,
  from: [number, number],
  to: [number, number],
  travelTimeSec: number,
  currentLoadPct: number
): CorridorSegment {
  return {
    id,
    name: id,
    scope: 'urban',
    fromId,
    toId,
    fromPhaseIndex: 0,
    toPhaseIndex: 0,
    path: [
      { lat: from[0], lng: from[1] },
      { lat: to[0], lng: to[1] },
    ],
    capacityVehPerMin: 40,
    currentLoadPct,
    avgSpeedKmh: 30,
    travelTimeSec,
    freeFlowTimeSec: travelTimeSec,
  };
}

// A → B → X(bottleneck) → D, with a detour A → C → D and an upstream feeder S → A.
const NET = [
  seg('s-a', 'S', 'A', [39.55, 2.6], [39.56, 2.6], 60, 40),
  seg('a-b', 'A', 'B', [39.56, 2.6], [39.57, 2.6], 120, 70),
  seg('b-x', 'B', 'X', [39.57, 2.6], [39.58, 2.6], 300, 95),
  seg('x-d', 'X', 'D', [39.58, 2.6], [39.59, 2.6], 60, 50),
  seg('a-c', 'A', 'C', [39.56, 2.6], [39.57, 2.61], 90, 20),
  seg('c-d', 'C', 'D', [39.57, 2.61], [39.59, 2.6], 120, 25),
];

function panel(primary: string, alt: string): DynamicMessagePanel {
  return {
    id: 'pmv-test',
    code: 'PMV-T',
    name: 'test',
    locationName: 'test',
    lat: 39.56,
    lng: 2.6,
    sourceNodeId: 'A',
    primarySegmentId: primary,
    primaryLabel: 'primary',
    alternativeSegmentId: alt,
    alternativeLabel: 'alt',
    diversionPct: 0,
    maxDiversionPct: 70,
    recommendedDiversionPct: 0,
    autoBalance: false,
    activeMessage: '',
  };
}

test('road vectors carry heading and adjacency', () => {
  const g = buildRoadVectors(NET);
  assert.equal(g.vectors.get('b-x')?.heading, 'N');
  assert.deepEqual(
    (g.out.get('A') ?? []).map((v) => v.segmentId).sort(),
    ['a-b', 'a-c']
  );
});

test('BFS upstream returns layers by distance to the bottleneck', () => {
  const layers = bfsUpstream(buildRoadVectors(NET), 'X', 3);
  assert.deepEqual(layers[0].segmentIds, ['b-x']);
  assert.deepEqual(layers[1].segmentIds, ['a-b']);
  assert.deepEqual(layers[2].segmentIds, ['s-a']);
});

test('DFS finds alternatives that avoid the congested link and the bottleneck node', () => {
  const g = buildRoadVectors(NET);
  const paths = dfsAlternatives(g, 'A', new Set(['D']), 'b-x', 'X');
  assert.equal(paths.length, 1);
  assert.deepEqual(paths[0].segmentIds, ['a-c', 'c-d']);
  assert.equal(paths[0].travelSec, 210);
  for (const p of paths) assert.ok(!p.segmentIds.includes('b-x'));
});

test('promoteRedirections promotes a panel whose alternative starts a faster DFS path, capped by spare capacity', () => {
  const g = buildRoadVectors(NET);
  const [r] = promoteRedirections(g, 'X', [panel('a-b', 'a-c')]);
  assert.ok(r, 'redirection promoted');
  assert.equal(r.panelId, 'pmv-test');
  assert.equal(r.upstreamDepth, 1);
  assert.ok(r.savingSec >= 60);
  assert.ok(r.diversionPct > 0 && r.diversionPct <= 70);
  // 80 % of the tightest spare capacity on the detour (c-d: 40 × 0.75 = 30 veh/min)
  const primaryFlow = 40 * 0.7; // capacity × max(0.3, load)
  assert.ok((r.diversionPct / 100) * primaryFlow <= 0.8 * 30 + 1e-9);
});

test('node saturation marks an approach as congested even when the link itself is empty', () => {
  const quiet = NET.map((s) => (s.id === 'b-x' ? { ...s, currentLoadPct: 10 } : s));
  const g = buildRoadVectors(quiet);
  assert.equal(promoteRedirections(g, 'X', [panel('a-b', 'a-c')]).length, 0);
  assert.equal(promoteRedirections(g, 'X', [panel('a-b', 'a-c')], 3, 95).length, 1);
});

test('promoteRedirections rejects a panel whose alternative is not on any detour', () => {
  const g = buildRoadVectors(NET);
  assert.equal(promoteRedirections(g, 'X', [panel('a-b', 'x-d')]).length, 0);
});

test('evaluation on clones does not change the live engine and is deterministic', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 7 });
  for (let i = 0; i < 60; i++) engine.step(1);
  const before = JSON.stringify(engine.getState());
  const node = engine.getState().intersections.find((n) => n.isBottleneck)!;
  const plan = generateCandidates(engine, node)[0];
  const a = simulate(engine, plan.actions, 300);
  const b = simulate(engine, plan.actions, 300);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(engine.getState()), before);
});

test('autopilot applies a plan only when it beats doing nothing, and publishes its decision', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 3 });
  const pilot = new Autopilot({ enabled: true, horizonSec: 300, decisionEverySec: 60, maxBottlenecks: 1 });
  for (let i = 0; i < 120; i++) {
    engine.step(1);
    pilot.tick(engine);
  }
  const status = pilot.getStatus();
  assert.ok(status.lastDecision, 'a decision was taken');
  if (status.applied > 0) {
    assert.ok(engine.getState().events.some((e) => e.message.startsWith('Piloto automático')));
  }
});

test('autopilot stays idle when disabled and after a manual change', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 3 });
  const off = new Autopilot({ enabled: false });
  for (let i = 0; i < 120; i++) {
    engine.step(1);
    off.tick(engine);
  }
  assert.equal(off.getStatus().applied, 0);

  const pilot = new Autopilot({ enabled: true, horizonSec: 300 });
  pilot.noteManualChange(engine.getState().tick);
  for (let i = 0; i < 120; i++) {
    engine.step(1);
    pilot.tick(engine);
  }
  assert.equal(pilot.getStatus().applied, 0);
  assert.match(pilot.getStatus().lastDecision?.summary ?? '', /manual/);
});

test('autopilot rolls back a plan whose measured cost exceeds the prediction', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 5 });
  for (let i = 0; i < 60; i++) engine.step(1);
  const pilot = new Autopilot({
    enabled: true,
    horizonSec: 300,
    rollbackAfterSec: 120,
    minImprovement: -1, // force applying the best candidate
    rollbackTolerance: -0.99, // any measurement counts as worse than predicted
    maxBottlenecks: 1,
  });
  for (let i = 0; i < 400; i++) {
    engine.step(1);
    pilot.tick(engine);
  }
  const s = pilot.getStatus();
  assert.ok(s.applied >= 1);
  assert.ok(s.rolledBack >= 1);
  assert.ok(engine.getState().events.some((e) => e.message.includes('revierte')));
});
