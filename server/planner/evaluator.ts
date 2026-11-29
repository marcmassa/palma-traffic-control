import type { CandidatePlan, PlanAction, PlanEvaluation, RunMetrics } from '../../shared/types.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';
import { applyActions } from './applier.js';

/**
 * Plan evaluation on engine clones (FEAT-006 R3, R4, R5, R13, R14). One quiet
 * snapshot of the live engine is taken; the baseline (do nothing) and every
 * candidate run on their own clone of that snapshot, so they share state and
 * seed and never touch the live engine.
 */

export const EVALUATION_HORIZON_MIN = 30;
/** Weight of vehicle-hours waiting at origins in the score (Q2). */
export const ORIGIN_QUEUE_WEIGHT = 0.5;
/** A candidate is recommended only when it beats the baseline by this share (R5). */
export const MIN_IMPROVEMENT = 0.05;
/** Wall-time budget of one evaluation (R13). */
export const EVALUATION_BUDGET_MS = 3_000;

export function scoreOf(delayVehH: number, originQueueVehH: number): number {
  return delayVehH + ORIGIN_QUEUE_WEIGHT * originQueueVehH;
}

export interface RunSample {
  /** Vehicles delayed now: stop-line queues plus the slowed share of moving vehicles. */
  delayVeh: number;
  /** Vehicles queued at stop lines. */
  queuedVeh: number;
  originQueuedVeh: number;
  /** Vehicles that left the network / passed a stop line during the step. */
  exited: number;
  discharged: number;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Integrates per-step samples into run metrics (R4):
 * delay = Σ_t delayVeh × dt, origin queue = Σ_t originQueuedVeh × dt (veh-h),
 * score = delay + 0.5 × origin queue, average wait = stop-line queue veh-s /
 * vehicles discharged, peak queue = max stop-line queue, throughput = exits per hour.
 */
export class RunAccumulator {
  private delayVehSec = 0;
  private originVehSec = 0;
  private queuedVehSec = 0;
  private discharged = 0;
  private exited = 0;
  private peak = 0;
  private elapsedSec = 0;
  private nextMinute = 60;
  private byMinute: number[] = [];

  add(s: RunSample, dtSec: number): void {
    this.delayVehSec += s.delayVeh * dtSec;
    this.originVehSec += s.originQueuedVeh * dtSec;
    this.queuedVehSec += s.queuedVeh * dtSec;
    this.discharged += s.discharged;
    this.exited += s.exited;
    this.peak = Math.max(this.peak, s.queuedVeh);
    this.elapsedSec += dtSec;
    while (this.elapsedSec + 1e-9 >= this.nextMinute) {
      this.byMinute.push(round3(this.score()));
      this.nextMinute += 60;
    }
  }

  /** Score so far, in vehicle-hours. */
  score(): number {
    return scoreOf(this.delayVehSec / 3600, this.originVehSec / 3600);
  }

