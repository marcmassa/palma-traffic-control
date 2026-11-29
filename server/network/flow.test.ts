import assert from 'node:assert/strict';
import test from 'node:test';
import type { IntersectionNode } from '../../shared/types.js';
import { divertMovements } from './diversion.js';
import { countNetwork, enterLink, type FlowContext, linkLoadPct, phaseQueue, stepFlow } from './flow.js';
import { buildGraph, type LinkSpec, type NetworkData, type RoadGraph } from './graph.js';
import { SeededRng } from './rng.js';

function node(id: string): IntersectionNode {
  return {
    id,
    code: id,
    name: id,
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
    remainingSeconds: 30,
    cycleOffsetSeconds: 0,
    flushRemainingSeconds: 0,
    phases: [
      {
        id: `${id}-p0`,
        name: 'P0',
        directionLabel: '',
        greenSeconds: 30,
        minGreenSeconds: 10,
        maxGreenSeconds: 60,
        queueVehicles: 0,
        inflowPerMin: 0,
        outflowPerMin: 60,
      },
    ],
  };
}

function link(id: string, fromId: string, toId: string, extra: Partial<LinkSpec> = {}): LinkSpec {
  return {
    id,
    fromId,
    toId,
    fromPhaseIndex: 0,
    toPhaseIndex: 0,
    lengthMeters: 700,
    lanes: 2,
    freeFlowSec: 30,
    capacityVehPerMin: 30,
    ...extra,
  };
}

/** A → (ab, ac) and exit; B and C exit everything. */
function forkNetwork(): NetworkData {
  return {
    nodes: [node('a'), node('b'), node('c')],
    links: [link('ab', 'a', 'b'), link('ac', 'a', 'c')],
    movements: [
      {
        nodeId: 'a',
        phaseIndex: 0,
        movements: [
          { toLinkId: 'ab', ratio: 0.5 },
          { toLinkId: 'ac', ratio: 0.3 },
          { toLinkId: null, ratio: 0.2 },
        ],
      },
      { nodeId: 'b', phaseIndex: 0, movements: [{ toLinkId: null, ratio: 1 }] },
      { nodeId: 'c', phaseIndex: 0, movements: [{ toLinkId: null, ratio: 1 }] },
    ],
    origins: [{ id: 'oa', nodeId: 'a', phaseIndex: 0 }],
    demand: [{ originId: 'oa', vehPerHour: 0 }],
    phaseLocals: [
      { nodeId: 'a', phaseIndex: 0, storageVeh: 500, initialQueued: 100 },
      { nodeId: 'b', phaseIndex: 0, storageVeh: 85 },
      { nodeId: 'c', phaseIndex: 0, storageVeh: 85 },
    ],
  };
}

function ctx(nowSec: number, capFor: (nodeId: string) => number, extra: Partial<FlowContext> = {}): FlowContext {
  return {
    nowSec,
    rng: new SeededRng(1),
    demandMultiplier: () => 1,
    dischargeCapacity: (n, _idx, dt) => capFor(n.id) * dt,
    waveAmplitude: 0,
    ...extra,
  };
}

function balance(graph: RoadGraph, entered: number, exited: number): number {
  return entered - countNetwork(graph).inNetwork - exited;
}

// T16 — R5
test('R5: discharge splits across movements in proportion to their ratios (1e-9)', () => {
  const graph = buildGraph(forkNetwork());
  const res = stepFlow(graph, ctx(1, (id) => (id === 'a' ? 10 : 0)), 1);
  assert.ok(Math.abs(res.discharged - 10) < 1e-9);
  assert.ok(Math.abs(res.linkInflow.get('ab')! - 5) < 1e-9);
  assert.ok(Math.abs(res.linkInflow.get('ac')! - 3) < 1e-9);
  assert.ok(Math.abs(res.exited - 2) < 1e-9);
  assert.ok(Math.abs(phaseQueue(graph, 'a:0') - 90) < 1e-9);
});

