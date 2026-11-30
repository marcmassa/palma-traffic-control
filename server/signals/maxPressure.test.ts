/** FEAT-003 max-pressure tests against a real FEAT-002 graph (R9, R10). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { enterLink } from '../network/flow.js';
import { buildGraph, type LinkState, type NetworkData } from '../network/graph.js';
import { createDetectorState, phaseDemand } from './detectors.js';
import { bestPressurePhase, maxPressureController, phasePressure } from './maxPressure.js';
import { makeNode } from './testkit.js';

/** A has three phases: p0 → link ab, p1 → link ac, p2 → local exit. B and C exit everything. */
function network(queues: [number, number, number]): NetworkData {
  const a = makeNode('a', [{ min: 10, max: 60 }, { min: 10, max: 60 }, { min: 10, max: 60 }]);
  const b = makeNode('b', [{ min: 10, max: 60 }]);
  const c = makeNode('c', [{ min: 10, max: 60 }]);
  const link = (id: string, toId: string) => ({
    id,
    fromId: 'a',
    toId,
    fromPhaseIndex: id === 'ab' ? 0 : 1,
    toPhaseIndex: 0,
    lengthMeters: 70,
    lanes: 1,
    freeFlowSec: 10,
    capacityVehPerMin: 30,
  });
  return {
    nodes: [a, b, c],
    links: [link('ab', 'b'), link('ac', 'c')],
    movements: [
      { nodeId: 'a', phaseIndex: 0, movements: [{ toLinkId: 'ab', ratio: 1 }] },
      { nodeId: 'a', phaseIndex: 1, movements: [{ toLinkId: 'ac', ratio: 1 }] },
      { nodeId: 'a', phaseIndex: 2, movements: [{ toLinkId: null, ratio: 1 }] },
      { nodeId: 'b', phaseIndex: 0, movements: [{ toLinkId: null, ratio: 1 }] },
      { nodeId: 'c', phaseIndex: 0, movements: [{ toLinkId: null, ratio: 1 }] },
    ],
    origins: [],
    demand: [],
    phaseLocals: queues.map((q, i) => ({ nodeId: 'a', phaseIndex: i, storageVeh: 200, initialQueued: q })),
  };
}

test('R9: pressure = Σ ratio × (phase queue − vehicles on the downstream link)', () => {
  const graph = buildGraph(network([20, 12, 3]));
  enterLink(graph.links.get('ab') as LinkState, 6, 0, 10);
  const p0 = phasePressure(graph, graph.movements.get('a:0')!, 20);
  const p2 = phasePressure(graph, graph.movements.get('a:2')!, 3);
  assert.equal(p0.pressure, 14);
  assert.equal(p0.downstreamFull, false);
  assert.equal(p2.pressure, 3, 'a local exit has an empty downstream');
});

test('R9: adaptive gives the next green to the phase with the highest pressure', () => {
  const graph = buildGraph(network([20, 12, 3]));
  const node = graph.nodes.get('a')!;
  enterLink(graph.links.get('ab') as LinkState, 9, 0, 10); // p0 pressure 11, p1 pressure 12
  node.activePhaseIndex = 2;
  node.signalColor = 'ALL_RED';
  const demand = phaseDemand(graph, node, createDetectorState(graph, node), [0, 0, 0]);
  assert.equal(demand[0].pressure, 11);
  assert.equal(demand[1].pressure, 12);
  const next = maxPressureController.nextPhase(node, demand, { params: node.actuation!, nowSec: 0 }, 'pressure');
  assert.deepEqual(next, { index: 1, reason: 'pressure' });
});

test('R10: adaptive never picks a phase whose downstream links are all full while another can discharge', () => {
  const graph = buildGraph(network([60, 5, 0]));
  const node = graph.nodes.get('a')!;
  const ab = graph.links.get('ab') as LinkState;
  enterLink(ab, ab.storageVeh, 0, 10); // ab full: p0 has the largest queue but cannot discharge
  node.activePhaseIndex = 2;
  node.signalColor = 'ALL_RED';
  const demand = phaseDemand(graph, node, createDetectorState(graph, node), [0, 0, 0]);
  assert.equal(demand[0].downstreamFull, true);
  assert.ok(demand[0].pressure > demand[1].pressure, 'p0 would win on pressure alone');
  assert.equal(bestPressurePhase(demand, 2), 1);
  assert.equal(maxPressureController.nextPhase(node, demand, { params: node.actuation!, nowSec: 0 }, 'pressure').index, 1);

  // Green on p1 with p0 still blocked: the decision keeps p1 rather than switching into the full link.
  node.activePhaseIndex = 1;
  node.signalColor = 'GREEN';
  assert.equal(maxPressureController.shouldEndGreen(node, demand, 20, { params: node.actuation!, nowSec: 20 }), null);
});

test('R10: when every phase with demand is blocked, the longest wait is served (no deadlock)', () => {
  const graph = buildGraph(network([30, 30, 0]));
  const node = graph.nodes.get('a')!;
  for (const id of ['ab', 'ac']) {
    const link = graph.links.get(id) as LinkState;
    enterLink(link, link.storageVeh, 0, 10);
  }
  node.activePhaseIndex = 2;
  node.signalColor = 'ALL_RED';
  const demand = phaseDemand(graph, node, createDetectorState(graph, node), [10, 50, 0]);
  assert.deepEqual(
    maxPressureController.nextPhase(node, demand, { params: node.actuation!, nowSec: 0 }, 'pressure'),
    { index: 1, reason: 'max-red' }
  );
});
