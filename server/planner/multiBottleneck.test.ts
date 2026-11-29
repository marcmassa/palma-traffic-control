/** FEAT-006 R1 + R13: up to 3 predicted bottlenecks per forecast, one shared baseline, one 3 s budget. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { evaluate, evaluateGroups } from './evaluator.js';
import { ActionPlanner, MAX_BOTTLENECKS_PER_FORECAST } from './planner.js';
import { fixedNow, forecastFor, plan, smallEngine, stepN } from './testkit.js';

const REFERENCE_BOTTLENECKS = ['pm-espanya', 'pm-porta-camp', 'pm-arago', 'pm-valldemossa'];

test('R1/R13: a forecast with 4 bottlenecks yields evaluated candidate groups for 3 of them within the 3 s budget', (t) => {
  assert.equal(MAX_BOTTLENECKS_PER_FORECAST, 3);
  const engine = new PalmaTrafficEngine(false, { seed: 11, now: fixedNow });
  stepN(engine, 120);
  evaluate(engine, [plan('warm', [{ kind: 'metering', originId: 'local:pm-espanya:0', maxVehPerMin: 10 }])], 2); // JIT warm-up
  const forecast = forecastFor(REFERENCE_BOTTLENECKS);
  // Best of 3: the full suite runs test files in parallel (same as T21).
  let groups: ReturnType<ActionPlanner['refresh']> = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    groups = new ActionPlanner({ engine }).refresh(forecast);
    const wall = groups[0]?.wallMs ?? Number.POSITIVE_INFINITY;
    t.diagnostic(`attempt ${attempt + 1}: ${wall} ms, results ${groups.map((g) => g.results.length).join('/')}`);
    if (wall < 3000 && groups.length === 3 && groups.every((g) => g.results.length > 0)) break;
  }
  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups.map((g) => g.bottleneckNodeId),
    REFERENCE_BOTTLENECKS.slice(0, 3),
    'the 3 most severe, none evaluated before'
  );
  for (const g of groups) {
    assert.ok(g.candidates.length > 0);
    assert.ok(g.results.length > 0, `${g.bottleneckNodeId} has evaluated candidates`);
    assert.equal(g.truncated, g.results.length < g.candidates.length);
    assert.ok(g.wallMs < 3000, `${g.wallMs} ms`);
  }
  // One baseline run, shared by every group.
  assert.deepEqual(groups[1].baseline, groups[0].baseline);
  assert.deepEqual(groups[2].baseline, groups[0].baseline);
});

test('R1/R14: shared-baseline group evaluation gives each group the same scores as evaluating it alone', () => {
  const engine = smallEngine();
  stepN(engine, 60);
  const a = [plan('meter-a', [{ kind: 'metering', originId: 'local:s1:0', maxVehPerMin: 2 }])];
  const b = [
    plan('meter-b', [{ kind: 'metering', originId: 'local:s2:0', maxVehPerMin: 3 }], { bottleneckNodeId: 't' }),
    plan('divert-b', [{ kind: 'diversion', planId: 'p', targetLinkId: 'x-t' }], { bottleneckNodeId: 't' }),
  ];
  const together = evaluateGroups(engine, [a, b], 5, { budgetMs: 60_000 });
  const aloneA = evaluate(engine, a, 5, { budgetMs: 60_000 });
  const aloneB = evaluate(engine, b, 5, { budgetMs: 60_000 });
  assert.equal(together.truncated, false);
  assert.deepEqual(together.groups[0].results, aloneA.results);
  assert.deepEqual(together.groups[1].results, aloneB.results);
  assert.deepEqual(together.baseline, aloneA.baseline);
});

test('R13: a budget cut keeps partial, round-robin results for every group and marks them truncated', () => {
  const engine = smallEngine();
  stepN(engine, 30);
  let clock = 0;
  // Every call advances the clock 100 ms: baseline ≈ 100 ms, budget 450 ms → 2 more runs fit.
  const now = () => (clock += 100);
  const group = (prefix: string) =>
    [1, 2, 3].map((i) => plan(`${prefix}-${i}`, [{ kind: 'metering', originId: 'local:s1:0', maxVehPerMin: i }]));
  const r = evaluateGroups(engine, [group('a'), group('b'), group('c')], 1, { budgetMs: 450, now });
  assert.equal(r.truncated, true);
  const counts = r.groups.map((g) => g.results.length);
  assert.ok(counts.reduce((x, y) => x + y, 0) < 9);
  // Round robin: no group gets a second run before every group got its first.
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `counts ${counts}`);
  for (const g of r.groups) assert.equal(g.truncated, g.results.length < 3);
});
