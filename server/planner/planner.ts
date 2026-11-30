import type { CandidatePlan, Forecast, PlanGroup, PlannerState, ScheduledPlan } from '../../shared/types.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';
import { PlanApplier, PlanError } from './applier.js';
import {
  EVALUATION_BUDGET_MS,
  EVALUATION_HORIZON_MIN,
  type EvaluationResult,
  evaluateGroups,
  evaluateGroupsAsync,
} from './evaluator.js';
import { type AreaDiversionReport, generateCandidates, rankedBottlenecks } from './generators.js';

/**
 * Action planner service (FEAT-006): on each new forecast it generates
 * candidates for the predicted bottlenecks, evaluates them against doing
 * nothing, and keeps the ranked groups for the comparison view, the REST
 * endpoints and the autopilot. Approve / schedule / cancel go through one
 * shared `PlanApplier`; the planner state is published in the engine state.
 */

/** Predicted bottlenecks a forecast refresh evaluates (decision 2026-11-29 (b)). */
export const MAX_BOTTLENECKS_PER_FORECAST = 3;

type GroupStart = { nodeId: string; candidates: CandidatePlan[]; atIso: string; atSec: number; area: AreaDiversionReport };

export interface ActionPlannerOptions {
  engine: PalmaTrafficEngine;
  applier?: PlanApplier;
  horizonMin?: number;
  /**
   * Predicted bottlenecks evaluated per forecast (default 3, R1 by decision 2026-11-29 (b)).
   * They share one baseline run and one 3 s budget (R13).
   */
  maxBottlenecks?: number;
  /** Groups kept for the comparison view (default 3). */
  keepGroups?: number;
  budgetMs?: number;
  /** Defers a refresh off the hot path (default setImmediate). */
  defer?: (fn: () => void) => void;
  log?: (message: string) => void;
}

export class ActionPlanner {
  readonly applier: PlanApplier;
  private readonly engine: PalmaTrafficEngine;
  private readonly horizonMin: number;
  private readonly maxBottlenecks: number;
  private readonly keepGroups: number;
  private readonly budgetMs: number;
  private readonly defer: (fn: () => void) => void;
  private readonly log: (message: string) => void;
  private groups: PlanGroup[] = [];
  private queued = false;
  private running = false;
  private stopped = false;
  refreshes = 0;

  constructor(opts: ActionPlannerOptions) {
    this.engine = opts.engine;
    this.applier = opts.applier ?? new PlanApplier();
    this.horizonMin = opts.horizonMin ?? EVALUATION_HORIZON_MIN;
    this.maxBottlenecks = opts.maxBottlenecks ?? MAX_BOTTLENECKS_PER_FORECAST;
    this.keepGroups = opts.keepGroups ?? 3;
    this.budgetMs = opts.budgetMs ?? EVALUATION_BUDGET_MS;
    this.defer = opts.defer ?? ((fn) => void setImmediate(fn));
    this.log = opts.log ?? ((m) => console.warn(m));
  }

  /**
   * A new forecast arrived: evaluate its bottlenecks off the hot path, one
   * refresh at a time, yielding to the event loop between simulation chunks.
   */
  onForecast(forecast: Forecast): void {
    if (this.stopped || this.queued || this.running || forecast.bottlenecks.length === 0) return;
    this.queued = true;
    this.defer(() => {
      this.queued = false;
      if (this.stopped) return;
      this.running = true;
      this.refreshAsync(forecast)
        .catch((err: Error) => this.log(`Action planner refresh failed: ${err.message}`))
        .finally(() => {
          this.running = false;
        });
    });
  }

  /** True while an asynchronous refresh is evaluating. */
  get busy(): boolean {
    return this.running || this.queued;
  }

  /** Asynchronous `refresh` (server): same groups, the event loop keeps running meanwhile. */
  async refreshAsync(forecast: Forecast | undefined = this.engine.getForecast()): Promise<PlanGroup[]> {
    const starts = this.startGroups(forecast);
    if (starts.length === 0) return this.store([], forecast);
    const r = await evaluateGroupsAsync(
      this.engine,
      starts.map((s) => s.candidates),
      this.horizonMin,
      { budgetMs: this.budgetMs }
    );
    if (this.stopped) return [];
    return this.store(
      starts.map((start, i) => this.finishGroup(start, r.groups[i], forecast)),
      forecast
    );
  }

  /**
   * Generates and evaluates candidates for up to `maxBottlenecks` predicted
   * bottlenecks (R1, R3–R5); the ones evaluated longest ago go first, then the
   * most severe, skipping those with a plan in force. All groups come from the
   * same engine state, share one baseline run and one budget (R13); a budget
   * cut marks the groups whose candidates were not all run as `truncated`.
   */
  refresh(forecast: Forecast | undefined = this.engine.getForecast()): PlanGroup[] {
    const starts = this.startGroups(forecast);
    if (starts.length === 0) return this.store([], forecast);
    const r = evaluateGroups(
      this.engine,
      starts.map((s) => s.candidates),
      this.horizonMin,
      { budgetMs: this.budgetMs }
    );
    return this.store(
      starts.map((start, i) => this.finishGroup(start, r.groups[i], forecast)),
      forecast
    );
  }

