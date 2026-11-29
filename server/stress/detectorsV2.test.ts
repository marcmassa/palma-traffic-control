/**
 * FEAT-011 stress detectors v2: each detector fails a crafted run on the
 * reference network and passes the healthy run (R6), plus detector units,
 * districts (R5) and the new report fields (R7).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DistrictGridlockDetector,
  GrowthWindow,
  NodeGridlockDetector,
  QueueGrowthDetector,
  StressMonitor,
} from './detectors.js';
import { districtBaselines, districtsOf, ISLAND_DISTRICT, UNASSIGNED_DISTRICT } from './districts.js';
import { buildReport, reportMarkdown, writeReports } from './report.js';
import { engineGraph, runStress, type StressVerdict } from './runner.js';
import {
  conservationScenario,
  districtGridlockScenario,
  entryGrowthScenario,
  healthyScenario,
  nodeGridlockScenario,
  phaseGrowthScenario,
  starvationScenario,
  type CraftedScenario,
} from './scenarios.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';

const run = (s: CraftedScenario) => runStress(s.run, s.options);
let healthyVerdict: StressVerdict | undefined;
/** The healthy run (night preset, 1×), shared by every pass case. */
function healthy(): StressVerdict {
  healthyVerdict ??= run(healthyScenario());
  return healthyVerdict;
}
const kinds = (v: StressVerdict) => (v.failures ?? []).map((f) => f.kind);
const failureOf = (v: StressVerdict, kind: string) => (v.failures ?? []).find((f) => f.kind === kind);

test('R6: the healthy run on the reference network passes every detector', () => {
  const v = healthy();
  assert.ok(v.ok, `${v.failure?.kind}: ${v.failure?.detail}`);
  assert.deepEqual(v.failures, []);
  assert.equal(v.simulatedSec, 5400 + 900);
});

// ── T7: R1 entry-queue growth ──

test('R1: growth window needs 30 one-minute intervals, a positive slope and last ≥ first', () => {
  const w = new GrowthWindow();
  for (let i = 0; i < 30; i++) w.push(100 + i);
  assert.equal(w.growing(), false, '30 samples are only 29 minutes');
  w.push(130);
  assert.equal(w.growing(), true);
  const peak = new GrowthWindow();
  for (let i = 0; i <= 30; i++) peak.push(i < 15 ? 100 + i : 125 - i);
  assert.equal(peak.growing(), false, 'grew then fell below the first sample');
  const flat = new GrowthWindow();
  for (let i = 0; i <= 30; i++) flat.push(100);
  assert.equal(flat.growing(), false, 'a full but constant queue is bounded');
});

test('R1: entry growth only counts above 5 min of demand; dropping to it restarts the window', () => {
  const d = new QueueGrowthDetector('unbounded-entry');
  let failure = null;
  for (let m = 1; m <= 40 && !failure; m++) failure = d.sample(m * 60, [{ id: 'o', queue: 10 * m, floor: 50 }]);
  // Above the floor from minute 6; 31 samples → minute 36.
  assert.equal(failure?.kind, 'unbounded-entry');
  assert.equal(failure?.id, 'o');
  assert.equal(failure?.at, 36 * 60);
  const dips = new QueueGrowthDetector('unbounded-entry');
  for (let m = 1; m <= 200; m++) {
    assert.equal(dips.sample(m * 60, [{ id: 'o', queue: m % 25 === 0 ? 40 : 60 + (m % 25), floor: 50 }]), null);
  }
  const monitor = new StressMonitor();
  for (let m = 1; m <= 25; m++) monitor.entryGrowth.sample(m * 60, [{ id: 'o', queue: 100 + m, floor: 50 }]);
  monitor.markDemandNormal(25 * 60);
  for (let m = 26; m <= 40; m++) {
    assert.equal(monitor.entryGrowth.sample(m * 60, [{ id: 'o', queue: 100 + m, floor: 50 }]), null, 'window restarts at 1×');
  }
});

test('R1: closed-gateway scenario on the reference network fails as unbounded entry growth naming the origin', () => {
  const s = entryGrowthScenario();
  assert.ok(s.target?.startsWith('local:isl-'), 'targets a gateway origin');
  const v = run(s);
  const f = failureOf(v, 'unbounded-entry');
  assert.ok(f, `expected unbounded-entry, got ${kinds(v)}`);
  assert.equal(f.id, s.target);
  assert.equal(v.ok, false);
  assert.equal(failureOf(healthy(), 'unbounded-entry'), undefined, 'healthy run passes R1');
});

