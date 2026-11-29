/** FEAT-012: congested area, bypass routes and diverted-flow caps (R1–R6). */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { DiversionPlan, DynamicMessagePanel } from '../../shared/types.js';
import { buildGraph, type NetworkData, type RoadGraph } from '../network/graph.js';
import { congestedArea, throughShare } from './area.js';
import {
  AREA_BYPASS_MAX_TIME_FACTOR,
  type AreaBypassMissing,
  type FlowSnapshot,
  isAreaBypassMissing,
  planAroundArea,
  rankAreaPanels,
  SPARE_CAPACITY_SHARE,
} from './planner.js';
import { kShortestRoutes } from './router.js';
import { gridNetwork, networkOf, testLink, testPanel } from './testNetworks.js';

function withSaturation(data: NetworkData, sat: Record<string, number>): NetworkData {
  for (const n of data.nodes) n.saturationPct = sat[n.id] ?? 0;
  return data;
}

const stateOf = (g: RoadGraph) => ({ intersections: [...g.nodes.values()] });

test('T8/R1: the area holds the bottleneck and saturated nodes within 2 links (both directions) only', () => {
  const g = buildGraph(
    withSaturation(
      networkOf(
        ['x', 'y', 'z', 'far', 'w', 'in1', 'in2'],
        [
          testLink('x-y', 'x', 'y', 60),
          testLink('y-z', 'y', 'z', 60),
          testLink('z-far', 'z', 'far', 60),
          testLink('y-w', 'y', 'w', 60),
          testLink('in2-in1', 'in2', 'in1', 60),
          testLink('in1-x', 'in1', 'x', 60),
        ]
      ),
      // The bottleneck itself joins whatever its saturation; `far` is 3 links away.
      { x: 40, y: 80, z: 90, far: 95, w: 50, in1: 10, in2: 75 }
    )
  );
  const area = congestedArea(stateOf(g), g, 'x');
  assert.deepEqual([...area.nodeIds].sort(), ['in2', 'x', 'y', 'z']);
  assert.deepEqual(area.rejoinNodeIds, ['far', 'in1', 'w']);
  // Threshold and hops are parameters (defaults 72 % and 2).
  assert.deepEqual([...congestedArea(stateOf(g), g, 'x', 72, 1).nodeIds].sort(), ['x', 'y']);
});

/**
 * P1 → A → X → R is the primary (area = A, X: both saturated); P2 → X → R too.
 * Bypass P1/P2 → B → R (shared link B → R). A → C → R is cheaper but enters A.
 * Gateway G feeds P1 six links upstream of the area (G → H1 → … → H4 → P1) and
 * has its own way to the bypass (G → K → B); H1 holds a non-gateway panel 5 links up.
 */
function areaGraph(opts: { brCapacity?: number; brFreeFlow?: number; xExit?: number } = {}): RoadGraph {
  const data = networkOf(
    ['p1', 'p2', 'a', 'x', 'r', 'b', 'c', 'g', 'h1', 'h2', 'h3', 'h4', 'k'],
    [
      testLink('p1-a', 'p1', 'a', 60),
      testLink('a-x', 'a', 'x', 60),
      testLink('x-r', 'x', 'r', 60),
      testLink('p2-x', 'p2', 'x', 60),
      testLink('a-c', 'a', 'c', 20),
      testLink('c-r', 'c', 'r', 20),
      testLink('p1-b', 'p1', 'b', 60),
      testLink('p2-b', 'p2', 'b', 60),
      testLink('b-r', 'b', 'r', opts.brFreeFlow ?? 100, { capacityVehPerMin: opts.brCapacity ?? 200 }),
      testLink('g-h1', 'g', 'h1', 60),
      testLink('h1-h2', 'h1', 'h2', 60),
      testLink('h2-h3', 'h2', 'h3', 60),
      testLink('h3-h4', 'h3', 'h4', 60),
      testLink('h4-p1', 'h4', 'p1', 60),
      testLink('g-k', 'g', 'k', 60),
      testLink('k-b', 'k', 'b', 60),
      testLink('h1-b', 'h1', 'b', 60),
    ]
  );
  withSaturation(data, { a: 80, x: 90 });
  const gNode = data.nodes.find((n) => n.id === 'g');
  if (gNode) gNode.kind = 'island-gateway';
  // Through traffic at A goes on to X; X's local exit share is a parameter (through share, R4).
  for (const pm of data.movements) {
    if (pm.nodeId === 'a') {
      pm.movements = [
        { toLinkId: 'a-x', ratio: 0.8 },
        { toLinkId: 'a-c', ratio: 0.1 },
        { toLinkId: null, ratio: 0.1 },
      ];
    }
    if (pm.nodeId === 'x') {
      const exit = opts.xExit ?? 0.1;
      pm.movements = [
        { toLinkId: 'x-r', ratio: 1 - exit },
        { toLinkId: null, ratio: exit },
      ];
    }
  }
  return buildGraph(data);
}

