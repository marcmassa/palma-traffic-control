/**
 * FEAT-011 stress detectors v2: each detector fails a crafted run on the
 * reference network and passes the healthy run (R6), plus detector units,
 * districts (R5) and the new report fields (R7).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DistrictGridlockDetector,
  GROWTH_MIN_SLOPE_VEH_PER_MIN,
  GROWTH_WINDOW_MIN,
  GrowthWindow,
  NodeGridlockDetector,
  PHASE_FLOOR_SHARE,
  QueueGrowthDetector,
  StressMonitor,
} from './detectors.js';
import { districtBaselines, districtsOf, ISLAND_DISTRICT, UNASSIGNED_DISTRICT } from './districts.js';
import { buildReport, reportMarkdown, writeReports } from './report.js';
import { approachStorage, engineGraph, runStress, type StressHookContext, type StressVerdict } from './runner.js';
import { SMOKE_DURATION_SEC } from './smoke.js';
import {
  conservationScenario,
  districtGridlockScenario,
  entryBacklogOnlyScenario,
  entryGrowthScenario,
  healthyScenario,
  nodeGridlockScenario,
  phaseGrowthScenario,
  starvationScenario,
  stopLineGrowthScenario,
  type CraftedScenario,
} from './scenarios.js';
import { phaseQueue } from '../network/flow.js';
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

test('R1: growth window needs 30 one-minute intervals, a slope > 0.5 veh/min and last ≥ first', () => {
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

test('R1, R2 (amendment 2026-11-29 (b)): a full, flat queue is not growth; a slope just above 0.5 veh/min is', () => {
  assert.equal(GROWTH_MIN_SLOPE_VEH_PER_MIN, 0.5);
  // A stop line that crossed its floor, filled to storage and stays there (the matrix pattern of
  // 84–85 of 85 veh): positive LS slope ≈ 0.1 veh/min and last ≥ first, but not growth.
  const filled = (m: number) => Math.min(85, 69 + m * 2) - (m % 2 === 0 ? 0 : 0.4);
  const flatFull = new GrowthWindow();
  for (let m = 0; m <= 30; m++) flatFull.push(m < 5 ? 69 + m : 85 - (m % 3 === 0 ? 1 : 0));
  assert.ok(flatFull.slope() > 0 && flatFull.slope() <= 0.5, `slope ${flatFull.slope()}`);
  assert.equal(flatFull.growing(), false, 'filled then flat');
  const exactly = new GrowthWindow();
  for (let m = 0; m <= 30; m++) exactly.push(100 + 0.5 * m);
  assert.equal(exactly.growing(), false, 'slope 0.5 is not above 0.5');
  const above = new GrowthWindow();
  for (let m = 0; m <= 30; m++) above.push(100 + 0.51 * m);
  assert.equal(above.growing(), true, 'slope 0.51 veh/min fails');
  for (const kind of ['unbounded-entry', 'unbounded'] as const) {
    const flat = new QueueGrowthDetector(kind);
    const steep = new QueueGrowthDetector(kind);
    let failure = null;
    for (let m = 1; m <= 120; m++) {
      assert.equal(flat.sample(m * 60, [{ id: 'q', queue: filled(m), floor: 68 }]), null, `${kind}: flat full queue passes`);
      failure ??= steep.sample(m * 60, [{ id: 'q', queue: 70 + 0.51 * m, floor: 68 }]);
    }
    assert.equal(failure?.kind, kind, `${kind}: slope 0.51 veh/min fails`);
    assert.equal(failure?.at, (GROWTH_WINDOW_MIN + 1) * 60);
  }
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

// ── T8, T22: R2 stop-line queue growth (amendment 2026-11-29: entry backlog excluded, floor 80 %) ──

/**
 * Runs a scenario while recording, once per simulated minute, the stop-line queue
 * of `key` and the entry backlog of the origins at that phase.
 */
function runTracing(s: CraftedScenario, key: string) {
  const trace = new Map<number, { stopLine: number; backlog: number }>();
  let storage = 0;
  const onTick = s.options.hooks?.onTick;
  const options = {
    ...s.options,
    hooks: {
      ...s.options.hooks,
      onTick: (ctx: StressHookContext) => {
        onTick?.(ctx);
        if (ctx.t === 0) storage = approachStorage(ctx.graph, key);
        if (ctx.t % 60 !== 0) return;
        let backlog = 0;
        for (const o of ctx.graph.origins.values()) if (`${o.nodeId}:${o.phaseIndex}` === key) backlog += o.queuedVeh;
        // State at the start of tick t = state sampled at the end of tick t − 1 (minute sample at t).
        trace.set(ctx.t, { stopLine: phaseQueue(ctx.graph, key), backlog });
      },
    },
  };
  return { verdict: runStress(s.run, options), trace, storage: () => storage };
}
const vehOf = (detail: string) => Number(/: ([\d.]+) veh above ([\d.]+)/.exec(detail)?.[1]);
const floorOf = (detail: string) => Number(/: [\d.]+ veh above ([\d.]+)/.exec(detail)?.[1]);

