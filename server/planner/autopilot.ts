import type {
  AutopilotStatus,
  CandidatePlan as SharedCandidatePlan,
  PlanAction,
  PlanGroup,
  RunMetrics as SharedRunMetrics,
} from '../../shared/types.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';
import { PlanApplier, planSettingKeys } from './applier.js';
import { evaluate, RunAccumulator, runPlan, snapshotOf } from './evaluator.js';
import { generateCandidates, rankedBottlenecks } from './generators.js';

/**
 * Rule-based autopilot (FEAT-006 R10–R12, no AI). It is a small policy on top
 * of the generators, the evaluator and the applier: for each predicted
 * bottleneck it takes the top-ranked recommended plan (≥ 5 % better than doing
 * nothing on engine clones), applies it through the applier, and reverts it if
 * the measured score of its first 10 simulated minutes is worse than predicted
 * by more than 15 %. At most one plan per bottleneck per 15 simulated minutes;
 * settings an operator changed in the last 15 minutes are never overridden.
 *
 * Candidates come from the planner's evaluated groups when a source is
 * attached (the server), otherwise the autopilot evaluates them itself.
 */

export { generateCandidates } from './generators.js';
export type Action = PlanAction;
export type CandidatePlan = SharedCandidatePlan;
export type RunMetrics = SharedRunMetrics;

/** Runs `actions` on a clone of `engine` for `horizonSec` and returns its metrics (live engine untouched). */
export function simulate(engine: PalmaTrafficEngine, actions: PlanAction[], horizonSec: number): RunMetrics {
  return runPlan(snapshotOf(engine), actions, horizonSec);
}

export interface AutopilotOptions {
  enabled: boolean;
  horizonSec?: number; // evaluation horizon (default 1800 = 30 min, R3)
  decisionEverySec?: number; // simulated seconds between decisions (default 60)
  rollbackAfterSec?: number; // default 600 (R11)
  cooldownSec?: number; // per bottleneck and after manual changes (default 900, R12)
  minImprovement?: number; // default 0.05 (R5)
  rollbackTolerance?: number; // default 0.15 (R11)
  maxBottlenecks?: number; // default 3
  /** Shared applier (the planner's); default: an own one. */
  applier?: PlanApplier;
  /** Evaluated candidate groups (the planner's); default: evaluate on its own. */
  source?: () => PlanGroup[];
  /** Ignore source groups evaluated longer ago than this, in simulated seconds (default 300). */
  maxGroupAgeSec?: number;
}

interface Monitored {
  instanceId: string;
  plan: CandidatePlan;
  appliedAtSec: number;
  /** Predicted score of the first `rollbackAfterSec` (veh-h). */
  predicted: number;
  acc: RunAccumulator;
  lastSampleSec: number;
}

/** Predicted score of the first `sec` seconds of a run. */
export function predictedWindowScore(m: RunMetrics, sec: number, horizonSec: number): number {
  const minute = sec / 60;
  if (Number.isInteger(minute) && m.scoreByMinute && m.scoreByMinute.length >= minute && minute > 0) {
    return m.scoreByMinute[minute - 1];
  }
  return horizonSec > 0 ? (m.score * sec) / horizonSec : m.score;
}

export class Autopilot {
  private opts: Required<Omit<AutopilotOptions, 'source' | 'applier'>>;
  private applier: PlanApplier;
  private source?: () => PlanGroup[];
  private lastDecisionSec = Number.NEGATIVE_INFINITY;
  private lastManualSec = Number.NEGATIVE_INFINITY;
  private lastPlanByBottleneck = new Map<string, number>();
  private seenGroups = new Map<string, number>();
  private monitored: Monitored[] = [];
  private predictions = new Map<string, { predicted: number; appliedAtSec: number }>();
  private status: AutopilotStatus;

  constructor(opts: AutopilotOptions) {
    this.opts = {
      horizonSec: 1800,
      decisionEverySec: 60,
      rollbackAfterSec: 600,
      cooldownSec: 900,
      minImprovement: 0.05,
      rollbackTolerance: 0.15,
      maxBottlenecks: 3,
      maxGroupAgeSec: 300,
      ...opts,
    };
    this.applier = opts.applier ?? new PlanApplier();
    this.source = opts.source;
    this.status = { enabled: opts.enabled, activePlans: [], lastDecision: null, applied: 0, rolledBack: 0 };
  }

  /** Shares the planner's applier and evaluated groups (server wiring). */
  attach(link: { applier: PlanApplier; source: () => PlanGroup[] }): void {
    this.applier = link.applier;
    this.source = link.source;
  }