const P1 = testPanel('pmv-p1', 'p1', 'p1-a', 'p1-b', false);
const P2 = testPanel('pmv-p2', 'p2', 'p2-x', 'p2-b', false);
const PG = testPanel('pmv-g', 'g', 'g-h1', 'g-k', false);
const PH1 = testPanel('pmv-h1', 'h1', 'h1-h2', 'h1-b', false);

function snapshotOf(
  g: RoadGraph,
  panels: DynamicMessagePanel[],
  demand: Record<string, number> = { 'p1-a': 20, 'p2-x': 20, 'g-h1': 20, 'h1-h2': 20, 'b-r': 10 }
): FlowSnapshot {
  return {
    nowSimSec: 900,
    panels,
    cost: (id) => g.links.get(id)!.freeFlowSec,
    demandPerMin: (id) => demand[id] ?? 0,
    capacityFactor: () => 1,
    loadPct: () => 0,
    nameOf: (id) => `Via ${id}`,
  };
}

function plan(result: DiversionPlan | AreaBypassMissing): DiversionPlan {
  assert.ok(!isAreaBypassMissing(result), `expected a plan, got ${JSON.stringify(result)}`);
  return result as DiversionPlan;
}

function areaOf(g: RoadGraph) {
  return congestedArea(stateOf(g), g, 'x');
}

test('T9/R2: no alternative returned for an area enters an area node (Yen with node exclusion)', () => {
  const g = areaGraph();
  const area = areaOf(g);
  assert.deepEqual([...area.nodeIds].sort(), ['a', 'x']);
  // Without the exclusion the cheapest P1 → R route crosses A (P1 → A → C → R).
  const free = kShortestRoutes(g, 'p1', 'r', 3, (id) => g.links.get(id)!.freeFlowSec);
  assert.deepEqual(free[0].linkIds, ['p1-a', 'a-c', 'c-r']);
  const touchesArea = (linkIds: readonly string[]) =>
    linkIds.some((id) => area.nodeIds.has(g.links.get(id)!.fromId) || area.nodeIds.has(g.links.get(id)!.toId));
  const excluded = kShortestRoutes(g, 'p1', 'r', 3, (id) => g.links.get(id)!.freeFlowSec, { excludeNodeIds: area.nodeIds });
  assert.ok(excluded.length > 0);
  for (const r of excluded) assert.ok(!touchesArea(r.linkIds), r.linkIds.join('>'));
  const p = plan(planAroundArea(g, snapshotOf(g, [P1, P2, PG]), area));
  assert.ok(p.alternatives.length > 0);
  for (const r of p.alternatives) assert.ok(!touchesArea(r.linkIds), r.linkIds.join('>'));
  assert.deepEqual(p.areaNodeIds, ['a', 'x']);
  assert.equal(p.areaBottleneckId, 'x');
  // On a grid, no route of an excluded query ever uses an excluded node.
  const grid = buildGraph(gridNetwork(6, 6));
  const ban = new Set(['n2_2', 'n2_3', 'n3_2', 'n3_3']);
  for (const r of kShortestRoutes(grid, 'n0_0', 'n5_5', 3, (id) => grid.links.get(id)!.freeFlowSec, { excludeNodeIds: ban })) {
    for (const id of r.linkIds) assert.ok(!ban.has(grid.links.get(id)!.toId) && !ban.has(grid.links.get(id)!.fromId));
  }
  assert.deepEqual(kShortestRoutes(grid, 'n2_2', 'n5_5', 3, (id) => grid.links.get(id)!.freeFlowSec, { excludeNodeIds: ban }), []);
});

test('T10/R3: added flow ≤ 80 % of spare on every bypass link up to the rejoin link, two panels sharing B → R', () => {
  // B → R: capacity 20, 10 veh/min already → spare 10, budget 8 shared by P1 and P2.
  const g = areaGraph({ brCapacity: 20 });
  const snap = snapshotOf(g, [P1, P2]);
  const p = plan(planAroundArea(g, snap, areaOf(g)));
  const diverting = p.settings.filter((s) => s.diversionPct > 0);
  assert.equal(diverting.length, 2, 'both panels divert');
  const routes = new Map(p.alternatives.map((r) => [r.id, r]));
  const added = new Map<string, number>();
  for (const s of diverting) {
    const route = routes.get(s.advertisedRouteId)!;
    assert.equal(g.links.get(route.linkIds[route.linkIds.length - 1])!.toId, 'r', 'the bypass ends at the rejoin node');
    const primaryFirst = p.panelPrimaryLinkIds![s.panelId][0];
    const flow = (s.diversionPct / 100) * snap.demandPerMin(primaryFirst);
    for (const id of route.linkIds) added.set(id, (added.get(id) ?? 0) + flow);
  }
  assert.ok(added.has('b-r'));
  for (const [id, flow] of added) {
    const link = g.links.get(id)!;
    const spare = link.capacityVehPerMin - snap.demandPerMin(id);
    assert.ok(flow <= SPARE_CAPACITY_SHARE * spare + 1e-9, `${id}: ${flow} > 80 % of ${spare}`);
  }
  // The shared link binds: together they use most of its budget, not each one alone.
  assert.ok((added.get('b-r') ?? 0) > 0.5 * SPARE_CAPACITY_SHARE * 10);
});

