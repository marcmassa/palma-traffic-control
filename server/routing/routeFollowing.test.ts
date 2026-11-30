import assert from 'node:assert/strict';
import test from 'node:test';
import { followMovements, routeFollowingOverrides } from '../network/diversion.js';
import { buildGraph, type RoadGraph } from '../network/graph.js';
import { seedNetwork } from '../network/seed.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { routeFollowSeed } from './testNetworks.js';

const fixedNow = () => Date.UTC(2026, 10, 28, 8, 0, 0);
const ROUTE = ['s-a', 'a-c', 'c-t'];

function engineWithClosure(): PalmaTrafficEngine {
  const engine = new PalmaTrafficEngine(false, { now: fixedNow, network: routeFollowSeed(), strictConservation: true });
  for (let t = 0; t < 300; t++) engine.step(1);
  engine.createIncident({ linkId: 'x-t', type: 'closure', capacityFactor: 0 });
  return engine;
}

function graphOf(engine: PalmaTrafficEngine): RoadGraph {
  return engine['graph'];
}

function inflow(engine: PalmaTrafficEngine): Record<string, number> {
  return Object.fromEntries(engine.getState().segments.map((s) => [s.id, s.inflowPerMin]));
}

/** Steps `sec` seconds and checks vehicle conservation after every tick. */
function stepConserving(engine: PalmaTrafficEngine, sec: number): void {
  for (let t = 0; t < sec; t++) {
    engine.step(1);
    const totals = engine.getTotals();
    assert.ok(Math.abs(totals.entered - totals.inNetwork - totals.exited) < 1e-6, `conservation at tick ${t}`);
  }
}

test('route-following: followMovements keeps ratios valid, summing to 1, and sends the share to the route link', () => {
  const base = [
    { toLinkId: 'a-c', ratio: 0.475 },
    { toLinkId: 'a-d', ratio: 0.475 },
    { toLinkId: null, ratio: 0.05 },
  ];
  const next = followMovements(base, 'a-c', 0.4);
  const sum = next.reduce((acc, m) => acc + m.ratio, 0);
  assert.ok(Math.abs(sum - 1) < 1e-12);
  assert.ok(next.every((m) => m.ratio >= 0));
  assert.ok(Math.abs(next.find((m) => m.toLinkId === 'a-c')!.ratio - (0.4 + 0.6 * 0.475)) < 1e-12);
  assert.ok(Math.abs(next.find((m) => m.toLinkId === 'a-d')!.ratio - 0.6 * 0.475) < 1e-12);
  // Out-of-range shares are clamped; a missing route movement is added.
  const all = followMovements(base, 'a-x', 7);
  assert.equal(all.find((m) => m.toLinkId === 'a-x')!.ratio, 1);
  assert.deepEqual(base[0], { toLinkId: 'a-c', ratio: 0.475 }, 'input not mutated');
});

test('route-following: with a 3-link advertised route, flow on links 2 and 3 rises vs no plan; conservation every tick', () => {
  const none = engineWithClosure();
  const withPlan = engineWithClosure();
  const plan = withPlan.createPlan('x-t');
  const setting = plan.settings.find((s) => s.panelId === 'pmv-s')!;
  assert.ok(setting.diversionPct > 0);
  assert.deepEqual(plan.alternatives.find((r) => r.id === setting.advertisedRouteId)!.linkIds, ROUTE);
  assert.equal(withPlan.applyPlan(plan.id), 'ok');

  stepConserving(none, 600);
  stepConserving(withPlan, 600);
  const a = inflow(none);
  const b = inflow(withPlan);
  assert.ok(b['a-c'] > a['a-c'] * 1.5, `link 2: ${b['a-c']} vs ${a['a-c']}`);
  assert.ok(b['c-t'] > a['c-t'] * 2, `link 3: ${b['c-t']} vs ${a['c-t']}`);
  // The diverted vehicles keep to the route: the branches off it get no more than without the plan.
  assert.ok(b['a-d'] <= a['a-d'] * 1.05, `A → D: ${b['a-d']} vs ${a['a-d']}`);
  assert.ok(b['c-e'] <= a['c-e'] * 1.05, `C → E: ${b['c-e']} vs ${a['c-e']}`);
  // Default ratios alone would split A's discharge evenly between A → C and A → D.
  assert.ok(b['a-c'] > 2 * b['a-d']);
});

