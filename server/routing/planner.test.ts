import assert from 'node:assert/strict';
import test from 'node:test';
import type { DiversionPlan } from '../../shared/types.js';
import { buildGraph, type RoadGraph } from '../network/graph.js';
import {
  defaultPlanFor,
  diversionMessage,
  type FlowSnapshot,
  hasGain,
  MIN_GAIN_SEC,
  planForLink,
  SPARE_CAPACITY_SHARE,
} from './planner.js';
import { networkOf, testLink, testPanel } from './testNetworks.js';

/** S1, S2 → X → T (target x-t) with a shared bypass S1/S2 → B → T and a far bypass S1 → C → T. */
function graph(btCapacity = 200): RoadGraph {
  return buildGraph(
    networkOf(
      ['s1', 's2', 'x', 'b', 'c', 't'],
      [
        testLink('s1-x', 's1', 'x', 60, { capacityVehPerMin: 40 }),
        testLink('s2-x', 's2', 'x', 60, { capacityVehPerMin: 40 }),
        testLink('x-t', 'x', 't', 120, { capacityVehPerMin: 30 }),
        testLink('s1-b', 's1', 'b', 60, { capacityVehPerMin: 200 }),
        testLink('s2-b', 's2', 'b', 60, { capacityVehPerMin: 200 }),
        testLink('b-t', 'b', 't', 100, { capacityVehPerMin: btCapacity }),
        testLink('s1-c', 's1', 'c', 200, { capacityVehPerMin: 200 }),
        testLink('c-t', 'c', 't', 200, { capacityVehPerMin: 200 }),
      ]
    )
  );
}

const PANELS = [testPanel('pmv-s1', 's1', 's1-x', 's1-b', false), testPanel('pmv-s2', 's2', 's2-x', 's2-b', false)];

function snapshot(
  g: RoadGraph,
  over: { costFactor?: Record<string, number>; demand?: Record<string, number>; panels?: typeof PANELS } = {}
): FlowSnapshot {
  const demand: Record<string, number> = { 's1-x': 25, 's2-x': 25, 'x-t': 40, 'b-t': 20, ...over.demand };
  const factor: Record<string, number> = { 'x-t': 3, ...over.costFactor };
  return {
    nowSimSec: 500,
    panels: over.panels ?? PANELS,
    cost: (id) => g.links.get(id)!.freeFlowSec * (factor[id] ?? 1),
    demandPerMin: (id) => demand[id] ?? 0,
    capacityFactor: () => 1,
    loadPct: (id) => Math.min(100, ((demand[id] ?? 0) / g.links.get(id)!.capacityVehPerMin) * 100),
    nameOf: (id) => `Carrer ${id}`,
  };
}

function settingOf(plan: DiversionPlan, panelId: string) {
  const s = plan.settings.find((x) => x.panelId === panelId);
  assert.ok(s, `no setting for ${panelId}`);
  return s;
}

function routeOf(plan: DiversionPlan, routeId: string) {
  const r = [plan.primary, ...plan.alternatives].find((x) => x.id === routeId);
  assert.ok(r, `route ${routeId} not in plan`);
  return r;
}

// T14 — R8
test('R8: a plan for a congested link names every upstream panel, its diversion and its route', () => {
  const g = graph();
  const plan = planForLink(g, 'x-t', snapshot(g), { id: 'p1' });
  assert.equal(plan.id, 'p1');
  assert.equal(plan.targetLinkId, 'x-t');
  assert.equal(plan.reason, 'ok');
  assert.deepEqual(plan.settings.map((s) => s.panelId).sort(), ['pmv-s1', 'pmv-s2']);
  assert.deepEqual(plan.panelPrimaryLinkIds, { 'pmv-s1': ['s1-x', 'x-t'], 'pmv-s2': ['s2-x', 'x-t'] });
  assert.deepEqual(plan.primary.linkIds.at(-1), 'x-t');
  for (const panelId of ['pmv-s1', 'pmv-s2']) {
    const s = settingOf(plan, panelId);
    assert.ok(s.diversionPct > 0 && s.diversionPct <= 75);
    const route = routeOf(plan, s.advertisedRouteId);
    assert.ok(!route.linkIds.includes('x-t'));
    assert.equal(route.linkIds.at(-1), 'b-t');
  }
  assert.ok(plan.expectedSavingSec > 0);
  assert.equal(plan.createdAtSimSec, 500);
});

test('R8: panels too far upstream or without a path to the link are left out', () => {
  const g = graph();
  const far = testPanel('pmv-t', 't', 'x-t', 'b-t', false); // downstream of the target
  const plan = planForLink(g, 'x-t', snapshot(g, { panels: [...PANELS, far] }), { maxUpstreamLinks: 2 });
  assert.deepEqual(plan.settings.map((s) => s.panelId).sort(), ['pmv-s1', 'pmv-s2']);
  const none = planForLink(g, 'x-t', snapshot(g, { panels: [far] }));
  assert.equal(none.reason, 'no-upstream-panel');
  assert.deepEqual(none.settings, []);
});

