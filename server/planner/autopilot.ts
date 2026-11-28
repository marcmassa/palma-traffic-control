import type {
  AutopilotStatus,
  ControlMode,
  GreenWaveCorridorId,
  IntersectionNode,
} from '../../shared/types.js';
import { GREEN_WAVE_PRESETS } from '../palmaNetwork.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';
import { buildRoadVectors, promoteRedirections, type PromotedRedirection } from './roadVectors.js';

/**
 * Rule-based autopilot (FEAT-006, no AI): every decision interval it picks the
 * worst bottlenecks, builds candidate plans (signal retiming, flush, adaptive,
 * green wave, and PMV redirections promoted by BFS/DFS over road vectors),
 * simulates each on an engine clone against doing nothing, applies the best
 * plan only if it beats the baseline by 5 %, and rolls it back if the measured
 * result after 10 simulated minutes is more than 15 % worse than predicted.
 */

export type Action =
  | { kind: 'flush'; nodeId: string }
  | { kind: 'mode'; mode: ControlMode; corridor?: GreenWaveCorridorId }
  | { kind: 'panel'; panelId: string; diversionPct: number };

export interface CandidatePlan {
  id: string;
  bottleneckId: string;
  label: string;
  actions: Action[];
}

export interface RunMetrics {
  /** Vehicle-hours queued at signals + 0.5 × vehicle-hours waiting at origins. */
  score: number;
  avgWaitSec: number;
  peakQueue: number;
}

export interface AutopilotOptions {
  enabled: boolean;
  horizonSec?: number; // evaluation horizon (default 900)
  decisionEverySec?: number; // simulated seconds between decisions (default 60)
  rollbackAfterSec?: number; // default 600
  cooldownSec?: number; // per bottleneck and after manual changes (default 900)
  minImprovement?: number; // default 0.05
  rollbackTolerance?: number; // default 0.15
  maxBottlenecks?: number; // default 3
}

interface Controls {
  mode: ControlMode;
  corridor: GreenWaveCorridorId;
  greens: Record<string, Record<string, number>>;
  panels: Record<string, { diversionPct: number; autoBalance: boolean }>;
}

interface ActivePlan {
  plan: CandidatePlan;
  appliedAtSec: number;
  predicted: RunMetrics; // over rollbackAfterSec
  baselinePredicted: RunMetrics;
  previous: Controls;
  samples: number[];
}

const SAMPLE_EVERY_SEC = 30;

function applyAction(engine: PalmaTrafficEngine, a: Action): void {
  if (a.kind === 'flush') engine.triggerBottleneckFlush(a.nodeId);
  else if (a.kind === 'mode') engine.setMode(a.mode, a.corridor);
  else engine.updatePanel(a.panelId, { diversionPct: a.diversionPct, autoBalance: false });
}

function sampleCost(engine: PalmaTrafficEngine): number {
  const state = engine.getState();
  const origin = engine.getTotals().originQueued;
  return state.kpis.totalQueuedVehicles + 0.5 * origin;
}

/** Steps a clone `horizonSec` and integrates the queue cost (vehicle-hours). */
export function simulate(engine: PalmaTrafficEngine, actions: Action[], horizonSec: number): RunMetrics {
  const c = engine.clone();
  c.setPaused(false);
  for (const a of actions) applyAction(c, a);
  let vehSec = 0;
  let peak = 0;
  let waitSum = 0;
  let n = 0;
  for (let t = SAMPLE_EVERY_SEC; t <= horizonSec; t += SAMPLE_EVERY_SEC) {
    for (let i = 0; i < SAMPLE_EVERY_SEC; i++) c.step(1);
    const cost = sampleCost(c);
    vehSec += cost * SAMPLE_EVERY_SEC;
    const k = c.getState().kpis;
    peak = Math.max(peak, k.totalQueuedVehicles);
    waitSum += k.avgWaitSeconds;
    n++;
  }
  return { score: vehSec / 3600, avgWaitSec: n ? Math.round(waitSum / n) : 0, peakQueue: Math.round(peak) };
}

function captureControls(engine: PalmaTrafficEngine): Controls {
  const s = engine.getState();
  const greens: Controls['greens'] = {};
  for (const node of s.intersections) {
    greens[node.id] = Object.fromEntries(node.phases.map((p) => [p.id, p.greenSeconds]));
  }
  const panels: Controls['panels'] = {};
  for (const p of s.panels) panels[p.id] = { diversionPct: p.diversionPct, autoBalance: p.autoBalance };
  return { mode: s.mode, corridor: s.greenWaveCorridor, greens, panels };
}