test('R2: unit: a stop-line queue counts only above its floor; at the floor the window restarts', () => {
  const d = new QueueGrowthDetector('unbounded');
  let failure = null;
  for (let m = 1; m <= 40 && !failure; m++) failure = d.sample(m * 60, [{ id: 'n:0', queue: 80 + m * 0.6, floor: 80 }]);
  assert.equal(failure?.kind, 'unbounded');
  assert.equal(failure?.at, (GROWTH_WINDOW_MIN + 1) * 60, 'above the floor from minute 1, 31 samples');
  assert.match(failure?.detail ?? '', /^stop-line queue of phase n:0: /);
  const atFloor = new QueueGrowthDetector('unbounded');
  for (let m = 1; m <= 120; m++) {
    assert.equal(atFloor.sample(m * 60, [{ id: 'n:0', queue: m % 20 === 0 ? 80 : 81 + (m % 20) * 0.1, floor: 80 }]), null);
  }
  assert.equal(PHASE_FLOOR_SHARE, 0.8);
});

test('R2: starved corridor phase (no entry backlog) fails as stop-line growth above 80 % of its approach storage', () => {
  const s = stopLineGrowthScenario();
  const { verdict: v, trace, storage } = runTracing(s, s.target as string);
  const f = failureOf(v, 'unbounded');
  assert.ok(f, `expected unbounded, got ${kinds(v)}`);
  assert.equal(f.id, s.target);
  assert.deepEqual(
    (v.failures ?? []).map((x) => `${x.kind} ${x.id}`),
    [`unbounded ${s.target}`],
    'the starved phase is the only failure'
  );
  assert.ok(storage() > 0);
  assert.equal(floorOf(f.detail), Number((PHASE_FLOOR_SHARE * storage()).toFixed(1)), 'floor = 80 % of approach storage');
  const veh = vehOf(f.detail);
  assert.ok(veh > PHASE_FLOOR_SHARE * storage() && veh <= storage(), `${veh} within (80 %, 100 %] of ${storage()}`);
  // The window really grew: 30 min before the failure the stop line was above the floor and lower.
  const start = trace.get(f.at - GROWTH_WINDOW_MIN * 60);
  const end = trace.get(f.at);
  assert.ok(start && end, 'traced');
  assert.ok(start.stopLine > PHASE_FLOOR_SHARE * storage() && end.stopLine > start.stopLine, JSON.stringify({ start, end }));
  for (const p of trace.values()) assert.equal(p.backlog, 0, 'no entry backlog at the phase: only the stop line is counted');
  assert.equal(failureOf(healthy(), 'unbounded'), undefined);
});

test('R2: a phase with a large entry backlog: its stop line fills to storage and stays flat (not growth), R1 reports the backlog', () => {
  // Amendment 2026-11-29 (b): before, the full-but-flat stop line (85.0 of 85 veh) counted as R2
  // growth. With slope > 0.5 veh/min it does not; the backlog behind it is R1's alone.
  const s = phaseGrowthScenario();
  const { verdict: v, trace, storage } = runTracing(s, s.target as string);
  const entry = failureOf(v, 'unbounded-entry');
  assert.equal(entry?.id, `local:${s.target}`, `R1 fires on the phase's origin, got ${kinds(v)}`);
  assert.equal(
    (v.failures ?? []).find((f) => f.kind === 'unbounded' && f.id === s.target),
    undefined,
    'R2 does not count the backlog and a flat full stop line is not growth'
  );
  const at = trace.get(entry.at);
  assert.ok(at && at.backlog > 1, `backlog behind the stop line at ${entry.at} s: ${at?.backlog}`);
  assert.ok(at.stopLine <= storage() + 1e-6, 'stop line capped by storage');
  assert.ok(at.stopLine > PHASE_FLOOR_SHARE * storage(), 'stop line above its R2 floor (full)');
});

