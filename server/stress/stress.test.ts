/**
 * FEAT-007 stress harness tests: detector units (T10), the CI smoke subset (T9)
 * and the report / exit code of the CLI (T11).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ConservationDetector,
  GridlockDetector,
  StarvationDetector,
  StressMonitor,
  UnboundedGrowthDetector,
} from './detectors.js';
import { buildReport, reportMarkdown } from './report.js';
import { allRuns, DEMAND_FACTORS, INCIDENT_SETS, runLabel, runStress, STRESS_MODES } from './runner.js';
import { SMOKE_DURATION_SEC, smokeRuns } from './smoke.js';

// ── T10: detectors fire on crafted failing traces, stay silent on healthy ones ──

test('R2: conservation detector fails the tick where vehicles disappear, silent while balanced', () => {
  const healthy = new ConservationDetector();
  for (let t = 1; t <= 100; t++) {
    assert.equal(healthy.check(t, { entered: 10 * t, exited: 4 * t, inNetwork: 6 * t }), null);
  }
  const broken = new ConservationDetector();
  assert.equal(broken.check(1, { entered: 10, exited: 4, inNetwork: 6 }), null);
  const failure = broken.check(2, { entered: 20, exited: 8, inNetwork: 12 - 1e-5 });
  assert.equal(failure?.kind, 'lost');
  assert.equal(failure?.at, 2, 'reports the tick');
});

test('R3: unbounded growth fails after 30 min above storage and growing, not when bounded', () => {
  const growing = new UnboundedGrowthDetector();
  let failure = null;
  for (let t = 1; t <= 1900 && !failure; t++) {
    failure = growing.check(t, [{ id: 'link-a', queue: 101 + t * 0.01, storage: 100 }]);
  }
  assert.equal(failure?.kind, 'unbounded');
  assert.equal(failure?.id, 'link-a', 'reports the link');
  assert.ok((failure?.at ?? 0) >= 1801, 'only after a full 30-minute window');

  const atStorage = new UnboundedGrowthDetector();
  const stuck = new UnboundedGrowthDetector();
  const dips = new UnboundedGrowthDetector();
  for (let t = 1; t <= 4000; t++) {
    // Full but not growing; below storage; above storage but dropping under it every 20 min.
    assert.equal(stuck.check(t, [{ id: 's', queue: 150, storage: 100 }]), null);
    assert.equal(atStorage.check(t, [{ id: 'b', queue: 100, storage: 100 }]), null);
    assert.equal(dips.check(t, [{ id: 'd', queue: t % 1200 === 0 ? 90 : 101 + (t % 1200) * 0.01, storage: 100 }]), null);
  }
});

test('R4: starvation fires when a phase with demand waits past its bound, silent within it', () => {
  const starving = new StarvationDetector();
  let failure = null;
  for (let t = 1; t <= 200 && !failure; t++) {
    failure = starving.check(t, [
      { id: 'n:0', demand: true, green: true, boundSec: 100 },
      { id: 'n:1', demand: true, green: false, boundSec: 100 },
    ]);
  }
  assert.equal(failure?.kind, 'starvation');
  assert.equal(failure?.id, 'n:1', 'reports the phase');
  assert.equal(failure?.at, 101);

  const cycling = new StarvationDetector();
  for (let t = 1; t <= 2000; t++) {
    const firstGreen = t % 90 < 45;
    const out = cycling.check(t, [
      { id: 'n:0', demand: true, green: firstGreen, boundSec: 100 },
      { id: 'n:1', demand: true, green: !firstGreen, boundSec: 100 },
      { id: 'n:2', demand: false, green: false, boundSec: 10 },
    ]);
    assert.equal(out, null);
  }
  assert.ok(cycling.worstRedWaitSec >= 45 && cycling.worstRedWaitSec <= 46);
});

test('R5: gridlock fails only when zero throughput does not recover 15 min after demand is back to 1×', () => {
  const stuck = new GridlockDetector();
  let failure = null;
  let t = 0;
  for (t = 1; t <= 600; t++) assert.equal(stuck.check(t, 0, 500), null);
  assert.ok(stuck.gridlocked, '5 min of zero throughput with vehicles = gridlock');
  stuck.markDemandNormal(600);
  for (; t <= 1600 && !failure; t++) failure = stuck.check(t, 0, 500);
  assert.equal(failure?.kind, 'gridlock');
  assert.equal(failure?.at, 1500, 'fails 15 min after demand returned to 1×');

  const recovers = new GridlockDetector();
  for (t = 1; t <= 600; t++) recovers.check(t, 0, 500);
  recovers.markDemandNormal(600);
  for (; t <= 1000; t++) assert.equal(recovers.check(t, 0, 500), null);
  assert.equal(recovers.check(t, 3, 497), null, 'throughput returns within the window');
  assert.equal(recovers.gridlocked, false);
  assert.equal(recovers.finish(t), null);

  const empty = new GridlockDetector();
  for (t = 1; t <= 2000; t++) assert.equal(empty.check(t, 0, 0), null, 'an empty network is not gridlocked');
  const endsStuck = new GridlockDetector();
  for (t = 1; t <= 400; t++) endsStuck.check(t, 0, 10);
  assert.equal(endsStuck.finish(400)?.kind, 'gridlock', 'a run that ends gridlocked fails');
});

test('R2–R5: the monitor keeps the first failure', () => {
  const monitor = new StressMonitor();
  const links = [{ id: 'l', queue: 1, storage: 10 }];
  const phases = [{ id: 'p', demand: false, green: false, boundSec: 10 }];
  assert.equal(monitor.check({ t: 1, totals: { entered: 5, exited: 1, inNetwork: 4 }, links, phases }), null);
  monitor.check({ t: 2, totals: { entered: 6, exited: 1, inNetwork: 4 }, links, phases });
  monitor.check({ t: 3, totals: { entered: 7, exited: 2, inNetwork: 3 }, links, phases });
  assert.equal(monitor.failure?.kind, 'lost');
  assert.equal(monitor.failure?.at, 2);
});

// ── R1: the matrix ──

test('R1: the full matrix is every demand × incident set × control mode', () => {
  const runs = allRuns();
  assert.equal(runs.length, DEMAND_FACTORS.length * INCIDENT_SETS.length * STRESS_MODES.length);
  assert.deepEqual([...DEMAND_FACTORS], [1.5, 2, 3]);
  assert.deepEqual([...INCIDENT_SETS], ['none', 'two-closures', 'gateway-closed']);
  for (const mode of ['manual', 'adaptive', 'actuated', 'green-wave']) {
    assert.ok((STRESS_MODES as string[]).includes(mode), `matrix covers ${mode}`);
  }
  assert.equal(new Set(runs.map(runLabel)).size, runs.length, 'no duplicate runs');
});

// ── T9: smoke subset ──

// FEAT-011 R10: 45 min of stress, evaluated to the end (R9). The growth detectors
// (FEAT-011 R1 entry backlog, R2 stop line) are reported, not gated: on the
// reference network every smoke run is over capacity and fails them legitimately
// (`progress/impl_stress-detectors-v2.md`, amendment 2026-11-29). Every other
// invariant gates CI.
const isGrowth = (f: { kind: string; detail: string }) =>
  f.kind === 'unbounded-entry' || (f.kind === 'unbounded' && f.detail.startsWith('stop-line queue'));

test('R1, R2–R5: smoke subset (6 runs × 45 min + recovery) passes every non-growth invariant; growth failures reported', (t) => {
  const runs = smokeRuns();
  assert.equal(runs.length, 6);
  for (const set of [DEMAND_FACTORS, INCIDENT_SETS, STRESS_MODES] as const) {
    for (const value of set) {
      assert.ok(
        runs.some((r) => r.demand === value || r.incidents === value || r.mode === value),
        `smoke covers ${value}`
      );
    }
  }
  for (const run of runs) {
    const verdict = runStress(run, { durationSec: SMOKE_DURATION_SEC });
    const failures = verdict.failures ?? [];
    const gated = failures.filter((f) => !isGrowth(f));
    assert.deepEqual(gated, [], `${runLabel(run)}: ${gated.map((f) => `${f.kind} ${f.detail}`).join('; ')}`);
    assert.notEqual(verdict.failure?.kind, 'error', verdict.failure?.detail);
    const growth = failures.filter(isGrowth);
    t.diagnostic(
      `${runLabel(run)}: ${growth.length} growth failure(s)` +
        (growth.length > 0 ? ` — first ${growth[0].kind} ${growth[0].id} at ${growth[0].at} s` : '')
    );
    assert.equal(verdict.simulatedSec, SMOKE_DURATION_SEC + 900, 'evaluated to the end');
    assert.ok(verdict.throughputVehH > 0);
    if (run.incidents !== 'none') assert.ok(verdict.closedLinks.length >= 2, 'incidents close links');
  }
});

test('R6: an exception inside a run becomes a failed verdict, the harness continues', () => {
  const verdict = runStress(
    { demand: 2, incidents: 'none', mode: 'manual' },
    // A corridor between nodes that do not exist: the engine constructor throws NetworkDataError.
    {
      durationSec: 10,
      engine: {
        network: {
          intersections: [],
          segments: [{ id: 'ghost', fromId: 'a', toId: 'b', fromPhaseIndex: 0, toPhaseIndex: 0, scope: 'urban', path: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }], capacityVehPerMin: 10 }],
        } as never,
      },
    }
  );
  assert.equal(verdict.ok, false);
  assert.equal(verdict.failure?.kind, 'error');
  assert.match(verdict.failure?.detail ?? '', /ghost/);
});

// ── T11: reports and exit code ──

function runCli(args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'scripts/stress.ts', ...args], {
    cwd: path.resolve(import.meta.dirname, '../..'),
    encoding: 'utf8',
    timeout: 60_000,
  });
}

test('R6: the CLI writes JSON + Markdown with every run and exits 0 when all pass', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'stress-ok-'));
  try {
    const runs = '1.5:none:manual,3:gateway-closed:adaptive';
    const res = runCli(['--runs', runs, '--duration', '120', '--recovery', '60', '--workers', '2', '--out', out]);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(out, 'stress-report.json'), 'utf8'));
    assert.equal(report.total, 2);
    assert.equal(report.failed, 0);
    for (const v of report.runs) {
      assert.equal(v.ok, true);
      for (const field of ['worstQueue', 'worstRedWaitSec', 'throughputVehH']) assert.equal(typeof v[field], 'number');
    }
    const md = fs.readFileSync(path.join(out, 'stress-report.md'), 'utf8');
    assert.match(md, /1\.5x\/none\/manual \| PASS/);
    assert.match(md, /3x\/gateway-closed\/adaptive \| PASS/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('R6: one failing run → reports list it and the process exits 1', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'stress-fail-'));
  try {
    // A negative starvation bound makes every phase with demand fail on its first red second.
    const res = runCli(['--runs', '2:two-closures:green-wave', '--duration', '60', '--recovery', '0', '--max-red-wait', '-1000', '--workers', '1', '--out', out]);
    assert.equal(res.status, 1, res.stderr || res.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(out, 'stress-report.json'), 'utf8'));
    assert.equal(report.failed, 1);
    assert.equal(report.runs[0].failure.kind, 'starvation');
    assert.match(fs.readFileSync(path.join(out, 'stress-report.md'), 'utf8'), /FAIL \| starvation at \d+ s \(/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('R6: markdown report has a row per run with verdict, worst queue, red wait and throughput', () => {
  const verdicts = smokeRuns().map((run, i) => ({
    run,
    ok: i !== 2,
    ...(i === 2 ? { failure: { kind: 'gridlock' as const, at: 900, detail: 'stuck' } } : {}),
    worstQueue: 10 + i,
    worstRedWaitSec: 60,
    throughputVehH: 1000,
    closedLinks: [],
    simulatedSec: 100,
    wallMs: 1,
  }));
  const md = reportMarkdown(buildReport(verdicts, { durationSec: 7200, recoverySec: 900, now: new Date(0) }));
  for (const v of verdicts) assert.ok(md.includes(`| ${runLabel(v.run)} | ${v.ok ? 'PASS' : 'FAIL'} |`));
  assert.match(md, /gridlock at 900 s/);
  assert.match(md, /1 failed/);
});