// T13 — R7, R8
test('R7/R8: a blocked downstream link (storage 0) never loses vehicles; they stay in the phase queue', () => {
  const graph = buildGraph(forkNetwork());
  graph.links.get('ab')!.storageVeh = 0;
  let entered = countNetwork(graph).inNetwork;
  let exited = 0;
  for (let t = 1; t <= 600; t++) {
    const res = stepFlow(graph, ctx(t, (id) => (id === 'a' ? 10 : 1)), 1);
    entered += res.entered;
    exited += res.exited;
    assert.ok(Math.abs(balance(graph, entered, exited)) < 1e-6);
    assert.equal(res.linkInflow.get('ab') ?? 0, 0);
  }
  // The share meant for the blocked link is still waiting at A.
  assert.ok(phaseQueue(graph, 'a:0') > 0);
  assert.equal(graph.links.get('ab')!.movingVeh + graph.links.get('ab')!.queuedVeh, 0);
});

test('R8: a green phase discharges only what fits in the downstream free storage', () => {
  const graph = buildGraph(forkNetwork());
  const ab = graph.links.get('ab')!;
  ab.storageVeh = 2; // fits 2 of the 5 vehicles wanted
  const res = stepFlow(graph, ctx(1, (id) => (id === 'a' ? 10 : 0)), 1);
  assert.ok(Math.abs(res.linkInflow.get('ab')! - 2) < 1e-9);
  assert.ok(Math.abs(phaseQueue(graph, 'a:0') - (100 - 2 - 3 - 2)) < 1e-9);
});

test('R7: a full local phase queue holds generated vehicles in the origin queue', () => {
  const data = forkNetwork();
  data.demand = [{ originId: 'oa', vehPerHour: 3600 }];
  data.phaseLocals![0] = { nodeId: 'a', phaseIndex: 0, storageVeh: 100, initialQueued: 100 };
  const graph = buildGraph(data);
  let entered = countNetwork(graph).inNetwork;
  for (let t = 1; t <= 10; t++) entered += stepFlow(graph, ctx(t, () => 0), 1).entered;
  assert.ok(Math.abs(graph.origins.get('oa')!.queuedVeh - 10) < 1e-9);
  assert.ok(Math.abs(balance(graph, entered, 0)) < 1e-9);
});

// T14 — R9
test('R9: while the first link of an origin is full, generated vehicles wait in the origin queue', () => {
  const data: NetworkData = {
    nodes: [node('a'), node('b')],
    links: [link('ab', 'a', 'b', { lanes: 1, lengthMeters: 70 })], // storage 10
    movements: [
      { nodeId: 'a', phaseIndex: 0, movements: [{ toLinkId: 'ab', ratio: 1 }] },
      { nodeId: 'b', phaseIndex: 0, movements: [{ toLinkId: null, ratio: 1 }] },
    ],
    origins: [{ id: 'gate', nodeId: 'a', phaseIndex: 0, firstLinkId: 'ab' }],
    demand: [{ originId: 'gate', vehPerHour: 3600 }],
    phaseLocals: [{ nodeId: 'b', phaseIndex: 0, storageVeh: 85 }],
  };
  const graph = buildGraph(data);
  let previous = 0;
  for (let t = 1; t <= 60; t++) {
    stepFlow(graph, ctx(t, () => 0), 1);
    const queued = graph.origins.get('gate')!.queuedVeh;
    if (t > 10) assert.ok(queued > previous, 'origin queue grows once the link is full');
    previous = queued;
  }
  const ab = graph.links.get('ab')!;
  assert.ok(Math.abs(ab.movingVeh + ab.queuedVeh - 10) < 1e-9);
  assert.ok(Math.abs(previous - 50) < 1e-9);
});

