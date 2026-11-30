import type { CandidatePlan, DiversionPlan, PlanAction, ScheduledPlan, SimulationState } from '../../shared/types.js';
import { formatMadridIso, parseSimIso } from '../time/simClock.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';

/**
 * Applies, schedules, expires and reverts plans (FEAT-006 R7, R8, R9). Every
 * setting a plan touches is recorded with its previous value, so expiry and
 * rollback restore exactly what was there — unless an operator changed that
 * setting since the plan was applied, or a later plan took it over (the later
 * one wins; the earlier one's restore skips that setting).
 *
 * Setting keys: `mode`, `signal:<nodeId>`, `panel:<panelId>`, `metering:<originId>`.
 */

export class PlanError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string
  ) {
    super(message);
  }
}

type SettingValue =
  | { kind: 'mode'; mode: SimulationState['mode']; corridor: SimulationState['greenWaveCorridor'] }
  | { kind: 'signal'; greens: Record<string, number>; offset: number }
  | { kind: 'panel'; diversionPct: number; autoBalance: boolean; routeLinkIds?: string[] }
  | { kind: 'metering'; maxVehPerMin: number | null };

interface SettingRecord {
  /** Value this plan replaced. */
  value: SettingValue;
  /** Plan instance that owned the setting before this one (still active → restore `value` to it). */
  prevOwner?: string;
  /** Value before any plan touched the setting. */
  original: SettingValue;
}

interface Instance {
  sp: ScheduledPlan;
  startMs: number;
  appliedAtSec?: number;
  endsAtSec?: number;
  records: Map<string, SettingRecord>;
  /** FEAT-004 diversion plans applied by this instance. */
  diversionPlanIds: string[];
}

export interface RestoreReport {
  restored: string[];
  /** Settings left as they are: changed by an operator since, or owned by a later plan. */
  kept: string[];
}

const RECENT_KEEP = 10;

function signalKeys(state: SimulationState): string[] {
  return state.intersections.map((n) => `signal:${n.id}`);
}

/** Settings an action changes. FEAT-004 diversions resolve their panels from `plan` when given. */
export function settingKeys(state: SimulationState, action: PlanAction, diversionPanels?: string[]): string[] {
  switch (action.kind) {
    case 'signal-plan':
      return action.mode ? ['mode', ...signalKeys(state)] : [`signal:${action.nodeId}`];
    case 'green-wave':
      return ['mode', ...signalKeys(state)];
    case 'diversion':
      return (action.panels?.map((p) => p.panelId) ?? diversionPanels ?? []).map((id) => `panel:${id}`);
    case 'metering':
      return [`metering:${action.originId}`];
  }
}

/** A diversion resolved into a fresh stored plan when applied: FEAT-004 link plan or FEAT-012 area plan. */
export function isPlannedDiversion(engine: PalmaTrafficEngine, a: PlanAction): boolean {
  if (a.kind !== 'diversion' || a.panels) return false;
  if (a.areaBottleneckId) return engine.hasNode(a.areaBottleneckId);
  return !!a.targetLinkId && engine.hasLink(a.targetLinkId);
}

/**
 * Computes the fresh plan of a planned diversion on `engine` (stored plans go
 * stale after 60 s); returns it when it sets at least one panel.
 */
export function freshDiversionPlan(engine: PalmaTrafficEngine, a: PlanAction): DiversionPlan | undefined {
  if (!isPlannedDiversion(engine, a) || a.kind !== 'diversion') return undefined;
  if (a.areaBottleneckId) {
    const area = engine.createAreaPlan(a.areaBottleneckId);
    return 'settings' in area && area.settings.length > 0 ? area : undefined;
  }
  const plan = engine.createPlan(a.targetLinkId as string);
  return plan.settings.length > 0 ? plan : undefined;
}

/** Settings a whole plan changes (FEAT-004 diversions previewed on a quiet clone). */
export function planSettingKeys(engine: PalmaTrafficEngine, plan: CandidatePlan): string[] {
  const state = engine.getState();
  const keys = new Set<string>();
  for (const a of plan.actions) {
    let panels: string[] | undefined;
    if (isPlannedDiversion(engine, a)) {
      panels = freshDiversionPlan(engine.clone({ events: false, history: false }), a)?.settings.map((s) => s.panelId) ?? [];
    }
    for (const k of settingKeys(state, a, panels)) keys.add(k);
  }
  return [...keys];
}

