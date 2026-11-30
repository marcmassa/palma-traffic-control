import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGraph, type RoadGraph } from '../network/graph.js';
import {
  kShortestRoutes,
  LIVE_MAX_AGE_SEC,
  type LinkCost,
  linkCostSec,
  MAX_OVERLAP,
  routeOverlap,
  shortestPath,
} from './router.js';
import { gridNetwork, networkOf, testLink } from './testNetworks.js';

const freeFlow = (g: RoadGraph): LinkCost => (id) => g.links.get(id)!.freeFlowSec;

function assertLoopless(g: RoadGraph, linkIds: string[], from: string, to: string): void {
  const nodes = [from];
  let at = from;
  for (const id of linkIds) {
    const link = g.links.get(id)!;
    assert.equal(link.fromId, at, `route is not contiguous at ${id}`);
    at = link.toId;
    nodes.push(at);
  }
  assert.equal(at, to);
  assert.equal(new Set(nodes).size, nodes.length, `route revisits a node: ${nodes.join(' ')}`);
}

// T8 — R1
test('R1: k = 3 routes on a grid come in cost order, loopless, with correct totals', () => {
  const g = buildGraph(gridNetwork(5, 5));
  const cost = freeFlow(g);
  const routes = kShortestRoutes(g, 'n0_0', 'n4_4', 3, cost);
  assert.equal(routes.length, 3);
  for (let i = 1; i < routes.length; i++) assert.ok(routes[i - 1].liveSec <= routes[i].liveSec);
  const best = shortestPath(g, 'n0_0', 'n4_4', cost)!;
  assert.deepEqual(routes[0].linkIds, best);
  for (const r of routes) {
    assertLoopless(g, r.linkIds, 'n0_0', 'n4_4');
    const ff = r.linkIds.reduce((a, id) => a + g.links.get(id)!.freeFlowSec, 0);
    const len = r.linkIds.reduce((a, id) => a + g.links.get(id)!.lengthMeters, 0);
    assert.ok(Math.abs(r.liveSec - ff) < 0.11);
    assert.ok(Math.abs(r.freeFlowSec - ff) < 0.11);
    assert.ok(Math.abs(r.lengthM - len) <= 0.5);
    assert.ok(r.id.startsWith('route-'));
  }
  assert.equal(new Set(routes.map((r) => r.id)).size, 3);
});

test('R1: k limits the count, unreachable or identical endpoints give no route', () => {
  const g = buildGraph(gridNetwork(4, 4));
  assert.equal(kShortestRoutes(g, 'n0_0', 'n3_3', 1, freeFlow(g)).length, 1);
  assert.deepEqual(kShortestRoutes(g, 'n0_0', 'n0_0', 3, freeFlow(g)), []);
  const island = buildGraph(networkOf(['a', 'b', 'c'], [testLink('ab', 'a', 'b', 30)]));
  assert.deepEqual(kShortestRoutes(island, 'a', 'c', 3, freeFlow(island)), []);
});

// T9 — R2
test('R2: no two returned routes share more than 80 % of their length', () => {
  const g = buildGraph(gridNetwork(6, 6));
  for (const [from, to] of [
    ['n0_0', 'n5_5'],
    ['n0_5', 'n5_0'],
    ['n2_0', 'n3_5'],
  ]) {
    const routes = kShortestRoutes(g, from, to, 5, freeFlow(g));
    assert.ok(routes.length >= 2);
    for (let i = 0; i < routes.length; i++) {
      for (let j = i + 1; j < routes.length; j++) {
        assert.ok(routeOverlap(g, routes[i].linkIds, routes[j].linkIds) <= MAX_OVERLAP);
      }
    }
  }
});

test('R2: a near-duplicate detour is skipped in favour of a distinct route', () => {
  // a→b→c→d main (1200 s); a→e→c→d shares 83 % (cd) and is skipped; a→f→d (1400 s) is distinct.
  const g = buildGraph(
    networkOf(
      ['a', 'b', 'c', 'd', 'e', 'f'],
      [
        testLink('ab', 'a', 'b', 100),
        testLink('bc', 'b', 'c', 100),
        testLink('cd', 'c', 'd', 1000),
        testLink('ae', 'a', 'e', 101),
        testLink('ec', 'e', 'c', 101),
        testLink('af', 'a', 'f', 700),
        testLink('fd', 'f', 'd', 700),
      ]
    )
  );
  const routes = kShortestRoutes(g, 'a', 'd', 2, freeFlow(g));
  assert.deepEqual(
    routes.map((r) => r.linkIds),
    [
      ['ab', 'bc', 'cd'],
      ['af', 'fd'],
    ]
  );
});