  private startGroups(forecast: Forecast | undefined): GroupStart[] {
    const starts: GroupStart[] = [];
    for (const nodeId of this.pickBottlenecks(forecast)) {
      const start = this.startGroup(nodeId);
      if (start) starts.push(start);
    }
    return starts;
  }

  private pickBottlenecks(forecast: Forecast | undefined): string[] {
    const predicted = rankedBottlenecks(forecast);
    const snap = this.applier.snapshot();
    const live = [...snap.active, ...snap.scheduled].map((s) => s.plan.bottleneckNodeId);
    const lastEval = new Map(this.groups.map((g) => [g.bottleneckNodeId, g.evaluatedAtSimSec]));
    return predicted
      .filter((id) => !live.includes(id))
      .map((id, severity) => ({ id, severity, last: lastEval.get(id) ?? Number.NEGATIVE_INFINITY }))
      .sort((a, b) => a.last - b.last || a.severity - b.severity)
      .slice(0, this.maxBottlenecks)
      .map((x) => x.id);
  }

  private startGroup(nodeId: string): GroupStart | undefined {
    const area: AreaDiversionReport = {};
    const candidates = generateCandidates(this.engine, nodeId, { durationMin: this.horizonMin, report: area });
    if (candidates.length === 0) return undefined;
    return { nodeId, candidates, atIso: this.engine.getSimDateTime(), atSec: this.engine.getState().tick, area };
  }

  private finishGroup(
    start: GroupStart,
    r: EvaluationResult,
    forecast: Forecast | undefined
  ): PlanGroup {
    return {
      bottleneckNodeId: start.nodeId,
      ...(forecast ? { forecastCreatedAtIso: forecast.createdAtIso } : {}),
      evaluatedAtIso: start.atIso,
      evaluatedAtSimSec: start.atSec,
      horizonMin: this.horizonMin,
      candidates: start.candidates,
      baseline: r.baseline,
      results: r.results,
      wallMs: r.wallMs,
      truncated: r.truncated,
      ...(start.area.areaNodeIds ? { areaNodeIds: start.area.areaNodeIds } : {}),
      ...(start.area.areaDiversionReason
        ? {
            areaDiversionReason: start.area.detail
              ? `${start.area.areaDiversionReason}:${start.area.detail}`
              : start.area.areaDiversionReason,
          }
        : {}),
      ...(r.baselineArea ? { baselineArea: r.baselineArea } : {}),
    };
  }

  private store(fresh: PlanGroup[], forecast: Forecast | undefined): PlanGroup[] {
    const still = new Set(rankedBottlenecks(forecast));
    const kept = this.groups.filter((g) => still.has(g.bottleneckNodeId) && !fresh.some((f) => f.bottleneckNodeId === g.bottleneckNodeId));
    this.groups = [...fresh, ...kept].slice(0, this.keepGroups);
    this.refreshes++;
    this.publish();
    return structuredClone(fresh);
  }

  getGroups(): PlanGroup[] {
    return structuredClone(this.groups);
  }

  findCandidate(planId: string): CandidatePlan | undefined {
    for (const g of this.groups) {
      const c = g.candidates.find((p) => p.id === planId);
      if (c) return structuredClone(c);
    }
    return undefined;
  }

  private candidateOrThrow(planId: string): CandidatePlan {
    const plan = this.findCandidate(planId);
    if (!plan) throw new PlanError(404, `Plan candidato ${planId} no encontrado`);
    if (this.applier.isLive(planId)) throw new PlanError(409, `El plan ${planId} ya está aplicado o programado`);
    if (this.applier.isFinished(planId)) throw new PlanError(409, `El plan ${planId} ya se aplicó y terminó`);
    return plan;
  }

  /** Operator approval: all actions in one tick, one event naming plan and operator (R7). */
  approve(planId: string, operator?: string): ScheduledPlan {
    const sp = this.applier.apply(this.engine, this.candidateOrThrow(planId), { operator, source: 'operator' });
    this.publish();
    return sp;
  }

  /** Schedules a candidate for a future simulated time (R8). */
  schedule(planId: string, startIso: string, operator?: string): ScheduledPlan {
    const sp = this.applier.schedule(this.engine, this.candidateOrThrow(planId), startIso, { operator, source: 'operator' });
    this.publish();
    return sp;
  }

  cancel(scheduledId: string): ScheduledPlan {
    const sp = this.applier.cancel(this.engine, scheduledId);
    this.publish();
    return sp;
  }

  /** Starts due scheduled plans and expires finished ones; call after each engine step. */
  tick(): boolean {
    const changed = this.applier.tick(this.engine);
    if (changed) this.publish();
    return changed;
  }

  getState(): PlannerState {
    const snap = this.applier.snapshot();
    return { groups: this.getGroups(), scheduled: snap.scheduled, active: snap.active, recent: snap.recent };
  }

  publish(): void {
    this.engine.setPlannerState(this.getState());
  }

  stop(): void {
    this.stopped = true;
  }
}