function readSetting(engine: PalmaTrafficEngine, state: SimulationState, key: string): SettingValue {
  const sep = key.indexOf(':');
  const kind = sep < 0 ? key : key.slice(0, sep);
  const id = key.slice(sep + 1);
  if (kind === 'mode') return { kind: 'mode', mode: state.mode, corridor: state.greenWaveCorridor };
  if (kind === 'signal') {
    const node = state.intersections.find((n) => n.id === id);
    return {
      kind: 'signal',
      greens: Object.fromEntries((node?.phases ?? []).map((p) => [p.id, p.greenSeconds])),
      offset: node?.cycleOffsetSeconds ?? 0,
    };
  }
  if (kind === 'panel') {
    const panel = state.panels.find((p) => p.id === id);
    const routeLinkIds = engine.getPanelRoute(id);
    return {
      kind: 'panel',
      diversionPct: panel?.diversionPct ?? 0,
      autoBalance: panel?.autoBalance ?? false,
      ...(routeLinkIds ? { routeLinkIds } : {}),
    };
  }
  return { kind: 'metering', maxVehPerMin: engine.getMetering()[id] ?? null };
}

function writeSetting(engine: PalmaTrafficEngine, key: string, value: SettingValue): void {
  const id = key.slice(key.indexOf(':') + 1);
  if (value.kind === 'mode') engine.setMode(value.mode, value.corridor);
  else if (value.kind === 'signal') engine.updateIntersectionTiming(id, { phaseDurations: value.greens, cycleOffsetSeconds: value.offset });
  else if (value.kind === 'panel') {
    engine.updatePanel(id, { diversionPct: value.diversionPct, autoBalance: value.autoBalance, routeLinkIds: value.routeLinkIds });
  }
  else engine.setMetering(id, value.maxVehPerMin ?? undefined);
}

/** Restore order: global mode first, then node timings, panels and metering. */
function keyOrder(key: string): number {
  return key === 'mode' ? 0 : key.startsWith('signal:') ? 1 : key.startsWith('panel:') ? 2 : 3;
}

/**
 * Applies one action to an engine, without records (evaluation clones and the
 * applier). Call inside `engine.asPlanner`. Returns the FEAT-004 plan id it applied, if any.
 */
export function applyAction(engine: PalmaTrafficEngine, action: PlanAction): string | undefined {
  switch (action.kind) {
    case 'signal-plan':
      if (action.mode) engine.setMode(action.mode);
      if (action.flush) engine.triggerBottleneckFlush(action.nodeId);
      else if (Object.keys(action.greens).length > 0) {
        engine.updateIntersectionTiming(action.nodeId, { phaseDurations: action.greens });
      }
      return undefined;
    case 'green-wave':
      engine.setMode('green-wave', action.corridorId);
      return undefined;
    case 'diversion': {
      if (action.panels) {
        for (const p of action.panels) {
          engine.updatePanel(p.panelId, { diversionPct: p.diversionPct, autoBalance: false, routeLinkIds: p.routeLinkIds });
        }
        return undefined;
      }
      // A fresh FEAT-004 link plan or FEAT-012 area plan: stored plans go stale after 60 s.
      const plan = freshDiversionPlan(engine, action);
      if (!plan) return undefined;
      return engine.applyPlan(plan.id) === 'ok' ? plan.id : undefined;
    }
    case 'metering':
      engine.setMetering(action.originId, action.maxVehPerMin);
      return undefined;
  }
}

/** Applies every action of a plan in this tick, as the planner (no events, no manual marks). */
export function applyActions(engine: PalmaTrafficEngine, actions: readonly PlanAction[]): string[] {
  return engine.asPlanner(() => {
    const ids: string[] = [];
    for (const a of actions) {
      const id = applyAction(engine, a);
      if (id) ids.push(id);
    }
    return ids;
  });
}

