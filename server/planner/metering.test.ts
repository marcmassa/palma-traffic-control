/** FEAT-006 T10 — gateway metering caps an origin's release; the excess waits there, conserved (R2). */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { IntersectionNode } from '../../shared/types.js';
import { countNetwork, stepFlow } from '../network/flow.js';
import { buildGraph } from '../network/graph.js';
import { SeededRng } from '../network/rng.js';
import { smallEngine, stepN } from './testkit.js';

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

test('T10/R2: metering caps the origin release rate; held vehicles stay in the origin queue', () => {
  const graph = buildGraph({
    nodes: [node('a'), node('b')],
    links: [{ id: 'ab', fromId: 'a', toId: 'b', fromPhaseIndex: 0, toPhaseIndex: 0, lengthMeters: 2000, lanes: 2, freeFlowSec: 120, capacityVehPerMin: 30 }],
    movements: [
      { nodeId: 'a', phaseIndex: 0, movements: [{ toLinkId: 'ab', ratio: 1 }] },
      { nodeId: 'b', phaseIndex: 0, movements: [{ toLinkId: null, ratio: 1 }] },
    ],
    origins: [{ id: 'gw', nodeId: 'a', phaseIndex: 0, firstLinkId: 'ab' }],
    demand: [{ originId: 'gw', vehPerHour: 1800 }], // 30 veh/min
  });
  const rng = new SeededRng(1);
  let entered = 0;
  let exited = 0;
  let released = 0;
  for (let t = 1; t <= 60; t++) {
    const r = stepFlow(
      graph,
      {
        nowSec: t,
        rng,
        demandMultiplier: () => 1,
        dischargeCapacity: () => 0,
        waveAmplitude: 0,
        releaseCapPerMin: (o) => (o.id === 'gw' ? 6 : undefined),
      },
      1
    );
    entered += r.entered;
    exited += r.exited;
    released += r.linkInflow.get('ab') ?? 0;
    const counts = countNetwork(graph);
    assert.ok(Math.abs(entered - exited - counts.inNetwork) < 1e-6, 'conserved every step');
  }
  assert.ok(Math.abs(entered - 30) < 1e-6, '30 vehicles generated in one minute');
  assert.ok(Math.abs(released - 6) < 1e-6, `released ${released} in one minute at 6 veh/min`);
  const origin = graph.origins.get('gw');
  assert.ok(origin && Math.abs(origin.queuedVeh - (entered - released)) < 1e-6, 'the rest waits at the origin');
});

test('T10/R2: engine metering holds vehicles at the gateway for the plan, then releases them', () => {
  const free = smallEngine();
  const metered = smallEngine();
  assert.equal(metered.setMetering('local:s1:0', 2), true);
  assert.equal(metered.setMetering('no-such-origin', 2), false);
  stepN(free, 120);
  stepN(metered, 120);
  const q = (e: typeof free) => e.getState().originQueues?.['local:s1:0'] ?? 0;
  assert.ok(q(metered) > q(free) + 1, `metered origin queue ${q(metered)} > free ${q(free)}`);
  const t = metered.getTotals();
  assert.ok(Math.abs(t.entered - t.inNetwork - t.exited) < 1e-6, 'vehicles conserved');
  assert.deepEqual(metered.getState().metering, { 'local:s1:0': 2 });
  metered.setMetering('local:s1:0', undefined);
  assert.equal(metered.getState().metering, undefined);
});
