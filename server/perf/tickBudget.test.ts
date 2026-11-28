/**
 * FEAT-007 R15 (T20): on a network ten times the reference size, the 95th
 * percentile of `step(1)` over 600 ticks stays under 50 ms.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSyntheticNetwork, referenceNetwork } from '../stress/syntheticNetwork.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';

const TICKS = 600;
const BUDGET_P95_MS = 50;

test('R15: 10× network — p95 of step(1) over 600 ticks < 50 ms', (t) => {
  const ref = referenceNetwork();
  const network = buildSyntheticNetwork(10);
  assert.equal(network.intersections.length, ref.intersections.length * 10);
  assert.ok(network.segments.length >= ref.segments.length * 10, 'ten copies plus stitching corridors');
  const engine = new PalmaTrafficEngine(false, { network, now: () => 0 });
  engine.setMode('adaptive');
  for (let i = 0; i < 20; i++) engine.step(1); // warm-up (JIT)
  const times: number[] = [];
  for (let i = 0; i < TICKS; i++) {
    const t0 = performance.now();
    engine.step(1);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(TICKS * 0.5)];
  const p95 = times[Math.floor(TICKS * 0.95)];
  t.diagnostic(`10× network (${network.intersections.length} nodes, ${network.segments.length} links): p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, max ${times[TICKS - 1].toFixed(2)} ms`);
  assert.ok(p95 < BUDGET_P95_MS, `p95 ${p95.toFixed(2)} ms ≥ ${BUDGET_P95_MS} ms`);
  const totals = engine.getTotals();
  assert.ok(Math.abs(totals.entered - totals.inNetwork - totals.exited) < 1e-6, 'conservation holds at scale');
});