// ── T8: R2 phase-queue growth ──

test('R2: starved-approach scenario fails as unbounded phase growth naming the phase; healthy passes', () => {
  const s = phaseGrowthScenario();
  const v = run(s);
  const f = failureOf(v, 'unbounded');
  assert.ok(f, `expected unbounded, got ${kinds(v)}`);
  assert.equal(f.id, s.target);
  assert.match(f.detail, /phase queue pm-reina:2: .* above 85\.0/);
  assert.equal(failureOf(healthy(), 'unbounded'), undefined);
});

// ── T9: R3 node gridlock ──

test('R3: node gridlock unit: locks after 5 min of zero discharge with a queue, fails 15 min after 1×', () => {
  const d = new NodeGridlockDetector();
  let failure = null;
  let t = 1;
  for (; t <= 600; t++) assert.equal(d.check(t, [{ id: 'n', discharged: 0, queued: 20 }]), null);
  assert.deepEqual(d.locked, ['n']);
  d.markDemandNormal(600);
  for (; t <= 1600 && !failure; t++) failure = d.check(t, [{ id: 'n', discharged: 0, queued: 20 }]);
  assert.equal(failure?.kind, 'gridlock-node');
  assert.equal(failure?.id, 'n');
  assert.equal(failure?.at, 1500);
  const empty = new NodeGridlockDetector();
  for (t = 1; t <= 3000; t++) assert.equal(empty.check(t, [{ id: 'n', discharged: 0, queued: 0 }]), null, 'no queue, no gridlock');
  assert.equal(empty.finish(t), null);
});

test('R3: every exit of a node closed → gridlock-node naming it; reopened at 1× → it discharges again and passes', () => {
  const s = nodeGridlockScenario(false);
  const v = run(s);
  const f = failureOf(v, 'gridlock-node');
  assert.ok(f, `expected gridlock-node, got ${kinds(v)}`);
  assert.equal(f.id, 'pm-reina');
  assert.equal(f.at, 1200 + 900, 'fails exactly 15 min after demand returned to 1×');
  const lifted = run(nodeGridlockScenario(true));
  assert.ok(lifted.ok, `${lifted.failure?.kind}: ${lifted.failure?.detail}`);
  assert.equal(failureOf(healthy(), 'gridlock-node'), undefined);
});

// ── T10: R4 district gridlock ──

test('R4: district unit: below 10 % for 10 min locks, above 50 % clears, baseline 0 is skipped', () => {
  const base = new Map([
    ['a', 60],
    ['zero', 0],
  ]);
  const d = new DistrictGridlockDetector(base);
  let failure = null;
  let t = 1;
  const tick = (perSec: number) => d.check(t, new Map([['a', perSec], ['zero', 0]]));
  for (; t <= 600; t++) assert.equal(tick(0.05), null, '5 % of baseline');
  d.markDemandNormal(600);
  for (; t <= 1600 && !failure; t++) failure = tick(0.3);
  assert.equal(failure?.kind, 'gridlock-district', '30 % is not a recovery');
  assert.equal(failure?.id, 'a');
  assert.equal(failure?.at, 1500);

  const recovers = new DistrictGridlockDetector(base);
  for (t = 1; t <= 600; t++) recovers.check(t, new Map([['a', 0]]));
  recovers.markDemandNormal(600);
  for (; t <= 1600; t++) assert.equal(recovers.check(t, new Map([['a', t > 900 ? 0.6 : 0]])), null);
  assert.equal(recovers.finish(t), null);
  assert.deepEqual(
    recovers.recoveries().map((r) => r.id),
    ['a'],
    'the district with baseline 0 is excluded'
  );
  assert.equal(recovers.slowest()?.recoverySec, 360, 'back above 50 % in the 6th minute after 1×');
});

test('R4: district cut off → gridlock-district naming it (its node still trickles); cut for 15 min → passes', () => {
  const s = districtGridlockScenario();
  assert.equal(s.target, 'Santa Catalina / Fortí');
  const v = run(s);
  const f = failureOf(v, 'gridlock-district');
  assert.ok(f, `expected gridlock-district, got ${kinds(v)}`);
  assert.equal(f.id, s.target);
  assert.equal(failureOf(v, 'gridlock-node'), undefined, 'the node discharges a trickle: only the district detector fires');
  const lifted = run(districtGridlockScenario(900));
  assert.ok(lifted.ok, `${lifted.failure?.kind}: ${lifted.failure?.detail}`);
  assert.equal(failureOf(healthy(), 'gridlock-district'), undefined);
});