function restoreControls(engine: PalmaTrafficEngine, prev: Controls): void {
  const now = captureControls(engine);
  if (now.mode !== prev.mode || now.corridor !== prev.corridor) engine.setMode(prev.mode, prev.corridor);
  const after = captureControls(engine);
  for (const [nodeId, greens] of Object.entries(prev.greens)) {
    const cur = after.greens[nodeId];
    if (cur && Object.entries(greens).some(([ph, g]) => cur[ph] !== g)) {
      engine.updateIntersectionTiming(nodeId, { phaseDurations: greens });
    }
  }
  for (const [panelId, p] of Object.entries(prev.panels)) {
    const cur = after.panels[panelId];
    if (cur && (cur.diversionPct !== p.diversionPct || cur.autoBalance !== p.autoBalance)) {
      engine.updatePanel(panelId, { diversionPct: p.diversionPct, autoBalance: p.autoBalance });
    }
  }
}

/** Candidate plans for one bottleneck; redirections come from BFS/DFS road vectors. */
export function generateCandidates(engine: PalmaTrafficEngine, node: IntersectionNode): CandidatePlan[] {
  const s = engine.getState();
  const plans: CandidatePlan[] = [
    { id: `${node.id}:flush`, bottleneckId: node.id, label: `Descarga rápida en ${node.code}`, actions: [{ kind: 'flush', nodeId: node.id }] },
  ];
  if (s.mode !== 'adaptive') {
    plans.push({ id: `${node.id}:adaptive`, bottleneckId: node.id, label: 'Modo adaptativo por presión', actions: [{ kind: 'mode', mode: 'adaptive' }] });
  }
  for (const preset of Object.values(GREEN_WAVE_PRESETS)) {
    if (preset.plan[node.id] && !(s.mode === 'green-wave' && s.greenWaveCorridor === preset.id)) {
      plans.push({
        id: `${node.id}:wave:${preset.id}`,
        bottleneckId: node.id,
        label: `Onda verde ${preset.label}`,
        actions: [{ kind: 'mode', mode: 'green-wave', corridor: preset.id }],
      });
    }
  }
  const redirections = promoteRedirections(
    buildRoadVectors(s.segments),
    node.id,
    s.panels,
    3,
    node.saturationPct
  );
  if (redirections.length > 0) {
    const panelActions = (rs: PromotedRedirection[]): Action[] =>
      rs.map((r) => ({ kind: 'panel', panelId: r.panelId, diversionPct: r.diversionPct }));
    const codes = redirections.map((r) => s.panels.find((p) => p.id === r.panelId)?.code ?? r.panelId);
    plans.push({
      id: `${node.id}:redirect`,
      bottleneckId: node.id,
      label: `Redirección ${codes.join(' + ')} (acceso ${redirections[0].approach}, ahorro ${Math.round(redirections[0].savingSec / 60)} min)`,
      actions: panelActions(redirections),
    });
    plans.push({
      id: `${node.id}:redirect+flush`,
      bottleneckId: node.id,
      label: `Redirección ${codes.join(' + ')} + descarga ${node.code}`,
      actions: [...panelActions(redirections), { kind: 'flush', nodeId: node.id }],
    });
  }
  return plans.slice(0, 8);
}

export class Autopilot {
  private opts: Required<AutopilotOptions>;
  private lastDecisionSec = -Infinity;
  private lastManualSec = -Infinity;
  private lastPlanByBottleneck = new Map<string, number>();
  private active: ActivePlan[] = [];
  private status: AutopilotStatus;

  constructor(opts: AutopilotOptions) {
    this.opts = {
      horizonSec: 900,
      decisionEverySec: 60,
      rollbackAfterSec: 600,
      cooldownSec: 900,
      minImprovement: 0.05,
      rollbackTolerance: 0.15,
      maxBottlenecks: 3,
      ...opts,
    };
    this.status = { enabled: opts.enabled, activePlans: [], lastDecision: null, applied: 0, rolledBack: 0 };
  }