// T10 — R3
test('R3: a live factor changes the route order; live data older than 15 min is ignored', () => {
  const g = buildGraph(
    networkOf(
      ['a', 'b', 'c', 'd'],
      [testLink('ab', 'a', 'b', 100), testLink('bd', 'b', 'd', 100), testLink('ac', 'a', 'c', 110), testLink('cd', 'c', 'd', 110)]
    )
  );
  const costWith = (ageSec: number | undefined): LinkCost => (id) =>
    linkCostSec({
      freeFlowSec: g.links.get(id)!.freeFlowSec,
      simSec: g.links.get(id)!.freeFlowSec,
      ...(id === 'ab' ? { liveFactor: 1.6, liveAgeSec: ageSec } : {}),
    });
  const order = (cost: LinkCost) => kShortestRoutes(g, 'a', 'd', 2, cost).map((r) => r.linkIds[0]);
  assert.deepEqual(order(costWith(undefined)), ['ab', 'ac']);
  assert.deepEqual(order(costWith(60)), ['ac', 'ab']);
  assert.deepEqual(order(costWith(LIVE_MAX_AGE_SEC - 1)), ['ac', 'ab']);
  assert.deepEqual(order(costWith(LIVE_MAX_AGE_SEC + 1)), ['ab', 'ac']);
});

test('R3: link cost = free-flow × live factor while fresh, else the simulated time', () => {
  assert.equal(linkCostSec({ freeFlowSec: 100, liveFactor: 1.5, liveAgeSec: 10, simSec: 130 }), 150);
  assert.equal(linkCostSec({ freeFlowSec: 100, liveFactor: 1.5, liveAgeSec: 901, simSec: 130 }), 130);
  assert.equal(linkCostSec({ freeFlowSec: 100, simSec: 130 }), 130);
  assert.equal(linkCostSec({ freeFlowSec: 100 }), 100);
  assert.equal(linkCostSec({ freeFlowSec: 100, closed: true }), Number.POSITIVE_INFINITY);
});

// T11 — R4
test('R4: a closed link never appears in any route', () => {
  const g = buildGraph(gridNetwork(5, 5));
  const open = kShortestRoutes(g, 'n0_0', 'n4_4', 5, freeFlow(g));
  const closedIds = new Set([open[0].linkIds[0], open[0].linkIds[3], open[1].linkIds[2]]);
  const cost: LinkCost = (id) =>
    linkCostSec({ freeFlowSec: g.links.get(id)!.freeFlowSec, closed: closedIds.has(id) });
  const routes = kShortestRoutes(g, 'n0_0', 'n4_4', 5, cost);
  assert.ok(routes.length > 0);
  for (const r of routes) {
    for (const id of r.linkIds) assert.ok(!closedIds.has(id), `closed link ${id} in ${r.id}`);
    assert.ok(Number.isFinite(r.liveSec));
  }
  // Closing every link out of the origin leaves no route.
  const allOut = new Set(g.outgoing.get('n0_0'));
  const none = kShortestRoutes(g, 'n0_0', 'n4_4', 3, (id) =>
    linkCostSec({ freeFlowSec: g.links.get(id)!.freeFlowSec, closed: allOut.has(id) })
  );
  assert.deepEqual(none, []);
});

// T21 — R16
test('R16: k = 3 on a network ten times the reference size answers in < 50 ms (median of 20)', () => {
  // Reference Palma network: 25 nodes, 40 links. One-way grid 16 × 16: 256 nodes, 480+ links.
  const g = buildGraph(gridNetwork(16, 16, true));
  assert.ok(g.nodes.size >= 250 && g.links.size >= 400, `${g.nodes.size} nodes, ${g.links.size} links`);
  const cost = freeFlow(g);
  const pairs = [
    ['n0_0', 'n15_15'],
    ['n15_0', 'n0_15'],
    ['n0_7', 'n15_8'],
    ['n7_0', 'n8_15'],
  ];
  kShortestRoutes(g, 'n0_0', 'n15_15', 3, cost); // warm-up
  const samples: number[] = [];
  for (let i = 0; i < 20; i++) {
    const [from, to] = pairs[i % pairs.length];
    const t0 = performance.now();
    const routes = kShortestRoutes(g, from, to, 3, cost);
    samples.push(performance.now() - t0);
    assert.equal(routes.length, 3);
  }
  samples.sort((a, b) => a - b);
  const median = (samples[9] + samples[10]) / 2;
  assert.ok(median < 50, `median ${median.toFixed(2)} ms`);
});
