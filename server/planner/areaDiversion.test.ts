/** FEAT-012: area-aware diversion candidates, the best-non-diversion bar and area metrics (R7–R10). */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { CandidatePlan } from '../../shared/types.js';
import { areaBypassSeed } from '../routing/testNetworks.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { applyActions, planSettingKeys } from './applier.js';
import { evaluate, MIN_IMPROVEMENT_OVER_NON_DIVERSION, rankResults } from './evaluator.js';
import { type AreaDiversionReport, generateCandidates } from './generators.js';
import { fixedNow, metrics, stepN } from './testkit.js';

/** S → X → Y → T with X and Y congested; bypass S → B → T (see `areaBypassSeed`). */
function areaEngine(): PalmaTrafficEngine {
  const engine = new PalmaTrafficEngine(false, { network: areaBypassSeed(), seed: 1, now: fixedNow });
  stepN(engine, 600);
  return engine;
}

const variantOf = (c: CandidatePlan) => c.id.slice(c.id.indexOf(':') + 1, c.id.indexOf('~'));

test('T14/R7: the generator emits the area diversion alone and combined with the best signal plan', () => {
  const engine = areaEngine();
  const report: AreaDiversionReport = {};
  const candidates = generateCandidates(engine, 'x', { report });
  assert.deepEqual(report.areaNodeIds, ['x', 'y']);
  assert.equal(report.areaDiversionReason, 'ok');
  const alone = candidates.find((c) => variantOf(c) === 'area');
  const combined = candidates.find((c) => variantOf(c) === 'area+adaptive');
  assert.ok(alone && combined, candidates.map(variantOf).join(', '));
  assert.equal(alone.actions.length, 1);
  assert.equal(alone.kind, 'diversion');
  assert.deepEqual({ ...alone.actions[0], planId: undefined }, { kind: 'diversion', planId: undefined, areaBottleneckId: 'x' });
  assert.deepEqual(combined.actions[0], alone.actions[0]);
  assert.deepEqual(combined.actions.slice(1), [{ kind: 'signal-plan', nodeId: 'x', greens: {}, mode: 'adaptive' }]);
  assert.ok(candidates.length <= 8, 'still within the FEAT-006 cap of 8');
  for (const c of candidates) assert.deepEqual(c.areaNodeIds, ['x', 'y']);

  // Applying the candidate stores a fresh area plan and diverts PMV-S along the bypass.
  assert.deepEqual(planSettingKeys(engine, alone), ['panel:pmv-s']);
  const run = engine.clone({ events: false, history: false });
  const [planId] = applyActions(run, alone.actions);
  const applied = run.getState().activePlans?.find((p) => p.id === planId);
  assert.ok(applied);
  assert.equal(applied.areaBottleneckId, 'x');
  const route = applied.alternatives.find((r) => r.id === applied.settings[0].advertisedRouteId);
  assert.deepEqual(route?.linkIds, ['s-b', 'b-t']);
  assert.ok((run.getState().panels.find((p) => p.id === 'pmv-s')?.diversionPct ?? 0) > 0);
  assert.equal(run.getPanelRoute('pmv-s'), undefined, 'the plan route is followed via the FEAT-004 override');

  // Without a bypass (S → B closed; S → C → Y enters the area) there is no area candidate.
  const closed = areaEngine();
  closed.createIncident({ linkId: 's-b', type: 'closure', capacityFactor: 0 });
  const noBypass: AreaDiversionReport = {};
  const none = generateCandidates(closed, 'x', { report: noBypass });
  assert.equal(noBypass.areaDiversionReason, 'no-area-bypass');
  assert.equal(noBypass.detail, 'no-route');
  assert.ok(!none.some((c) => variantOf(c).startsWith('area')));
});

test('T15/R8: a diversion beating do-nothing but not the best non-diversion plan by 3 % is not recommended', () => {
  assert.equal(MIN_IMPROVEMENT_OVER_NON_DIVERSION, 0.03);
  const baseline = metrics(100);
  const ranked = rankResults(baseline, [
    { planId: 'signal', metrics: metrics(90) },
    { planId: 'divert-close', metrics: metrics(88), diversion: true }, // 12 % vs baseline, 2.2 % vs signal
    { planId: 'divert-far', metrics: metrics(87), diversion: true }, // 13 % vs baseline, 3.3 % vs signal
    { planId: 'divert-weak', metrics: metrics(97), diversion: true }, // 3 % vs baseline
  ]);
  const by = new Map(ranked.map((r) => [r.planId, r]));
  assert.equal(by.get('signal')?.recommended, true);
  assert.equal(by.get('signal')?.vsBestNonDiversionPct, undefined);
  assert.equal(by.get('divert-close')?.recommended, false);
  assert.equal(by.get('divert-close')?.vsBestNonDiversionPct, 2.2);
  assert.equal(by.get('divert-far')?.recommended, true);
  assert.equal(by.get('divert-far')?.vsBestNonDiversionPct, 3.3);
  assert.equal(by.get('divert-weak')?.recommended, false, 'the 5 % bar against doing nothing still applies');
  // Without any non-diversion candidate only the 5 % bar applies.
  assert.equal(rankResults(baseline, [{ planId: 'd', metrics: metrics(90), diversion: true }])[0].recommended, true);
  // Exactly 3 % better counts.
  const edge = rankResults(baseline, [
    { planId: 's', metrics: metrics(90) },
    { planId: 'd', metrics: metrics(87.3), diversion: true },
  ]);
  assert.equal(edge.find((r) => r.planId === 'd')?.recommended, true);
});