export interface ApplyOptions {
  operator?: string;
  source?: 'operator' | 'autopilot';
  /** Event text instead of the default "Plan … aplicado por …" (the autopilot logs its own). */
  message?: string;
}

/** FEAT-010 R4: what the applier did, with the previous values of every setting it touched. */
export interface PlanAuditEvent {
  kind: 'apply' | 'expire' | 'revert';
  plan: ScheduledPlan;
  /** Values before the change, by setting key. */
  previous: Record<string, unknown>;
  restored?: string[];
  kept?: string[];
  reason?: string;
}

export class PlanApplier {
  /** FEAT-010: audit hook (set by the server for the live engine). */
  observer?: (event: PlanAuditEvent) => void;
  private instances = new Map<string, Instance>();
  private owners = new Map<string, string>();
  /** Simulated second an operator-approved (or operator-scheduled) plan last applied each setting (R12). */
  private operatorAppliedAt = new Map<string, number>();
  private seq = 0;
  private recent: ScheduledPlan[] = [];

  /** Applies all actions of a plan in this tick and logs one event naming the plan and the operator (R7). */
  apply(engine: PalmaTrafficEngine, plan: CandidatePlan, opts: ApplyOptions = {}): ScheduledPlan {
    if (this.isLive(plan.id)) throw new PlanError(409, `El plan ${plan.id} ya está aplicado o programado`);
    const inst = this.create(plan, engine.getSimDateTime(), engine.getSimMs(), opts);
    this.activate(engine, inst, opts.message);
    return structuredClone(inst.sp);
  }

  /** Schedules a plan for a future simulated time (R8). Throws PlanError 400 for a past or invalid time. */
  schedule(engine: PalmaTrafficEngine, plan: CandidatePlan, startIso: string, opts: ApplyOptions = {}): ScheduledPlan {
    const startMs = parseSimIso(startIso);
    if (!Number.isFinite(startMs)) throw new PlanError(400, 'startIso debe ser una fecha ISO-8601 válida');
    if (startMs < engine.getSimMs()) throw new PlanError(400, 'La hora de inicio ya ha pasado en el reloj simulado');
    if (this.isLive(plan.id)) throw new PlanError(409, `El plan ${plan.id} ya está aplicado o programado`);
    const inst = this.create({ ...plan, startIso: formatMadridIso(startMs) }, formatMadridIso(startMs), startMs, opts);
    const operator = inst.sp.operator;
    engine.logEvent('info', `Plan "${plan.label}" programado por ${operator} para las ${inst.sp.startIso.slice(11, 16)}.`, plan.bottleneckNodeId);
    return structuredClone(inst.sp);
  }

  /** Cancels a scheduled plan before it starts (R8). */
  cancel(engine: PalmaTrafficEngine, scheduledId: string): ScheduledPlan {
    const inst = this.instances.get(scheduledId);
    if (!inst) throw new PlanError(404, `Plan programado ${scheduledId} no encontrado`);
    if (inst.sp.status !== 'scheduled') throw new PlanError(409, `El plan ${scheduledId} ya no está programado (${inst.sp.status})`);
    inst.sp.status = 'cancelled';
    this.finish(inst);
    engine.logEvent('info', `Plan "${inst.sp.plan.label}" programado cancelado.`, inst.sp.plan.bottleneckNodeId);
    return structuredClone(inst.sp);
  }

  /** Starts due scheduled plans (first tick at or after their start) and expires finished ones (R8, R9). */
  tick(engine: PalmaTrafficEngine): boolean {
    let changed = false;
    const nowMs = engine.getSimMs();
    const nowSec = engine.getState().tick;
    for (const inst of [...this.instances.values()]) {
      if (inst.sp.status === 'scheduled' && nowMs >= inst.startMs) {
        this.activate(engine, inst);
        changed = true;
      } else if (inst.sp.status === 'active' && inst.endsAtSec !== undefined && nowSec >= inst.endsAtSec) {
        const report = this.restore(engine, inst, 'expire');
        inst.sp.status = 'expired';
        this.finish(inst);
        engine.logEvent(
          'info',
          `Plan "${inst.sp.plan.label}" finalizado: ${report.restored.length} ajustes restaurados${
            report.kept.length > 0 ? `, ${report.kept.length} conservados (cambio del operador u otro plan)` : ''
          }.`,
          inst.sp.plan.bottleneckNodeId
        );
        changed = true;
      }
    }
    return changed;
  }