// T15 — R10
test('R10: a vehicle injected on an empty link reaches the stop line no earlier than free-flow time', () => {
  for (const freeFlowSec of [30, 30.5]) {
    const data = forkNetwork();
    data.links[0].freeFlowSec = freeFlowSec;
    data.phaseLocals![0].initialQueued = 0;
    const graph = buildGraph(data);
    const ab = graph.links.get('ab')!;
    enterLink(ab, 1, 0, ab.freeFlowSec);
    // Even a shorter requested travel time is clamped to free-flow.
    enterLink(ab, 1, 0, 1);
    let arrivedAt = -1;
    for (let t = 1; t <= 60 && arrivedAt < 0; t++) {
      stepFlow(graph, ctx(t, () => 0), 1);
      if (ab.queuedVeh > 0) arrivedAt = t;
    }
    assert.ok(arrivedAt >= freeFlowSec, `arrived at ${arrivedAt} with free-flow ${freeFlowSec}`);
    assert.equal(arrivedAt, Math.ceil(freeFlowSec));
    assert.ok(Math.abs(ab.queuedVeh - 2) < 1e-9);
  }
});

// T17 — R4 (flow level)
test('R4: generated vehicles = OD demand × scenario multiplier over 1 h within 1 %', () => {
  const data = forkNetwork();
  data.demand = [{ originId: 'oa', vehPerHour: 720 }];
  const graph = buildGraph(data);
  const rng = new SeededRng(7);
  let generated = 0;
  for (let t = 1; t <= 3600; t++) {
    generated += stepFlow(
      graph,
      { nowSec: t, rng, demandMultiplier: () => 1.5, dischargeCapacity: () => 100 },
      1
    ).entered;
  }
  assert.ok(Math.abs(generated - 720 * 1.5) / (720 * 1.5) < 0.01, `generated ${generated}`);
});

// T19 — R13 (pure)
test('R13: a 50 % diversion moves half of the primary movement ratio to the alternative', () => {
  const base = [
    { toLinkId: 'primary', ratio: 0.6 },
    { toLinkId: 'alt', ratio: 0.1 },
    { toLinkId: null, ratio: 0.3 },
  ];
  const next = divertMovements(base, 'primary', 'alt', 50);
  assert.ok(Math.abs(next[0].ratio - 0.3) < 1e-12);
  assert.ok(Math.abs(next[1].ratio - 0.4) < 1e-12);
  assert.ok(Math.abs(next[1].divertedRatio! - 0.3) < 1e-12);
  assert.equal(next[2].ratio, 0.3);
  assert.ok(Math.abs(next.reduce((a, m) => a + m.ratio, 0) - 1) < 1e-12);
  assert.equal(base[0].ratio, 0.6, 'base movements are not mutated');
});

// T18 — R12 (pure)
test('R12: corridor load rises with occupancy and flow, with no node-saturation input', () => {
  assert.ok(linkLoadPct(0.8, 10, 40) > linkLoadPct(0.4, 10, 40));
  assert.ok(linkLoadPct(0.4, 30, 40) > linkLoadPct(0.4, 10, 40));
  assert.equal(linkLoadPct(0, 0, 40), 0);
  assert.ok(Math.abs(linkLoadPct(0.5, 20, 40) - (0.6 * 0.5 + 0.4 * 0.5) * 100) < 1e-9);
  assert.equal(linkLoadPct.length, 3);
});

test('FEAT-001 R12: the link live/free-flow ratio scales its load (no node input)', () => {
  assert.ok(linkLoadPct(0.4, 10, 40, 2) > linkLoadPct(0.4, 10, 40));
  assert.ok(linkLoadPct(0.4, 10, 40, 0.8) < linkLoadPct(0.4, 10, 40));
  assert.equal(linkLoadPct(0.4, 10, 40, 1), linkLoadPct(0.4, 10, 40));
  assert.equal(linkLoadPct(0, 0, 40, 2.5), 0, 'an empty link stays empty');
  assert.equal(linkLoadPct(0.9, 40, 40, 2.5), 100, 'capped at 100 %');
});