test('T16/R9: each evaluated plan reports delay inside and outside the area, summing to its total delay', () => {
  const engine = areaEngine();
  const candidates = generateCandidates(engine, 'x');
  const r = evaluate(engine, candidates, 10, { budgetMs: 60_000 });
  assert.equal(r.results.length, candidates.length);
  for (const res of r.results) {
    assert.ok(res.areaDelayVehH !== undefined && res.outsideDelayVehH !== undefined, res.planId);
    assert.ok(Math.abs(res.areaDelayVehH + res.outsideDelayVehH - res.metrics.delayVehH) < 1e-9, res.planId);
    assert.ok(res.areaDelayVehH >= 0 && res.outsideDelayVehH >= 0);
  }
  assert.ok(r.baselineArea);
  assert.ok(Math.abs(r.baselineArea.areaDelayVehH + r.baselineArea.outsideDelayVehH - r.baseline.delayVehH) < 1e-9);
  assert.ok(r.baselineArea.areaDelayVehH > r.baselineArea.outsideDelayVehH, 'the jam is inside the area');
  // The engine sample splits the same delay: an area of every node takes all of it, an empty one none.
  const sample = engine.getRunSample([new Set(engine.getState().intersections.map((n) => n.id)), new Set()]);
  assert.ok(Math.abs((sample.areaDelayVeh?.[0] ?? -1) - sample.delayVeh) < 1e-9);
  assert.equal(sample.areaDelayVeh?.[1], 0);
  assert.equal(engine.getRunSample().areaDelayVeh, undefined);
});

test('T17/R8, R10: on a crafted network the area bypass is recommended over every non-diversion plan', () => {
  const engine = areaEngine();
  const candidates = generateCandidates(engine, 'x');
  const r = evaluate(engine, candidates, 30, { budgetMs: 60_000 });
  const kindOf = new Map(candidates.map((c) => [c.id, variantOf(c)]));
  const area = r.results.find((x) => kindOf.get(x.planId) === 'area');
  assert.ok(area);
  assert.equal(area.recommended, true);
  assert.ok((area.vsBestNonDiversionPct ?? 0) >= 3, `${area.vsBestNonDiversionPct} % vs the best non-diversion plan`);
  assert.ok(area.improvementPct >= 5);
  // The jam is relieved inside the area, not moved outside it.
  assert.ok((area.areaDelayVehH ?? 0) < (r.baselineArea?.areaDelayVehH ?? 0));
  assert.ok((area.outsideDelayVehH ?? Number.POSITIVE_INFINITY) <= (r.baselineArea?.outsideDelayVehH ?? 0));
  // Deterministic (FEAT-006 R14): the same state gives the same scores.
  const again = evaluate(engine, candidates, 30, { budgetMs: 60_000 });
  assert.deepEqual(again.results, r.results);
});

test('T14/R2, R6: an incident on an applied area plan recomputes it around the area, never as a link plan', () => {
  const engine = areaEngine();
  const plan = engine.createAreaPlan('x');
  assert.ok('settings' in plan);
  assert.equal(engine.applyPlan(plan.id), 'ok');
  // A capacity cut on the primary keeps a bypass: the fresh plan is again an area plan.
  engine.createIncident({ linkId: 'x-y', type: 'capacity', capacityFactor: 0.9 });
  const fresh = engine.getState().activePlans ?? [];
  assert.equal(fresh.length, 1);
  assert.notEqual(fresh[0].id, plan.id);
  assert.equal(fresh[0].areaBottleneckId, 'x');
  // Closing the bypass (an area plan depends on it) leaves no route around the area: the plan is retired.
  engine.createIncident({ linkId: 's-b', type: 'closure', capacityFactor: 0 });
  assert.deepEqual(engine.getState().activePlans ?? [], []);
  assert.equal(engine.getState().panels.find((p) => p.id === 'pmv-s')?.diversionPct, 0);
});