// T15 — R9, R11
test('R9/R11: diverted flow on every alternative link ≤ 80 % of its spare capacity, panels counted together', () => {
  for (const btCapacity of [200, 30, 24]) {
    const g = graph(btCapacity);
    const snap = snapshot(g);
    const plan = planForLink(g, 'x-t', snap);
    const extra = new Map<string, number>();
    for (const s of plan.settings) {
      const route = routeOf(plan, s.advertisedRouteId);
      const primary = new Set(plan.panelPrimaryLinkIds?.[s.panelId]);
      const diverted = (s.diversionPct / 100) * snap.demandPerMin(primary.values().next().value as string);
      for (const id of route.linkIds) if (!primary.has(id)) extra.set(id, (extra.get(id) ?? 0) + diverted);
    }
    for (const [id, veh] of extra) {
      const spare = Math.max(0, g.links.get(id)!.capacityVehPerMin - snap.demandPerMin(id));
      assert.ok(veh <= SPARE_CAPACITY_SHARE * spare + 1e-9, `cap ${btCapacity}: ${id} gets ${veh} > 0.8 × ${spare}`);
    }
    if (btCapacity === 30) {
      // Shared b-t (spare 10, budget 8) binds both panels: alone each would take 7.25.
      const total = extra.get('b-t') ?? 0;
      assert.ok(total > 0 && total <= 8 + 1e-9, `shared total ${total}`);
      assert.ok(settingOf(plan, 'pmv-s1').diversionPct > 0 && settingOf(plan, 'pmv-s2').diversionPct > 0);
    }
    if (btCapacity === 24) {
      // Spare 4 × 0.8 = 3.2 veh/min shared by two panels with 25 veh/min each → ≤ 6 % each.
      assert.ok(settingOf(plan, 'pmv-s1').diversionPct <= 6);
    }
  }
  // With ample spare capacity the cap does not bind and the full need is diverted.
  const g = graph(200);
  const plan = planForLink(g, 'x-t', snapshot(g));
  const total = plan.settings.reduce((acc, s) => acc + (s.divertedVehPerMin ?? 0), 0);
  assert.ok(total >= 14 && total <= 14.5 + 1e-9, `diverted ${total} for a need of 14.5`);
});

// T16 — R10
test('R10: an alternative saving < 10 % or < 60 s gives the panel 0 % diversion', () => {
  assert.equal(hasGain(400, 300), true);
  assert.equal(hasGain(400, 341), false); // 59 s
  assert.equal(hasGain(1000, 910), false); // 90 s but 9 %
  assert.equal(hasGain(1000, 900), true);

  const g = graph();
  // x-t factor 1.4: primary 60 + 168 = 228 s vs bypass 160 s → saving 68 s ≥ 60 s and 30 % → diverts.
  const ok = planForLink(g, 'x-t', snapshot(g, { costFactor: { 'x-t': 1.4 } }));
  assert.ok(settingOf(ok, 'pmv-s1').diversionPct > 0);
  // x-t factor 1.3: saving 56 s < 60 s → 0 %.
  const short = planForLink(g, 'x-t', snapshot(g, { costFactor: { 'x-t': 1.3 } }));
  for (const s of short.settings) assert.equal(s.diversionPct, 0);
  assert.equal(short.reason, 'no-gain');
  // Long primary (2000 s): bypass slowed to 1850 s saves 150 s ≥ 60 s but only 7.5 % → 0 %.
  const pct = planForLink(
    g,
    'x-t',
    snapshot(g, { costFactor: { 'x-t': 1940 / 120, 'b-t': 1790 / 100, 'c-t': 20, 's1-c': 20 } })
  );
  for (const s of pct.settings) assert.equal(s.diversionPct, 0, `${s.panelId} ${s.savingSec}`);
  assert.ok(MIN_GAIN_SEC === 60);
});

// T18 — R13
test('R13: a diverting panel message holds the route name and the whole-minute saving', () => {
  assert.equal(diversionMessage('Ma-30 Segon Cinturó', 259), 'MA-30 SEGON CINTURÓ · AHORRA 4 MIN');
  assert.equal(diversionMessage('Via', 89), 'VIA · AHORRA 1 MIN');
  const g = graph();
  const plan = planForLink(g, 'x-t', snapshot(g));
  const s = settingOf(plan, 'pmv-s1');
  const route = routeOf(plan, s.advertisedRouteId);
  assert.equal(route.name, 'Carrer b-t');
  const primary = 60 + 360;
  assert.equal(s.message, `CARRER B-T · AHORRA ${Math.round((primary - route.liveSec) / 60)} MIN`);
  assert.match(s.message, /^CARRER B-T · AHORRA 4 MIN$/);
});

// R15 — default plan
test('R15: a panel default plan is its fixed primary and alternative corridors', () => {
  const g = graph();
  const panel = { ...PANELS[0], diversionPct: 20, activeMessage: 'MSG' };
  const plan = defaultPlanFor(g, panel, (id) => g.links.get(id)!.freeFlowSec)!;
  assert.deepEqual(plan.primary.linkIds, ['s1-x']);
  assert.deepEqual(
    plan.alternatives.map((r) => r.linkIds),
    [['s1-b']]
  );
  assert.deepEqual(plan.settings, [
    { panelId: 'pmv-s1', diversionPct: 20, advertisedRouteId: plan.alternatives[0].id, message: 'MSG' },
  ]);
  assert.equal(defaultPlanFor(g, { ...panel, alternativeSegmentId: 'nope' }, () => 1), null);
});