test('T11/R4: the diverted flow never exceeds the through share of the primary-route flow', () => {
  for (const xExit of [0.1, 0.5, 0.7, 0.9]) {
    const g = areaGraph({ xExit });
    const area = areaOf(g);
    const snap = snapshotOf(g, [P1, P2]);
    const { candidates } = rankAreaPanels(g, snap, area);
    const p = planAroundArea(g, snap, area);
    for (const c of candidates) {
      assert.ok(Math.abs(c.through - throughShare(g, c.primary.linkIds, area)) < 1e-12);
      const setting = isAreaBypassMissing(p) ? undefined : p.settings.find((s) => s.panelId === c.panel.id);
      const diverted = ((setting?.diversionPct ?? 0) / 100) * c.linkFlow;
      assert.ok(diverted <= c.through * c.routeFlow + 1e-9, `exit ${xExit}, ${c.panel.id}: ${diverted} > through-flow`);
    }
  }
  // P1 → A → X → R: local exits met inside the area are A (0.1) and X (xExit).
  const g = areaGraph({ xExit: 0.5 });
  assert.ok(Math.abs(throughShare(g, ['p1-a', 'a-x', 'x-r'], areaOf(g)) - 0.4) < 1e-12);
  // P1's path into the area ends at A (its first link), so its route flow is that link's 20 veh/min.
  const c1 = rankAreaPanels(g, snapshotOf(g, [P1]), areaOf(g)).candidates[0];
  assert.equal(c1.routeFlow, 20);
  assert.ok(Math.abs(c1.divertable - 0.4 * 20) < 1e-9, 'through-flow binds below the 75 % maximum');
});

test('T12/R5: panels up to 4 links upstream rank by divertable through-flow; a gateway panel further up is included', () => {
  const g = areaGraph();
  const area = areaOf(g);
  const snap = snapshotOf(g, [PH1, PG, P1, P2], { 'p1-a': 10, 'p2-x': 20, 'g-h1': 20, 'h1-h2': 20, 'b-r': 10 });
  const { candidates } = rankAreaPanels(g, snap, area);
  // P2 (1 link, 15 veh/min: the 75 % cap) before P1 (1 link, 8 through), then the gateway G (6 links up);
  // H1 (5 links, not a gateway) does not qualify.
  assert.deepEqual(
    candidates.map((c) => [c.panel.id, c.depth, c.gateway]),
    [
      ['pmv-p2', 1, false],
      ['pmv-p1', 1, false],
      ['pmv-g', 6, true],
    ]
  );
  assert.ok(candidates[0].divertable > candidates[1].divertable);
  // Larger flow on P1 moves it ahead of P2.
  const swapped = rankAreaPanels(g, snapshotOf(g, [P1, P2], { 'p1-a': 40, 'p2-x': 5, 'b-r': 10 }), area).candidates;
  assert.deepEqual(swapped.map((c) => c.panel.id), ['pmv-p1', 'pmv-p2']);
  // The plan includes the gateway panel, in ranking order.
  const p = plan(planAroundArea(g, snap, area));
  assert.deepEqual(p.settings.map((s) => s.panelId), ['pmv-p2', 'pmv-p1', 'pmv-g']);
  const gw = p.alternatives.find((r) => r.id === p.settings[2].advertisedRouteId)!;
  assert.deepEqual(gw.linkIds, ['g-k', 'k-b', 'b-r']);
});

test('T13/R6: no bypass within 1.5 × the primary free-flow time → no diversion, reason no-area-bypass', () => {
  // B → R takes 400 s: P1's bypass 460 s > 1.5 × 180 s, P2's 460 s > 1.5 × 120 s.
  const g = areaGraph({ brFreeFlow: 400 });
  const r = planAroundArea(g, snapshotOf(g, [P1, P2]), areaOf(g));
  assert.ok(isAreaBypassMissing(r));
  assert.deepEqual(r, { reason: 'no-area-bypass', detail: 'no-route', bottleneckId: 'x', areaNodeIds: ['a', 'x'] });
  assert.equal(AREA_BYPASS_MAX_TIME_FACTOR, 1.5);
  // Just inside the limit (B → R 200 s: P1 260 s ≤ 270 s) P1 diverts again; P2 (260 > 180) does not.
  const g2 = areaGraph({ brFreeFlow: 200 });
  const ok = plan(planAroundArea(g2, snapshotOf(g2, [P1, P2]), areaOf(g2)));
  assert.deepEqual(ok.settings.map((s) => s.panelId), ['pmv-p1']);
  // No panel upstream at all.
  const none = planAroundArea(g, snapshotOf(g, []), areaOf(g));
  assert.ok(isAreaBypassMissing(none));
  assert.equal(none.detail, 'no-panel');
});