  setEnabled(enabled: boolean): void {
    this.opts.enabled = enabled;
    this.status.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.opts.enabled;
  }

  /** Called by operator commands: the autopilot keeps its hands off for `cooldownSec`. */
  noteManualChange(nowSec: number): void {
    this.lastManualSec = nowSec;
  }

  getStatus(): AutopilotStatus {
    return structuredClone(this.status);
  }

  /** Runs one decision cycle if due. Returns true when it changed the engine. */
  tick(engine: PalmaTrafficEngine): boolean {
    const nowSec = engine.getState().tick;
    let changed = this.applier.tick(engine);
    changed = this.monitor(engine, nowSec) || changed;
    if (!this.opts.enabled) return changed;
    if (nowSec - this.lastDecisionSec < this.opts.decisionEverySec) return changed;
    this.lastDecisionSec = nowSec;
    if (nowSec - this.lastManualSec < this.opts.cooldownSec) {
      this.status.lastDecision = { atSec: nowSec, summary: 'En espera: cambio manual reciente del operador' };
      return changed;
    }

    const groups = this.source ? this.sourceGroups(nowSec) : this.evaluateOwn(engine, nowSec);
    if (groups.length === 0) {
      this.status.lastDecision = { atSec: nowSec, summary: 'Sin cuellos de botella nuevos que atender' };
      this.syncStatus();
      return changed;
    }
    for (const group of groups) changed = this.decide(engine, group, nowSec) || changed;
    this.syncStatus();
    return changed;
  }

  private eligible(nodeId: string, nowSec: number): boolean {
    if (this.monitored.some((m) => m.plan.bottleneckNodeId === nodeId)) return false;
    return nowSec - (this.lastPlanByBottleneck.get(nodeId) ?? Number.NEGATIVE_INFINITY) >= this.opts.cooldownSec;
  }

  /** Fresh planner groups not decided on yet. */
  private sourceGroups(nowSec: number): PlanGroup[] {
    const groups = (this.source?.() ?? []).filter(
      (g) =>
        nowSec - g.evaluatedAtSimSec <= this.opts.maxGroupAgeSec &&
        this.seenGroups.get(g.bottleneckNodeId) !== g.evaluatedAtSimSec &&
        this.eligible(g.bottleneckNodeId, nowSec)
    );
    return groups.slice(0, this.opts.maxBottlenecks);
  }

  /** Predicted bottlenecks (live ones without a forecast), each evaluated on clones. */
  private evaluateOwn(engine: PalmaTrafficEngine, nowSec: number): PlanGroup[] {
    const state = engine.getState();
    const predicted = rankedBottlenecks(engine.getForecast());
    const ids =
      predicted.length > 0
        ? predicted
        : state.intersections
            .filter((n) => n.isBottleneck)
            .sort((a, b) => b.saturationPct - a.saturationPct)
            .map((n) => n.id);
    const chosen = ids.filter((id) => this.eligible(id, nowSec)).slice(0, this.opts.maxBottlenecks);
    return chosen.map((nodeId) => {
      const candidates = generateCandidates(engine, nodeId);
      const r = evaluate(engine, candidates, this.opts.horizonSec / 60, { minImprovement: this.opts.minImprovement });
      return {
        bottleneckNodeId: nodeId,
        evaluatedAtIso: engine.getSimDateTime(),
        evaluatedAtSimSec: nowSec,
        horizonMin: this.opts.horizonSec / 60,
        candidates,
        baseline: r.baseline,
        results: r.results,
        wallMs: r.wallMs,
        truncated: r.truncated,
      };
    });
  }