  /** Reverts an active plan now (autopilot rollback); the caller logs the event. */
  revert(engine: PalmaTrafficEngine, instanceId: string, reason?: string): RestoreReport {
    const inst = this.instances.get(instanceId);
    if (!inst || inst.sp.status !== 'active') throw new PlanError(404, `Plan activo ${instanceId} no encontrado`);
    const report = this.restore(engine, inst, 'revert', reason);
    inst.sp.status = 'reverted';
    this.finish(inst);
    return report;
  }

  get(instanceId: string): ScheduledPlan | undefined {
    const inst = this.instances.get(instanceId) ?? undefined;
    if (inst) return structuredClone(inst.sp);
    const done = this.recent.find((r) => r.id === instanceId);
    return done ? structuredClone(done) : undefined;
  }

  /** Simulated second an active instance was applied at. */
  appliedAtSec(instanceId: string): number | undefined {
    return this.instances.get(instanceId)?.appliedAtSec;
  }

  /**
   * True when a setting is held by an operator decision (FEAT-006 R12): owned by an
   * active operator-approved/scheduled plan, or applied by one less than `withinSec` ago.
   * Kept apart from the engine's manual marks so expiry still restores it (R9).
   */
  isOperatorHeld(key: string, nowSec: number, withinSec: number): boolean {
    const owner = this.owners.get(key);
    const inst = owner ? this.instances.get(owner) : undefined;
    if (inst && inst.sp.status === 'active' && inst.sp.source === 'operator') return true;
    const at = this.operatorAppliedAt.get(key);
    return at !== undefined && nowSec >= at && nowSec - at < withinSec;
  }

  /** True when the plan id is scheduled or active. */
  isLive(planId: string): boolean {
    for (const inst of this.instances.values()) if (inst.sp.plan.id === planId) return true;
    return false;
  }

  /** True when the plan id was applied before and has finished (expired, reverted, cancelled). */
  isFinished(planId: string): boolean {
    return this.recent.some((r) => r.plan.id === planId);
  }

  snapshot(): { scheduled: ScheduledPlan[]; active: ScheduledPlan[]; recent: ScheduledPlan[] } {
    const all = [...this.instances.values()].map((i) => structuredClone(i.sp));
    return {
      scheduled: all.filter((s) => s.status === 'scheduled'),
      active: all.filter((s) => s.status === 'active'),
      recent: structuredClone(this.recent),
    };
  }

  private create(plan: CandidatePlan, startIso: string, startMs: number, opts: ApplyOptions): Instance {
    const inst: Instance = {
      sp: {
        id: `run-${++this.seq}`,
        plan: structuredClone(plan),
        startIso,
        operator: opts.operator?.trim() || (opts.source === 'autopilot' ? 'piloto automático' : 'operador'),
        source: opts.source ?? 'operator',
        status: 'scheduled',
      },
      startMs,
      records: new Map(),
      diversionPlanIds: [],
    };
    this.instances.set(inst.sp.id, inst);
    return inst;
  }

