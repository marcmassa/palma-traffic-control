/**
 * Stress matrix runner (FEAT-007 R1, R6): `npm run stress [-- options]`.
 *
 *   --smoke              6-run subset, 45 min each (the CI subset)
 *   --runs a:b:c,...     explicit runs as demand:incidents:mode
 *   --duration <sec>     stress window per run (default 7200)
 *   --recovery <sec>     recovery tail at 1× (default 900)
 *   --workers <n>        worker threads (default: CPUs − 1, max 8; 1 = in-process)
 *   --out <dir>          report directory (default progress/work/stress)
 *   --max-red-wait <s>   override every phase's starvation bound (harness self-test)
 *
 * Every run is evaluated to its end and every detector failure is reported
 * (FEAT-011 R9). Writes `stress-report.json` and `stress-report.md`; exits 1
 * when a run fails.
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { ControlMode } from '../shared/types.js';
import { buildReport, writeReports } from '../server/stress/report.js';
import {
  allRuns,
  DEMAND_FACTORS,
  INCIDENT_SETS,
  runLabel,
  runStress,
  SMOKE_DEMAND_FACTORS,
  STRESS_MODES,
  type StressOptions,
  type StressRun,
  type StressVerdict,
} from '../server/stress/runner.js';
import { smokeRuns, SMOKE_DURATION_SEC } from '../server/stress/smoke.js';

const __filename = fileURLToPath(import.meta.url);

interface CliOptions {
  runs: StressRun[];
  stress: StressOptions & { durationSec: number; recoverySec: number };
  workers: number;
  out: string;
}

function parseRun(spec: string): StressRun {
  const [demandText, incidents, mode] = spec.split(':');
  const demand = Number(demandText);
  if (![...DEMAND_FACTORS, ...SMOKE_DEMAND_FACTORS].includes(demand as never)) throw new Error(`bad demand factor in "${spec}"`);
  if (!(INCIDENT_SETS as readonly string[]).includes(incidents)) throw new Error(`bad incident set in "${spec}"`);
  if (!(STRESS_MODES as readonly string[]).includes(mode)) throw new Error(`bad control mode in "${spec}"`);
  return { demand: demand as StressRun['demand'], incidents: incidents as StressRun['incidents'], mode: mode as ControlMode };
}

export function parseArgs(argv: string[]): CliOptions {
  const value = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const smoke = argv.includes('--smoke');
  const runsArg = value('--runs');
  const runs = runsArg ? runsArg.split(',').map(parseRun) : smoke ? smokeRuns() : allRuns();
  const durationSec = Number(value('--duration') ?? (smoke ? SMOKE_DURATION_SEC : 7200));
  const recoverySec = Number(value('--recovery') ?? 900);
  const maxRedWait = value('--max-red-wait');
  const cpus = Math.max(1, (os.availableParallelism?.() ?? os.cpus().length) - 1);
  const workers = Math.max(1, Math.min(Number(value('--workers') ?? Math.min(8, cpus)), runs.length));
  return {
    runs,
    // FEAT-011 R9: every run goes to its end so every detector failure is reported.
    stress: { durationSec, recoverySec, collectAll: true, ...(maxRedWait !== undefined ? { maxRedWaitSec: Number(maxRedWait) } : {}) },
    workers,
    out: path.resolve(value('--out') ?? 'progress/work/stress'),
  };
}

/** Runs every run, spreading them over worker threads; a run that throws still yields a verdict. */
export async function runMatrix(runs: StressRun[], stress: StressOptions, workers: number): Promise<StressVerdict[]> {
  if (workers <= 1) return runs.map((run) => runStress(run, stress));
  const verdicts: StressVerdict[] = new Array(runs.length);
  let next = 0;
  const spawn = () =>
    new Promise<void>((resolve) => {
      const worker = new Worker(__filename, { workerData: { stress }, execArgv: process.execArgv });
      const feed = () => {
        if (next >= runs.length) {
          void worker.terminate();
          resolve();
          return;
        }
        const index = next++;
        worker.postMessage({ index, run: runs[index] });
      };
      worker.on('message', (msg: { index: number; verdict: StressVerdict }) => {
        verdicts[msg.index] = msg.verdict;
        feed();
      });
      worker.on('error', (err) => {
        // Mark the runs this worker never finished; the others continue (design: harness continues).
        for (let i = 0; i < runs.length; i++) {
          verdicts[i] ??= {
            run: runs[i],
            ok: false,
            failure: { kind: 'error', at: 0, detail: err.stack ?? String(err) },
            worstQueue: 0,
            worstRedWaitSec: 0,
            throughputVehH: 0,
            closedLinks: [],
            simulatedSec: 0,
            wallMs: 0,
            failures: [],
            worstEntryQueue: null,
            worstPhaseQueue: null,
            slowestDistrict: null,
            warnings: [],
          };
        }
        resolve();
      });
      worker.once('online', feed);
    });
  await Promise.all(Array.from({ length: workers }, spawn));
  return verdicts;
}

export async function main(argv: string[]): Promise<number> {
  const opts = parseArgs(argv);
  const started = Date.now();
  console.log(`Stress: ${opts.runs.length} runs × ${opts.stress.durationSec} s on ${opts.workers} worker(s)`);
  const verdicts = await runMatrix(opts.runs, opts.stress, opts.workers);
  const report = buildReport(verdicts, opts.stress);
  const files = writeReports(report, opts.out);
  for (const v of verdicts) {
    console.log(`${v.ok ? 'PASS' : 'FAIL'} ${runLabel(v.run)}${v.failure ? ` — ${v.failure.kind}: ${v.failure.detail.split('\n')[0]}` : ''}`);
    for (const f of (v.failures ?? []).slice(1)) console.log(`     also ${f.kind} at ${f.at} s${f.id ? ` (${f.id})` : ''}`);
  }
  console.log(`${report.failed}/${report.total} failed in ${Math.round((Date.now() - started) / 1000)} s → ${files.md}`);
  return report.failed > 0 ? 1 : 0;
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  const { stress } = workerData as { stress: StressOptions };
  port.on('message', ({ index, run }: { index: number; run: StressRun }) => {
    port.postMessage({ index, verdict: runStress(run, stress) });
  });
} else if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(2);
    }
  );
}