  /** Applies the top recommended plan of a group whose settings no operator touched recently (R10, R12). */
  private decide(engine: PalmaTrafficEngine, group: PlanGroup, nowSec: number): boolean {
    this.seenGroups.set(group.bottleneckNodeId, group.evaluatedAtSimSec);
    const state = engine.getState();
    const node = state.intersections.find((n) => n.id === group.bottleneckNodeId);
    const code = node?.code ?? group.bottleneckNodeId;
    const minPct = Math.round(this.opts.minImprovement * 100);
    const recommended = group.results.filter((r) => r.recommended).sort((a, b) => a.rank - b.rank);
    if (recommended.length === 0) {
      this.status.lastDecision = { atSec: nowSec, summary: `${code}: ningún plan mejora un ${minPct} % a no hacer nada` };
      if (!this.source) this.lastPlanByBottleneck.set(group.bottleneckNodeId, nowSec);
      return false;
    }
    let skippedManual = 0;
    for (const result of recommended) {
      const plan = group.candidates.find((c) => c.id === result.planId);
      if (!plan || this.applier.isLive(plan.id) || this.applier.isFinished(plan.id)) continue;
      const touched = planSettingKeys(engine, plan);
      // R12: direct operator commands (manual marks) and operator-approved/scheduled plans both count.
      const recent = touched.some((key) => {
        const at = engine.lastManualChange(key);
        if (at !== undefined && nowSec - at < this.opts.cooldownSec) return true;
        return this.applier.isOperatorHeld(key, nowSec, this.opts.cooldownSec);
      });
      if (recent) {
        skippedManual++;
        continue;
      }
      const pct = Math.round(result.improvementPct);
      const instance = this.applier.apply(engine, plan, {
        source: 'autopilot',
        message: `Piloto automático: ${plan.label} en ${code} (−${pct} % coste previsto a ${group.horizonMin} min).`,
      });
      this.predictions.set(instance.id, {
        predicted: predictedWindowScore(result.metrics, this.opts.rollbackAfterSec, group.horizonMin * 60),
        appliedAtSec: nowSec,
      });
      this.monitored.push({
        instanceId: instance.id,
        plan,
        appliedAtSec: nowSec,
        predicted: predictedWindowScore(result.metrics, this.opts.rollbackAfterSec, group.horizonMin * 60),
        acc: new RunAccumulator(),
        lastSampleSec: nowSec,
      });
      this.lastPlanByBottleneck.set(group.bottleneckNodeId, nowSec);
      this.status.applied++;
      this.status.lastDecision = { atSec: nowSec, summary: `${code}: ${plan.label} (−${pct} %)` };
      return true;
    }
    this.status.lastDecision = {
      atSec: nowSec,
      summary:
        skippedManual > 0
          ? `${code}: los planes recomendados tocan ajustes cambiados por el operador hace menos de ${Math.round(this.opts.cooldownSec / 60)} min (cambio manual)`
          : `${code}: sin planes recomendados nuevos`,
    };
    return false;
  }

  /** Measures active plans and rolls back the ones that underperform their prediction (R11). */
  private monitor(engine: PalmaTrafficEngine, nowSec: number): boolean {
    let changed = false;
    for (const m of [...this.monitored]) {
      if (this.applier.get(m.instanceId)?.status !== 'active') {
        this.monitored = this.monitored.filter((x) => x !== m);
        continue;
      }
      const dt = nowSec - m.lastSampleSec;
      if (dt > 0) {
        m.acc.add(engine.getRunSample(), dt);
        m.lastSampleSec = nowSec;
      }
      if (nowSec - m.appliedAtSec < this.opts.rollbackAfterSec) continue;
      this.monitored = this.monitored.filter((x) => x !== m);
      const measured = m.acc.score();
      if (measured > m.predicted * (1 + this.opts.rollbackTolerance)) {
        const over = m.predicted > 0 ? Math.round(((measured - m.predicted) / m.predicted) * 100) : 100;
        // FEAT-010 R4: the rollback reason goes into the audit record (actor `autopilot`).
        this.applier.revert(
          engine,
          m.instanceId,
          `Rendimiento peor que lo previsto: medido ${measured.toFixed(2)} veh·h vs previsto ${m.predicted.toFixed(2)} veh·h (+${over} %)`
        );
        engine.logEvent(
          'warning',
          `Piloto automático revierte "${m.plan.label}": medido ${measured.toFixed(2)} veh·h vs previsto ${m.predicted.toFixed(2)} veh·h (+${over} %) en ${Math.round(this.opts.rollbackAfterSec / 60)} min.`,
          m.plan.bottleneckNodeId
        );
        this.status.rolledBack++;
        this.status.lastDecision = { atSec: nowSec, summary: `Revertido "${m.plan.label}": medido peor que lo previsto` };
        changed = true;
      }
    }
    this.syncStatus();
    return changed;
  }

  /** Plans the autopilot applied that are still in force (monitored or past their check). */
  private syncStatus(): void {
    const active = this.applier.snapshot().active.filter((sp) => sp.source === 'autopilot');
    for (const id of this.predictions.keys()) if (!active.some((sp) => sp.id === id)) this.predictions.delete(id);
    this.status.activePlans = active.map((sp) => ({
      id: sp.plan.id,
      label: sp.plan.label,
      bottleneckId: sp.plan.bottleneckNodeId,
      appliedAtSec: this.predictions.get(sp.id)?.appliedAtSec ?? this.applier.appliedAtSec(sp.id) ?? 0,
      predictedScore: Number((this.predictions.get(sp.id)?.predicted ?? 0).toFixed(2)),
    }));
  }
}