test('route-following: revert restores the default ratios exactly; clone keeps determinism', () => {
  const engine = engineWithClosure();
  const defaults = structuredClone([...graphOf(engine).movements]);
  const plan = engine.createPlan('x-t');
  assert.equal(engine.applyPlan(plan.id), 'ok');
  stepConserving(engine, 120);

  // A clone taken mid-plan steps identically to the original.
  const copy = engine.clone();
  stepConserving(engine, 60);
  stepConserving(copy, 60);
  assert.deepEqual(copy.getTotals(), engine.getTotals());
  assert.equal(JSON.stringify(copy.getState().segments), JSON.stringify(engine.getState().segments));

  assert.equal(engine.revertPlan(plan.id), 'ok');
  assert.deepEqual([...graphOf(engine).movements], defaults, 'graph ratios never changed');
  assert.equal(engine['routeFollows'](engine['panels']).length, 0, 'no route followed after revert');
  engine.step(1);
  assert.deepEqual(engine['routeDiverted'], {}, 'no diverted vehicles tracked after revert');
  // After revert A discharges by its default ratios again (even split).
  stepConserving(engine, 600);
  const after = inflow(engine);
  assert.ok(Math.abs(after['a-c'] - after['a-d']) < 1e-6, `A splits evenly again: ${after['a-c']} vs ${after['a-d']}`);
});

test('route-following: routeFollowingOverrides sends the diverted part of the phase queue along the route', () => {
  const graph = buildGraph(seedNetwork(routeFollowSeed()));
  assert.equal(routeFollowingOverrides(graph, new Map(), [], () => 0).size, 0);
  const routes = [{ panelId: 'pmv-s', linkIds: ROUTE }];
  // No diverted vehicles tracked → default ratios.
  assert.equal(routeFollowingOverrides(graph, new Map(), routes, () => 0).size, 0);
  // 10 of 20 vehicles queued on S → A are diverted; A's phase queue is those 20 → half follows.
  graph.links.get('s-a')!.queuedVeh = 20;
  const out = routeFollowingOverrides(graph, new Map(), routes, (id) => (id === 's-a' ? 10 : 0));
  const atA = out.get('a:0')!;
  const toC = atA.find((m) => m.toLinkId === 'a-c')!;
  assert.ok(Math.abs(toC.ratio - (0.5 + 0.5 * 0.475)) < 1e-12);
  assert.ok(Math.abs(toC.followedRatio! - 0.5) < 1e-12);
  assert.ok(Math.abs(atA.reduce((acc, m) => acc + m.ratio, 0) - 1) < 1e-12);
  assert.equal(out.has('c:0'), false, 'nothing diverted on A → C yet');
  assert.equal(graph.movements.get('a:0')!.find((m) => m.toLinkId === 'a-c')!.ratio, 0.475, 'graph ratios unchanged');
});

test('route-following: a road-vector redirection route set on a panel is followed, and dropped by the next plain update', () => {
  const plain = engineWithClosure();
  const routed = engineWithClosure();
  plain.updatePanel('pmv-s', { diversionPct: 60, autoBalance: false });
  routed.updatePanel('pmv-s', { diversionPct: 60, autoBalance: false, routeLinkIds: ROUTE });
  assert.deepEqual(routed.getPanelRoute('pmv-s'), ROUTE);
  // A route that does not start with the panel's alternative or is not a chain is ignored.
  const bad = engineWithClosure();
  bad.updatePanel('pmv-s', { diversionPct: 60, routeLinkIds: ['s-a', 'c-t'] });
  assert.equal(bad.getPanelRoute('pmv-s'), undefined);

  stepConserving(plain, 600);
  stepConserving(routed, 600);
  assert.ok(inflow(routed)['c-t'] > inflow(plain)['c-t'] * 1.5);

  routed.updatePanel('pmv-s', { diversionPct: 60 });
  assert.equal(routed.getPanelRoute('pmv-s'), undefined);
});
