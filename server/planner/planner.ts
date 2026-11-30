import type { CandidatePlan, Forecast, PlanGroup, PlannerState, PortId, ScheduledPlan } from '../../shared/types.js';
import { formatMadridIso, parseSimIso } from '../time/simClock.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';
import { PlanApplier, PlanError } from './applier.js';
import {
  EVALUATION_BUDGET_MS,
  EVALUATION_HORIZON_MIN,
  type EvaluationResult,
  evaluateGroups,
  evaluateGroupsAsync,
} from './evaluator.js';
import {
  ARRIVAL_PLAN_LEAD_MIN,
  type AreaDiversionReport,
  generateArrivalCandidates,
  generateCandidates,
  rankedBottlenecks,
} from './generators.js';

/**
 * Action planner service (FEAT-006): on each new forecast it generates
 * candidates for the predicted bottlenecks, evaluates them against doing
 * nothing, and keeps the ranked groups for the comparison view, the REST
 * endpoints and the autopilot. Approve / schedule / cancel go through one
 * shared `PlanApplier`; the planner state is published in the engine state.
 */

/** Predicted bottlenecks a forecast refresh evaluates (decision 2026-11-29 (b)). */
export const MAX_BOTTLENECKS_PER_FORECAST = 3;

type GroupStart = {
  nodeId: string;
  candidates: CandidatePlan[];
  atIso: string;
  atSec: number;
  area: AreaDiversionReport;
  arrival?: PlanGroup['arrival'];
};

/** FEAT-009 R21: a ferry or cruise docking to prepare the port's road exits for. */
export interface ArrivalPrep {
  portId: PortId;
  nodeIds: string[];
  /** Expected docking, simulated time ISO-8601. */
  dockingIso: string;
  vesselKind: 'ferry' | 'cruise';
}

/** Arrival groups stay listed until this long after the docking. */
const ARRIVAL_GROUP_KEEP_MIN = 60;
const MAX_ARRIVAL_GROUPS = 4;
/** Arrival evaluations run until the docking plus this, within [horizon, 90] min. */
const ARRIVAL_EVAL_AFTER_DOCKING_MIN = 30;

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

  /**
   * FEAT-009 R21: evaluates signal-plan candidates for a port's road exits before a
   * docking. The candidates start before the docking, so a recommended one can be
   * scheduled to run before the ship docks; the run covers the docking (the arrival's
   * surge is already in the calendar). Synchronous version (tests); the server uses
   * `prepareForArrivalAsync`.
   */
  prepareForArrival(req: ArrivalPrep): PlanGroup[] {
    const { starts, horizonMin } = this.arrivalStarts(req);
    if (starts.length === 0) return [];
    const r = evaluateGroups(this.engine, starts.map((s) => s.candidates), horizonMin, { budgetMs: this.budgetMs });
    return this.store(starts.map((start, i) => this.finishGroup(start, r.groups[i], undefined, horizonMin)), this.engine.getForecast());
  }

  async prepareForArrivalAsync(req: ArrivalPrep): Promise<PlanGroup[]> {
    const { starts, horizonMin } = this.arrivalStarts(req);
    if (starts.length === 0) return [];
    const r = await evaluateGroupsAsync(this.engine, starts.map((s) => s.candidates), horizonMin, { budgetMs: this.budgetMs });
    if (this.stopped) return [];
    return this.store(starts.map((start, i) => this.finishGroup(start, r.groups[i], undefined, horizonMin)), this.engine.getForecast());
  }

  private arrivalStarts(req: ArrivalPrep): { starts: GroupStart[]; horizonMin: number } {
    const nowMs = this.engine.getSimMs();
    const dockingMs = parseSimIso(req.dockingIso);
    if (!Number.isFinite(dockingMs)) return { starts: [], horizonMin: this.horizonMin };
    const startMs = Math.max(nowMs, dockingMs - ARRIVAL_PLAN_LEAD_MIN * 60_000);
    const toDockingMin = Math.max(0, (dockingMs - nowMs) / 60_000);
    const horizonMin = Math.round(Math.min(90, Math.max(this.horizonMin, toDockingMin + ARRIVAL_EVAL_AFTER_DOCKING_MIN)));
    const atIso = this.engine.getSimDateTime();
    const atSec = this.engine.getState().tick;
    const starts: GroupStart[] = [];
    for (const nodeId of req.nodeIds) {
      const candidates = generateArrivalCandidates(this.engine, nodeId, {
        dockingIso: req.dockingIso,
        startIso: formatMadridIso(startMs),
        durationMin: Math.max(this.horizonMin, Math.round((dockingMs + 60 * 60_000 - startMs) / 60_000)),
        portId: req.portId,
      });
      if (candidates.length === 0) continue;
      starts.push({
        nodeId,
        candidates,
        atIso,
        atSec,
        area: {},
        arrival: { portId: req.portId, dockingIso: req.dockingIso, vesselKind: req.vesselKind },
      });
    }
    return { starts, horizonMin };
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
    forecast: Forecast | undefined,
    horizonMin = this.horizonMin
  ): PlanGroup {
    return {
      bottleneckNodeId: start.nodeId,
      ...(forecast ? { forecastCreatedAtIso: forecast.createdAtIso } : {}),
      evaluatedAtIso: start.atIso,
      evaluatedAtSimSec: start.atSec,
      horizonMin,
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
      ...(start.arrival ? { arrival: start.arrival } : {}),
    };
  }

  private store(fresh: PlanGroup[], forecast: Forecast | undefined): PlanGroup[] {
    const still = new Set(rankedBottlenecks(forecast));
    const nowMs = this.engine.getSimMs();
    // FEAT-009 R21: arrival groups stay until an hour after their docking, apart from the forecast's.
    const liveArrival = (g: PlanGroup) =>
      g.arrival !== undefined && nowMs < parseSimIso(g.arrival.dockingIso) + ARRIVAL_GROUP_KEEP_MIN * 60_000;
    const kept = this.groups.filter(
      (g) =>
        (g.arrival ? liveArrival(g) : still.has(g.bottleneckNodeId)) &&
        !fresh.some((f) => f.bottleneckNodeId === g.bottleneckNodeId && Boolean(f.arrival) === Boolean(g.arrival))
    );
    const all = [...fresh, ...kept];
    this.groups = [
      ...all.filter((g) => !g.arrival).slice(0, this.keepGroups),
      ...all.filter((g) => g.arrival).slice(0, MAX_ARRIVAL_GROUPS),
    ];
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