  setEnabled(enabled: boolean): void {
    this.opts.enabled = enabled;
    this.status.enabled = enabled;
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
    let changed = this.monitor(engine, nowSec);
    if (!this.opts.enabled) return changed;
    if (nowSec - this.lastDecisionSec < this.opts.decisionEverySec) return changed;
    this.lastDecisionSec = nowSec;
    if (nowSec - this.lastManualSec < this.opts.cooldownSec) {
      this.status.lastDecision = { atSec: nowSec, summary: 'En espera: cambio manual reciente del operador' };
      return changed;
    }

    const busy = new Set(this.active.map((a) => a.plan.bottleneckId));
    const bottlenecks = engine
      .getState()
      .intersections.filter((n) => n.isBottleneck && !busy.has(n.id))
      .filter((n) => nowSec - (this.lastPlanByBottleneck.get(n.id) ?? -Infinity) >= this.opts.cooldownSec)
      .sort((a, b) => b.saturationPct - a.saturationPct)
      .slice(0, this.opts.maxBottlenecks);
    if (bottlenecks.length === 0) {
      this.status.lastDecision = { atSec: nowSec, summary: 'Sin cuellos de botella nuevos que atender' };
      return changed;
    }

    for (const node of bottlenecks) {
      const candidates = generateCandidates(engine, node);
      const baseline = simulate(engine, [], this.opts.horizonSec);
      let best: { plan: CandidatePlan; metrics: RunMetrics } | null = null;
      for (const plan of candidates) {
        const metrics = simulate(engine, plan.actions, this.opts.horizonSec);
        if (!best || metrics.score < best.metrics.score) best = { plan, metrics };
      }
      const improvement = best && baseline.score > 0 ? (baseline.score - best.metrics.score) / baseline.score : 0;
      if (!best || improvement < this.opts.minImprovement) {
        this.status.lastDecision = {
          atSec: nowSec,
          summary: `${node.code}: ningún plan mejora un ${Math.round(this.opts.minImprovement * 100)} % a no hacer nada`,
        };
        this.lastPlanByBottleneck.set(node.id, nowSec);
        continue;
      }

      const previous = captureControls(engine);
      const predicted = simulate(engine, best.plan.actions, this.opts.rollbackAfterSec);
      const baselinePredicted = simulate(engine, [], this.opts.rollbackAfterSec);
      for (const a of best.plan.actions) applyAction(engine, a);
      const pct = Math.round(improvement * 100);
      engine.logEvent('success', `Piloto automático: ${best.plan.label} en ${node.code} (−${pct} % cola prevista a 15 min).`, node.id);
      this.active.push({ plan: best.plan, appliedAtSec: nowSec, predicted, baselinePredicted, previous, samples: [] });
      this.lastPlanByBottleneck.set(node.id, nowSec);
      this.status.applied++;
      this.status.lastDecision = { atSec: nowSec, summary: `${node.code}: ${best.plan.label} (−${pct} %)` };
      changed = true;
    }
    this.syncStatus();
    return changed;
  }

  /** Samples active plans and rolls back the ones that underperform their prediction. */
  private monitor(engine: PalmaTrafficEngine, nowSec: number): boolean {
    let changed = false;
    for (const a of [...this.active]) {
      const elapsed = nowSec - a.appliedAtSec;
      if (elapsed > 0 && elapsed % SAMPLE_EVERY_SEC === 0) a.samples.push(sampleCost(engine));
      if (elapsed < this.opts.rollbackAfterSec) continue;
      const measured = (a.samples.reduce((acc, v) => acc + v, 0) * SAMPLE_EVERY_SEC) / 3600;
      const worse = measured > a.predicted.score * (1 + this.opts.rollbackTolerance);
      this.active = this.active.filter((x) => x !== a);
      if (worse) {
        restoreControls(engine, a.previous);
        engine.logEvent(
          'warning',
          `Piloto automático revierte "${a.plan.label}": medido ${measured.toFixed(1)} veh·h vs previsto ${a.predicted.score.toFixed(1)}.`,
          a.plan.bottleneckId
        );
        this.status.rolledBack++;
        changed = true;
      }
    }
    this.syncStatus();
    return changed;
  }

  private syncStatus(): void {
    this.status.activePlans = this.active.map((a) => ({
      id: a.plan.id,
      label: a.plan.label,
      bottleneckId: a.plan.bottleneckId,
      appliedAtSec: a.appliedAtSec,
      predictedScore: Number(a.predicted.score.toFixed(2)),
    }));
  }
}