  private activate(engine: PalmaTrafficEngine, inst: Instance, message?: string): void {
    const plan = inst.sp.plan;
    const state = engine.getState();
    const nowSec = state.tick;
    // Resolve fresh FEAT-004 plans first: their panels are the settings to record.
    const actions = engine.asPlanner(() =>
      plan.actions.map((a) => {
        if (!isPlannedDiversion(engine, a)) return { action: a, fresh: undefined as string | undefined };
        return { action: a, fresh: freshDiversionPlan(engine, a)?.id };
      })
    );
    for (const { action, fresh } of actions) {
      const panels = fresh ? engine.getPlan(fresh)?.settings.map((s) => s.panelId) : undefined;
      for (const key of settingKeys(state, action, panels)) {
        if (inst.records.has(key)) continue;
        const value = readSetting(engine, state, key);
        const owner = this.owners.get(key);
        const ownerRec = owner ? this.instances.get(owner)?.records.get(key) : undefined;
        inst.records.set(key, ownerRec ? { value, prevOwner: owner, original: ownerRec.original } : { value, original: value });
        this.owners.set(key, inst.sp.id);
        if (inst.sp.source === 'operator') this.operatorAppliedAt.set(key, nowSec);
      }
    }
    engine.asPlanner(() => {
      for (const { action, fresh } of actions) {
        if (fresh) {
          if (engine.applyPlan(fresh) === 'ok') inst.diversionPlanIds.push(fresh);
        } else if (action.kind !== 'diversion' || action.panels) {
          applyAction(engine, action);
        }
      }
    });
    inst.sp.status = 'active';
    inst.appliedAtSec = nowSec;
    inst.endsAtSec = nowSec + Math.round(plan.durationMin * 60);
    inst.sp.appliedAtIso = engine.getSimDateTime();
    inst.sp.endsAtIso = formatMadridIso(engine.getSimMs() + plan.durationMin * 60_000);
    this.observer?.({
      kind: 'apply',
      plan: structuredClone(inst.sp),
      previous: Object.fromEntries([...inst.records].map(([key, rec]) => [key, rec.value])),
      reason: message,
    });
    engine.logEvent(
      'success',
      message ??
        `Plan "${plan.label}" aplicado por ${inst.sp.operator}: ${plan.actions.length} ${plan.actions.length === 1 ? 'acción' : 'acciones'} durante ${plan.durationMin} min.`,
      plan.bottleneckNodeId
    );
  }

  /** Restores the settings this instance still owns and nobody changed by hand since (R9). */
  private restore(engine: PalmaTrafficEngine, inst: Instance, kind: 'expire' | 'revert', reason?: string): RestoreReport {
    const appliedAt = inst.appliedAtSec ?? Number.NEGATIVE_INFINITY;
    const restored: string[] = [];
    const kept: string[] = [];
    const writes: Array<[string, SettingValue]> = [];
    const keepNow = new Map<string, SettingValue>();
    const state = engine.getState();
    const beforeRestore = new Map<string, SettingValue>();
    if (this.observer) for (const key of inst.records.keys()) beforeRestore.set(key, readSetting(engine, state, key));
    for (const [key, rec] of [...inst.records].sort((a, b) => keyOrder(a[0]) - keyOrder(b[0]))) {
      const manualAt = engine.lastManualChange(key);
      if (this.owners.get(key) !== inst.sp.id) {
        kept.push(key);
        keepNow.set(key, readSetting(engine, state, key));
        continue;
      }
      if (manualAt !== undefined && manualAt >= appliedAt) {
        this.owners.delete(key);
        kept.push(key);
        keepNow.set(key, readSetting(engine, state, key));
        continue;
      }
      const prev = rec.prevOwner ? this.instances.get(rec.prevOwner) : undefined;
      if (prev && prev.sp.status === 'active') {
        writes.push([key, rec.value]);
        this.owners.set(key, prev.sp.id);
      } else {
        writes.push([key, rec.original]);
        this.owners.delete(key);
      }
      restored.push(key);
    }
    engine.asPlanner(() => {
      // FEAT-004 plans give their panels back first; kept panels are then re-set to their current value.
      for (const id of inst.diversionPlanIds) engine.revertPlan(id);
      for (const [key, value] of writes) writeSetting(engine, key, value);
      if (inst.diversionPlanIds.length > 0) {
        for (const [key, value] of keepNow) if (value.kind === 'panel') writeSetting(engine, key, value);
      }
    });
    if (this.observer) {
      this.observer({
        kind,
        plan: structuredClone(inst.sp),
        previous: Object.fromEntries(restored.map((key) => [key, beforeRestore.get(key)])),
        restored,
        kept,
        reason,
      });
    }
    return { restored, kept };
  }

  private finish(inst: Instance): void {
    this.instances.delete(inst.sp.id);
    for (const [key, owner] of this.owners) if (owner === inst.sp.id) this.owners.delete(key);
    this.recent.unshift(structuredClone(inst.sp));
    if (this.recent.length > RECENT_KEEP) this.recent.length = RECENT_KEEP;
  }
}