test('R4: baselines come from a 1× warm-up clone and leave the engine untouched', () => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  const before = engine.getTotals();
  const { byNode } = districtsOf(engine.getState());
  const b = districtBaselines(engine, byNode);
  assert.deepEqual(engine.getTotals(), before, 'measured on a clone');
  assert.ok(b.perMin.size > 0);
  for (const v of b.perMin.values()) assert.ok(v > 0);
  assert.ok((b.perMin.get(ISLAND_DISTRICT) ?? 0) > 0, 'island gateways have a baseline');
});

// ── T11: R5 districts ──

test('R5: every urban node maps to exactly one district (its own field); gateways map to island', () => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  const nodes = [...engineGraph(engine).nodes.values()];
  const { byNode, warnings } = districtsOf(engine.getState());
  assert.equal(byNode.size, nodes.length, 'one entry per node');
  assert.deepEqual(warnings, []);
  for (const n of nodes) {
    if (n.kind === 'island-gateway') assert.equal(byNode.get(n.id), ISLAND_DISTRICT, n.id);
    else assert.equal(byNode.get(n.id), n.district, n.id);
  }
  const missing = districtsOf({
    intersections: [
      { id: 'u', kind: 'urban-signal', district: '' },
      { id: 'g', kind: 'island-gateway', district: 'Somewhere' },
    ],
  });
  assert.equal(missing.byNode.get('u'), UNASSIGNED_DISTRICT);
  assert.equal(missing.byNode.get('g'), ISLAND_DISTRICT);
  assert.match(missing.warnings[0], /unassigned.*u/);
});

// ── T12: FEAT-007 detectors on the reference network ──

test('R6: FEAT-007 starvation fails on a stuck controller on the reference network; healthy passes', () => {
  const s = starvationScenario();
  const v = run(s);
  const f = failureOf(v, 'starvation');
  assert.ok(f, `expected starvation, got ${kinds(v)}`);
  assert.ok(f.id?.startsWith(`${s.target}:`) && f.id !== `${s.target}:0`, `a phase of ${s.target} other than 0: ${f.id}`);
  assert.equal(failureOf(healthy(), 'starvation'), undefined);
});

test('R6: FEAT-007 conservation fails when vehicles vanish on the reference network; healthy passes', (t) => {
  t.mock.method(console, 'warn', () => {}); // the engine's own one-time drift warning
  const v = run(conservationScenario(600));
  const f = failureOf(v, 'lost');
  assert.ok(f, `expected lost, got ${kinds(v)}`);
  assert.equal(f.at, 601, 'the tick after the vehicles were deleted');
  assert.equal(failureOf(healthy(), 'lost'), undefined);
});

// ── T13: R7 report fields ──

test('R7: JSON and Markdown reports carry worst entry queue, worst phase queue and slowest-recovering district', () => {
  const verdicts = [healthy(), run(nodeGridlockScenario(false))];
  const report = buildReport(verdicts, { durationSec: 5400, recoverySec: 900, now: new Date(0) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stress-v2-'));
  try {
    const files = writeReports(report, dir);
    const json = JSON.parse(fs.readFileSync(files.json, 'utf8'));
    for (const v of json.runs) {
      assert.equal(typeof v.worstEntryQueue.veh, 'number');
      assert.equal(typeof v.worstEntryQueue.id, 'string');
      assert.equal(typeof v.worstPhaseQueue.veh, 'number');
      assert.equal(typeof v.slowestDistrict.id, 'string');
      assert.ok('recoverySec' in v.slowestDistrict);
    }
    assert.equal(json.runs[1].slowestDistrict.id, 'Centre / Born', 'the cut-off district recovers slowest');
    assert.equal(json.runs[1].slowestDistrict.recoverySec, null);
    const md = fs.readFileSync(files.md, 'utf8');
    assert.match(md, /Worst entry queue \(veh\) \| Worst phase queue \(veh\) \| Slowest-recovering district/);
    assert.match(md, /Centre \/ Born: not recovered, min 0 %/);
    assert.match(md, /gridlock-node at 2100 s \(pm-reina\)/);
    assert.match(md, /also gridlock-district/);
    assert.equal(md, reportMarkdown(report));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
