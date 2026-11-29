/** FEAT-006 T11–T13, T21, T22 and the T4 budget guard (R3, R4, R5, R13, R14). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { evaluate, evaluateAsync, rankResults, RunAccumulator, runPlan, scoreOf, snapshotOf } from './evaluator.js';
import { generateCandidates, MAX_CANDIDATES } from './generators.js';
import { fixedNow, metrics, plan, smallEngine, stepN } from './testkit.js';

function liveSignature(engine: PalmaTrafficEngine): string {
  return JSON.stringify({ state: engine.getState(), totals: engine.getTotals(), metering: engine.getMetering(), sim: engine.getSimMs() });
}

test('T11/R3: evaluation leaves the live engine deep-equal and every run starts from the same snapshot', () => {
  const engine = smallEngine();
  stepN(engine, 60);
  const before = liveSignature(engine);
  const plans = [
    plan('meter', [{ kind: 'metering', originId: 'local:s1:0', maxVehPerMin: 2 }]),
    plan('divert', [{ kind: 'diversion', planId: 'p', targetLinkId: 'x-t' }]),
  ];
  const r = evaluate(engine, plans, 5);
  assert.equal(liveSignature(engine), before, 'live engine untouched');
  assert.equal(r.results.length, 2);
  // The baseline equals a do-nothing run from a fresh snapshot; runs do not leak into each other.
  const snap = snapshotOf(engine);
  assert.deepEqual(runPlan(snap, [], 300), r.baseline);
  const metered = runPlan(snap, plans[0].actions, 300);
  assert.deepEqual(runPlan(snap, [], 300), r.baseline, 'snapshot unchanged by a candidate run');
  assert.deepEqual(r.results.find((x) => x.planId === 'meter')?.metrics, metered);
});

test('T12/R4: score = delay veh·h + 0.5 × origin-queue veh·h, with wait, peak queue and throughput', () => {
  const acc = new RunAccumulator();
  // 30 minutes: 10 delayed vehicles (8 queued at stop lines), 4 waiting at origins,
  // 2 vehicles discharged and 1 leaving the network per second.
  for (let t = 0; t < 1800; t++) {
    acc.add({ delayVeh: 10, queuedVeh: t === 900 ? 20 : 8, originQueuedVeh: 4, exited: 1, discharged: 2 }, 1);
  }
  const m = acc.metrics();
  assert.equal(m.delayVehH, 5); // 10 veh × 1800 s / 3600
  assert.equal(m.originQueueVehH, 2); // 4 veh × 1800 s / 3600
  assert.equal(m.score, 6); // 5 + 0.5 × 2
  assert.equal(m.score, scoreOf(5, 2));
  assert.equal(m.peakQueue, 20);
  assert.equal(m.throughputVehH, 3600);
  assert.equal(m.avgWaitSec, Math.round((8 * 1799 + 20) / 3600)); // queued veh·s / discharged
  assert.equal(m.scoreByMinute?.length, 30);
  assert.equal(m.scoreByMinute?.[9], 2); // first 10 minutes: 6 × 10 / 30
});

test('T12/R4: the per-step delay counts stop-line queues plus the slowed share of moving vehicles', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 2, now: fixedNow });
  stepN(engine, 45);
  const plain = engine.getRunSample();
  assert.ok(plain.queuedVeh > 0);
  assert.equal(plain.delayVeh, plain.queuedVeh, 'free-flow links add no delay');
  // Live factor 2: a moving vehicle spends half its travel time delayed.
  engine.setLinkDelayFactors(Object.fromEntries(engine.getState().segments.map((s) => [s.id, 2])));
  const slowed = engine.getRunSample();
  const t = engine.getTotals();
  const moving = t.inNetwork - t.originQueued - slowed.queuedVeh;
  assert.ok(moving > 0);
  assert.ok(Math.abs(slowed.delayVeh - (slowed.queuedVeh + 0.5 * moving)) < 1e-6);
  assert.ok(Math.abs(slowed.originQueuedVeh - t.originQueued) < 1e-9);
});

test('T13/R5: ranking by improvement over the baseline; under 5 % is not recommended', () => {
  const baseline = metrics(10);
  const ranked = rankResults(baseline, [
    { planId: 'small', metrics: metrics(9.6) }, // 4 %
    { planId: 'best', metrics: metrics(9) }, // 10 %
    { planId: 'worse', metrics: metrics(11) }, // −10 %
    { planId: 'edge', metrics: metrics(9.5) }, // exactly 5 %
  ]);
  assert.deepEqual(
    ranked.map((r) => [r.planId, r.rank, r.improvementPct, r.recommended]),
    [
      ['best', 1, 10, true],
      ['edge', 2, 5, true],
      ['small', 3, 4, false],
      ['worse', 4, -10, false],
    ]
  );
});

test('T4/R13: an evaluation over budget returns the runs done so far, ranked, flagged truncated', () => {
  const engine = smallEngine();
  stepN(engine, 30);
  let clock = 0;
  const now = () => (clock += 400); // every reading costs 400 ms of "wall time"
  const plans = ['a', 'b', 'c', 'd'].map((id, i) => plan(id, [{ kind: 'metering', originId: 'local:s1:0', maxVehPerMin: 2 + i }]));
  const r = evaluate(engine, plans, 2, { budgetMs: 3000, now });
  assert.equal(r.truncated, true);
  assert.ok(r.results.length > 0 && r.results.length < plans.length);
  assert.deepEqual(
    r.results.map((x) => x.rank),
    r.results.map((_, i) => i + 1)
  );
  assert.equal(evaluate(engine, plans, 2).truncated, false);
});

test('T21/R13: 8 candidates + baseline over 30 minutes on the reference network in under 3 s', (t) => {
  const engine = new PalmaTrafficEngine(false, { seed: 11, now: fixedNow });
  stepN(engine, 120);
  const candidates = generateCandidates(engine, 'pm-espanya');
  // Pad with metering variants if calibration leaves fewer than 8 applicable candidates.
  for (let i = 0; candidates.length < MAX_CANDIDATES; i++) {
    candidates.push(plan(`pad-${i}`, [{ kind: 'metering', originId: 'local:pm-espanya:0', maxVehPerMin: 10 + i }], { bottleneckNodeId: 'pm-espanya' }));
  }
  assert.equal(candidates.length, 8);
  evaluate(engine, candidates.slice(0, 2), 2); // warm-up (JIT), as the FEAT-007 tick budget test does
  // Best of 3: the full suite runs test files in parallel, on mixed performance/efficiency cores.
  let r = evaluate(engine, candidates, 30);
  let wall = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = performance.now();
    r = evaluate(engine, candidates, 30);
    wall = performance.now() - t0;
    t.diagnostic(`attempt ${attempt + 1}: ${Math.round(wall)} ms, truncated ${r.truncated}`);
    if (wall < 3000 && !r.truncated) break;
  }
  assert.equal(r.truncated, false);
  assert.equal(r.results.length, 8);
  assert.ok(wall < 3000, `evaluation took ${Math.round(wall)} ms`);
  assert.ok(r.wallMs < 3000);
});

test('T22/R14: two evaluations from the same state give identical scores', () => {
  const engine = new PalmaTrafficEngine(false, { seed: 5, now: fixedNow });
  stepN(engine, 60);
  const candidates = generateCandidates(engine, 'pm-arago').slice(0, 4);
  const a = evaluate(engine, candidates, 5);
  const b = evaluate(engine, candidates, 5);
  assert.deepEqual(a.baseline, b.baseline);
  assert.deepEqual(
    a.results.map((r) => [r.planId, r.metrics, r.rank]),
    b.results.map((r) => [r.planId, r.metrics, r.rank])
  );
});

test('T22/R14: the asynchronous evaluation gives the same scores and keeps the event loop running', async () => {
  const engine = new PalmaTrafficEngine(false, { seed: 5, now: fixedNow });
  stepN(engine, 60);
  const candidates = generateCandidates(engine, 'pm-arago').slice(0, 3);
  const sync = evaluate(engine, candidates, 10);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  const async = await evaluateAsync(engine, candidates, 10, { yieldEverySec: 60 });
  clearInterval(timer);
  assert.deepEqual(async.baseline, sync.baseline);
  assert.deepEqual(
    async.results.map((r) => [r.planId, r.metrics]),
    sync.results.map((r) => [r.planId, r.metrics])
  );
  assert.ok(ticks > 0, 'timers fired during the evaluation');
});