test('R2 passes and R1 fails when only the entry backlog grows (metered gateway origin)', () => {
  const s = entryBacklogOnlyScenario();
  const v = run(s);
  const entry = failureOf(v, 'unbounded-entry');
  assert.ok(entry, `expected unbounded-entry, got ${kinds(v)}`);
  assert.equal(entry.id, s.target);
  assert.equal(failureOf(v, 'unbounded'), undefined, 'the stop line does not grow: R2 does not count the backlog');
  assert.deepEqual(kinds(v), ['unbounded-entry']);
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

// ── T22: R9 every detector evaluated to the end, every failure reported ──

test('R9: the monitor reports every (detector, element) failure with its time, once per element', () => {
  const m = new StressMonitor();
  const totals = { entered: 0, exited: 0, inNetwork: 0 };
  const phases = [
    { id: 'a:0', demand: true, green: false, boundSec: 10 },
    { id: 'b:0', demand: true, green: false, boundSec: 20 },
  ];
  for (let t = 1; t <= 40; t++) m.check({ t, totals, links: [], phases });
  for (let k = 1; k <= 31; k++) {
    m.check({
      t: 40 + k,
      totals,
      links: [],
      phases,
      entries: [
        { id: 'o1', queue: 100 + k, floor: 50 },
        { id: 'o2', queue: 200 + k, floor: 50 },
      ],
    });
  }
  assert.deepEqual(
    m.failures.map((f) => [f.kind, f.id, f.at]),
    [
      ['starvation', 'a:0', 11],
      ['starvation', 'b:0', 21],
      ['unbounded-entry', 'o1', 71],
      ['unbounded-entry', 'o2', 71],
    ]
  );
  assert.equal(m.failure?.id, 'a:0', 'the first failure of the run is kept');
});

test('R9: a stress run is evaluated to its end by default and reports every failure', () => {
  const v = runStress({ demand: 2, incidents: 'none', mode: 'manual' }, { durationSec: 120, recoverySec: 60, maxRedWaitSec: -1000 });
  assert.equal(v.simulatedSec, 180, 'not stopped at the first failure');
  const ids = (v.failures ?? []).map((f) => f.id);
  assert.ok(ids.length > 1, `several elements fail: ${ids.length}`);
  assert.equal(new Set(ids).size, ids.length, 'one entry per element');
  for (const f of v.failures ?? []) assert.ok(f.id && f.at > 0, 'element and time');
  const first = runStress({ demand: 2, incidents: 'none', mode: 'manual' }, { durationSec: 120, recoverySec: 60, maxRedWaitSec: -1000, collectAll: false });
  assert.ok(first.simulatedSec < 180, 'collectAll: false still stops at the first failure');
});

test('R9: the CLI matrix report lists every failure of every run with element and time', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'stress-r9-'));
  try {
    const res = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/stress.ts', '--runs', '2:none:manual', '--duration', '120', '--recovery', '60', '--max-red-wait', '-1000', '--workers', '1', '--out', out],
      { cwd: path.resolve(import.meta.dirname, '../..'), encoding: 'utf8', timeout: 60_000 }
    );
    assert.equal(res.status, 1, res.stderr || res.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(out, 'stress-report.json'), 'utf8'));
    const v = report.runs[0];
    assert.equal(v.simulatedSec, 180, 'run evaluated to its end');
    assert.ok(v.failures.length > 1);
    const md = fs.readFileSync(path.join(out, 'stress-report.md'), 'utf8');
    assert.match(md, new RegExp(`\\+${v.failures.length - 1} more`));
    for (const f of v.failures.slice(1)) assert.ok(md.includes(`also ${f.kind} at ${f.at} s (${f.id})`), f.id);
    assert.ok(md.includes(`starvation at ${v.failures[0].at} s (${v.failures[0].id}): `));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

// ── T22: R10 smoke long enough for growth ──

test('R10: the smoke subset runs ≥ 45 simulated minutes, enough for a growth window to complete and fire', () => {
  assert.ok(SMOKE_DURATION_SEC >= 45 * 60);
  assert.ok(SMOKE_DURATION_SEC > (GROWTH_WINDOW_MIN + 1) * 60, 'the 31-sample window fits inside the stress window');
  const s = entryBacklogOnlyScenario();
  const v = runStress(s.run, { ...s.options, durationSec: SMOKE_DURATION_SEC });
  const f = failureOf(v, 'unbounded-entry');
  assert.ok(f && f.at <= SMOKE_DURATION_SEC, `growth fires within a smoke-length run: ${f?.at}`);
});