  metrics(): RunMetrics {
    const hours = this.elapsedSec / 3600;
    return {
      delayVehH: round3(this.delayVehSec / 3600),
      originQueueVehH: round3(this.originVehSec / 3600),
      score: round3(this.score()),
      avgWaitSec: Math.round(this.discharged > 0 ? this.queuedVehSec / this.discharged : 0),
      peakQueue: Math.round(this.peak),
      throughputVehH: Math.round(hours > 0 ? this.exited / hours : 0),
      scoreByMinute: [...this.byMinute],
    };
  }
}

/** Quiet copy of the engine to evaluate from (no events, no history, running). */
export function snapshotOf(engine: PalmaTrafficEngine): PalmaTrafficEngine {
  const snap = engine.clone({ events: false, history: false });
  snap.setPaused(false);
  return snap;
}

/** Simulated seconds stepped between two yields of an asynchronous evaluation. */
export const YIELD_EVERY_SEC = 300;

/** Steps one run, yielding every `chunkSec` simulated seconds; returns its metrics. */
function* runSteps(
  snapshot: PalmaTrafficEngine,
  actions: readonly PlanAction[],
  horizonSec: number,
  chunkSec: number
): Generator<void, RunMetrics> {
  const run = snapshot.clone({ events: false, history: false });
  run.setPaused(false);
  if (actions.length > 0) applyActions(run, actions);
  const acc = new RunAccumulator();
  for (let t = 0; t < horizonSec; t++) {
    run.step(1);
    acc.add(run.getRunSample(), 1);
    if ((t + 1) % chunkSec === 0 && t + 1 < horizonSec) yield;
  }
  return acc.metrics();
}

function drain<T>(gen: Generator<void, T>): T {
  for (;;) {
    const next = gen.next();
    if (next.done) return next.value;
  }
}

/** Runs `actions` on a fresh clone of `snapshot` for `horizonSec` simulated seconds. */
export function runPlan(snapshot: PalmaTrafficEngine, actions: readonly PlanAction[], horizonSec: number): RunMetrics {
  return drain(runSteps(snapshot, actions, horizonSec, Number.POSITIVE_INFINITY));
}

/** Ranks candidates by improvement over the baseline; under `minImprovement` → not recommended (R5). */
export function rankResults(
  baseline: RunMetrics,
  runs: Array<{ planId: string; metrics: RunMetrics }>,
  minImprovement = MIN_IMPROVEMENT
): PlanEvaluation[] {
  const improvementOf = (m: RunMetrics) => (baseline.score > 0 ? (baseline.score - m.score) / baseline.score : 0);
  return runs
    .map((r) => ({ ...r, improvement: improvementOf(r.metrics) }))
    .sort((a, b) => b.improvement - a.improvement || a.planId.localeCompare(b.planId))
    .map((r, i) => ({
      planId: r.planId,
      metrics: r.metrics,
      improvementPct: Math.round(r.improvement * 1000) / 10,
      recommended: r.improvement >= minImprovement - 1e-12,
      rank: i + 1,
    }));
}

export interface EvaluateOptions {
  budgetMs?: number;
  minImprovement?: number;
  /** Wall clock in ms (tests force a budget overrun). */
  now?: () => number;
  /** Asynchronous evaluation: simulated seconds between yields (default 300). */
  yieldEverySec?: number;
}

export interface EvaluationResult {
  baseline: RunMetrics;
  results: PlanEvaluation[];
  wallMs: number;
  /** The budget ran out: only the candidates evaluated so far are ranked. */
  truncated: boolean;
}

/** Evaluation of several candidate groups (one per predicted bottleneck) that share one baseline. */
export interface GroupsEvaluationResult {
  baseline: RunMetrics;
  /** One result per input group, same order; each carries the shared baseline. */
  groups: EvaluationResult[];
  wallMs: number;
  /** The budget ran out before every candidate of every group was run. */
  truncated: boolean;
}

/**
 * Core of an evaluation: one snapshot, one baseline run shared by every group
 * (all groups start from the same state and seed, so the do-nothing run is the
 * same for each), then the candidates round-robin across groups — first
 * candidate of every group, then the second… — so a budget cut leaves every
 * group with its leading (kind-interleaved) candidates. Yields between chunks
 * of simulation; `elapsed()` is the compute time spent so far.
 */
function* evaluationSteps(
  engine: PalmaTrafficEngine,
  groups: ReadonlyArray<readonly CandidatePlan[]>,
  horizonMin: number,
  opts: EvaluateOptions,
  elapsed: () => number,
  chunkSec: number
): Generator<void, GroupsEvaluationResult> {
  const budget = opts.budgetMs ?? EVALUATION_BUDGET_MS;
  const horizonSec = Math.round(horizonMin * 60);
  const snapshot = snapshotOf(engine);
  const baseline = yield* runSteps(snapshot, [], horizonSec, chunkSec);
  const runs: Array<Array<{ planId: string; metrics: RunMetrics }>> = groups.map(() => []);
  let truncated = false;
  let lastRunMs = elapsed();
  const longest = Math.max(0, ...groups.map((g) => g.length));
  outer: for (let i = 0; i < longest; i++) {
    for (let g = 0; g < groups.length; g++) {
      const plan = groups[g][i];
      if (!plan) continue;
      const start = elapsed();
      // Stop before a run that would not fit in what is left of the budget.
      if (start + lastRunMs > budget) {
        truncated = true;
        break outer;
      }
      runs[g].push({ planId: plan.id, metrics: yield* runSteps(snapshot, plan.actions, horizonSec, chunkSec) });
      lastRunMs = elapsed() - start;
    }
  }
  const wallMs = Math.round(elapsed());
  return {
    baseline,
    groups: groups.map((plans, g) => ({
      baseline,
      results: rankResults(baseline, runs[g], opts.minImprovement),
      wallMs,
      truncated: runs[g].length < plans.length,
    })),
    wallMs,
    truncated,
  };
}

function single(r: GroupsEvaluationResult): EvaluationResult {
  return r.groups[0];
}

/**
 * Evaluates the baseline and each plan from one snapshot of `engine` over
 * `horizonMin` (R3), scores and ranks them (R4, R5) within the wall-time
 * budget (R13). Deterministic for a given engine state (R14).
 */
export function evaluate(
  engine: PalmaTrafficEngine,
  plans: readonly CandidatePlan[],
  horizonMin = EVALUATION_HORIZON_MIN,
  opts: EvaluateOptions = {}
): EvaluationResult {
  return single(evaluateGroups(engine, [plans], horizonMin, opts));
}

/**
 * Evaluates several candidate groups from one snapshot of `engine` with one
 * shared baseline, within one wall-time budget (R13); candidates run
 * round-robin across groups, so a cut keeps partial results for every group.
 */
export function evaluateGroups(
  engine: PalmaTrafficEngine,
  groups: ReadonlyArray<readonly CandidatePlan[]>,
  horizonMin = EVALUATION_HORIZON_MIN,
  opts: EvaluateOptions = {}
): GroupsEvaluationResult {
  const now = opts.now ?? (() => performance.now());
  const t0 = now();
  return drain(evaluationSteps(engine, groups, horizonMin, opts, () => now() - t0, Number.POSITIVE_INFINITY));
}

/**
 * Same evaluation, yielding to the event loop every `yieldEverySec` simulated
 * seconds so ticks and broadcasts keep flowing (server use). The snapshot is
 * taken at the call; the budget counts compute time only. Same results as `evaluate`.
 */
export async function evaluateAsync(
  engine: PalmaTrafficEngine,
  plans: readonly CandidatePlan[],
  horizonMin = EVALUATION_HORIZON_MIN,
  opts: EvaluateOptions = {}
): Promise<EvaluationResult> {
  return single(await evaluateGroupsAsync(engine, [plans], horizonMin, opts));
}

/** Asynchronous `evaluateGroups` (server): yields every `yieldEverySec` simulated seconds; same results. */
export async function evaluateGroupsAsync(
  engine: PalmaTrafficEngine,
  groups: ReadonlyArray<readonly CandidatePlan[]>,
  horizonMin = EVALUATION_HORIZON_MIN,
  opts: EvaluateOptions = {}
): Promise<GroupsEvaluationResult> {
  const now = opts.now ?? (() => performance.now());
  let spent = 0;
  let sliceStart = now();
  const elapsed = () => spent + (now() - sliceStart);
  const gen = evaluationSteps(engine, groups, horizonMin, opts, elapsed, opts.yieldEverySec ?? YIELD_EVERY_SEC);
  for (;;) {
    const next = gen.next();
    if (next.done) return next.value;
    spent += now() - sliceStart;
    await new Promise<void>((resolve) => setImmediate(resolve));
    sliceStart = now();
  }
}
