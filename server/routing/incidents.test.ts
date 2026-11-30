import assert from 'node:assert/strict';
import test from 'node:test';
import { countNetwork, type FlowContext, stepFlow } from '../network/flow.js';
import { buildGraph, type NetworkData, type RoadGraph } from '../network/graph.js';
import { SeededRng } from '../network/rng.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import {
  addIncident,
  capacityFactorOf,
  createIncidentStore,
  expireIncidents,
  type IncidentStore,
  limitIncidentLinks,
  removeIncident,
} from './incidents.js';
import { testLink, testNode, twoPanelSeed } from './testNetworks.js';

const fixedNow = () => Date.UTC(2026, 10, 28, 8, 0, 0);

/** b listed first, so the link's stop line discharges before its upstream node in every step. */
function corridor(): NetworkData {
  return {
    nodes: [testNode('b'), testNode('a')],
    links: [testLink('L', 'a', 'b', 30, { capacityVehPerMin: 30, lengthMeters: 700 })],
    movements: [
      { nodeId: 'a', phaseIndex: 0, movements: [{ toLinkId: 'L', ratio: 1 }] },
      { nodeId: 'b', phaseIndex: 0, movements: [{ toLinkId: null, ratio: 1 }] },
    ],
    origins: [],
    demand: [],
    phaseLocals: [{ nodeId: 'a', phaseIndex: 0, storageVeh: 100_000, initialQueued: 50_000 }],
  };
}

/** Outflow of L per minute over the last `measure` of `total` seconds. */
function outflowPerMin(graph: RoadGraph, store: IncidentStore, total: number, measure: number): number {
  let out = 0;
  for (let t = 1; t <= total; t++) {
    const limiter = limitIncidentLinks(graph, store, t, 1);
    const ctx: FlowContext = {
      nowSec: t,
      rng: new SeededRng(1),
      waveAmplitude: 0,
      demandMultiplier: () => 1,
      // Node a discharges exactly the link capacity (30/min); b drains freely.
      dischargeCapacity: (node, _p, dt) => ((node.id === 'a' ? 30 : 120) * dt) / 60,
      movementsFor: (key) => {
        limiter.beforeDischarge(key.slice(0, key.lastIndexOf(':')));
        return undefined;
      },
    };
    const before = countNetwork(graph).inNetwork;
    const result = stepFlow(graph, ctx, 1);
    limiter.restore();
    assert.ok(Math.abs(before - result.exited - countNetwork(graph).inNetwork) < 1e-6, 'vehicles conserved');
    if (t > total - measure) out += result.linkOutflow.get('L') ?? 0;
  }
  return (out / measure) * 60;
}

// T12 — R5
test('R5: an incident at half capacity halves the link outflow; a closure stops its inflow', () => {
  const base = buildGraph(corridor());
  const baseline = outflowPerMin(base, createIncidentStore(), 900, 300);
  assert.ok(Math.abs(baseline - 30) < 0.5, `baseline ${baseline}`);

  const halved = buildGraph(corridor());
  const store = createIncidentStore();
  addIncident(store, { linkId: 'L', type: 'capacity', capacityFactor: 0.5 }, 0);
  const reduced = outflowPerMin(halved, store, 900, 300);
  assert.ok(Math.abs(reduced / baseline - 0.5) < 0.02, `reduced ${reduced} vs ${baseline}`);
  // Storage is restored after every step.
  assert.equal(halved.links.get('L')!.storageVeh, base.links.get('L')!.storageVeh);

  const closedGraph = buildGraph(corridor());
  const closed = createIncidentStore();
  addIncident(closed, { linkId: 'L', type: 'closure', capacityFactor: 0.7 }, 0);
  assert.equal(capacityFactorOf(closed, 'L'), 0);
  assert.equal(outflowPerMin(closedGraph, closed, 300, 200), 0);
});

test('R5/R6: store creates, removes and expires incidents on the simulated clock', () => {
  const store = createIncidentStore();
  const a = addIncident(store, { linkId: 'L', type: 'capacity', capacityFactor: 0.4, durationMin: 2 }, 100);
  const b = addIncident(store, { linkId: 'M', type: 'closure', capacityFactor: 1 }, 100);
  assert.equal(a.endsAtSimSec, 220);
  assert.equal(b.endsAtSimSec, undefined);
  assert.equal(capacityFactorOf(store, 'L'), 0.4);
  assert.deepEqual(expireIncidents(store, 219), []);
  assert.deepEqual(
    expireIncidents(store, 220).map((i) => i.id),
    [a.id]
  );
  assert.equal(capacityFactorOf(store, 'L'), 1);
  assert.equal(removeIncident(store, b.id)?.id, b.id);
  assert.equal(store.items.length, 0);
});

// T12 — R6 (engine level)
test('R6: the engine removes an incident when its end time passes and restores the link', () => {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow, network: twoPanelSeed(false), strictConservation: true });
  const graph = (engine as unknown as { graph: RoadGraph }).graph;
  const storage = graph.links.get('x-t')!.storageVeh;
  for (let t = 0; t < 30; t++) engine.step(1);
  const t0 = engine.getState().tick;
  const incident = engine.createIncident({ linkId: 'x-t', type: 'capacity', capacityFactor: 0.5, durationMin: 2 });
  assert.equal(incident.endsAtSimSec, t0 + 120);
  assert.equal(engine.getState().incidents?.length, 1);
  for (let t = 0; t < 119; t++) engine.step(1);
  assert.equal(engine.getState().tick, t0 + 119);
  assert.equal(engine.getIncidents().length, 1, 'still active one second before its end');
  engine.step(1);
  const state = engine.getState();
  assert.equal(state.incidents?.length, 0);
  assert.ok(state.events.some((e) => e.message.includes(incident.id) && e.message.includes('finalizada')));
  assert.equal(graph.links.get('x-t')!.storageVeh, storage);
  const totals = engine.getTotals();
  assert.ok(Math.abs(totals.entered - totals.inNetwork - totals.exited) < 1e-6);
});
