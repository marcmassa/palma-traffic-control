import type { ActuationParams, IntersectionNode, SwitchReason } from '../../shared/types.js';

export type { ActuationParams, SwitchReason };

/** AMBER always lasts 3 s (R8). */
export const AMBER_SEC = 3;
export const DEFAULT_ACTUATION: Readonly<ActuationParams> = { gapSec: 3, allRedSec: 2, maxRedSec: 120 };
/** Operator ranges of the actuation parameters (R12). */
export const ACTUATION_LIMITS: Readonly<Record<keyof ActuationParams, readonly [number, number]>> = {
  gapSec: [1, 10],
  allRedSec: [0, 5],
  maxRedSec: [30, 300],
};

/** What the virtual detectors report for one phase (FEAT-002 arrivals and occupancy). */
export interface PhaseDemand {
  /** Vehicles waiting at the stop line. */
  queue: number;
  /** Seconds since the detector last counted a vehicle arriving at the stop line. */
  secondsSinceArrival: number;
  /** Seconds this phase has waited for green while it had demand. */
  redWaitSec: number;
  /** Every downstream link of the phase is full (no local exit). */
  downstreamFull: boolean;
  /** Σ ratio × (queue − vehicles on the downstream link) (R9). */
  pressure: number;
  /** The phase asks for green: vehicles queued, or a pedestrian phase (never skipped, Q1). */
  hasDemand: boolean;
}

export interface ControllerContext {
  params: ActuationParams;
  /** Simulated time at the end of the current step, in seconds. */
  nowSec: number;
}

export interface SignalController {
  /** Called on GREEN each tick; a reason = start clearance now. */
  shouldEndGreen(
    node: IntersectionNode,
    demand: PhaseDemand[],
    elapsedGreenSec: number,
    ctx: ControllerContext
  ): SwitchReason | null;
  /** Called when clearance ends; returns the next phase index. */
  nextPhase(
    node: IntersectionNode,
    demand: PhaseDemand[],
    ctx: ControllerContext,
    endReason: SwitchReason
  ): { index: number; reason: SwitchReason };
  /** Seconds of green left for display; omitted = keep the countdown of `greenSeconds`. */
  greenRemaining?(node: IntersectionNode, demand: PhaseDemand[], elapsedGreenSec: number, ctx: ControllerContext): number;
}

/** Timer state of one signal that is not on the wire. */
export interface NodeSignalState {
  elapsedGreenSec: number;
  /** Operator-forced green (priority, flush): not ended by the controller for this long. */
  forcedGreenSec: number;
  /** Reason the current clearance started. */
  pendingReason: SwitchReason | null;
  redWaitSec: number[];
  /** Operator-requested phase served when the running clearance ends (R8). */
  requested?: PhaseRequest | null;
}

/** A phase an operator command asked for: served after AMBER → ALL_RED, then held. */
export interface PhaseRequest {
  index: number;
  holdSec: number;
  reason: SwitchReason;
}

/** One step of the GREEN → AMBER → ALL_RED → GREEN machine. */
export interface SignalTransition {
  kind: 'end-green' | 'all-red' | 'green';
  fromPhase: number;
  toPhase: number;
  reason: SwitchReason;
  atSec: number;
  /** For `green`: seconds the new phase waited for it (red wait just before the switch). */
  waitedSec?: number;
}

export function createSignalState(node: IntersectionNode): NodeSignalState {
  return {
    elapsedGreenSec: 0,
    forcedGreenSec: 0,
    pendingReason: null,
    redWaitSec: node.phases.map(() => 0),
  };
}

function clampNumber(value: number, [min, max]: readonly [number, number]): number {
  return Math.max(min, Math.min(max, value));
}

/** Applies operator values clamped to their ranges; non-numbers keep the current value (R12). */
export function clampActuation(
  update: Partial<Record<keyof ActuationParams, unknown>>,
  current: ActuationParams = DEFAULT_ACTUATION
): ActuationParams {
  const next = { ...current };
  for (const key of Object.keys(ACTUATION_LIMITS) as (keyof ActuationParams)[]) {
    const value = update[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      next[key] = clampNumber(value, ACTUATION_LIMITS[key]);
    }
  }
  return next;
}

export function actuationOf(node: IntersectionNode): ActuationParams {
  return node.actuation ?? DEFAULT_ACTUATION;
}

/**
 * Red-wait tracking: a phase that is not green accumulates wait while it has
 * demand and resets when its demand is gone (R7, R13).
 */
export function updateRedWait(node: IntersectionNode, state: NodeSignalState, demand: PhaseDemand[], dt: number): void {
  for (let i = 0; i < node.phases.length; i++) {
    const green = node.signalColor === 'GREEN' && i === node.activePhaseIndex;
    if (green) state.redWaitSec[i] = 0;
    else if (demand[i]?.hasDemand) state.redWaitSec[i] = (state.redWaitSec[i] ?? 0) + dt;
    else state.redWaitSec[i] = 0;
  }
}

/** Index of the phase with the longest pending max-red wait, or -1 (R7). */
export function maxRedPending(node: IntersectionNode, demand: PhaseDemand[], params: ActuationParams): number {
  let best = -1;
  for (let i = 0; i < demand.length; i++) {
    if (i === node.activePhaseIndex && node.signalColor === 'GREEN') continue;
    if (!demand[i].hasDemand || demand[i].redWaitSec < params.maxRedSec) continue;
    if (best < 0 || demand[i].redWaitSec > demand[best].redWaitSec) best = i;
  }
  return best;
}

/** Some phase other than the green one asks for green. */
export function conflictingDemand(node: IntersectionNode, demand: PhaseDemand[]): boolean {
  return demand.some((d, i) => i !== node.activePhaseIndex && d.hasDemand);
}

/**
 * Advances one signal by `dt` (R4, R8, R15). The controller only decides when
 * a green ends and which phase follows; clearance is always AMBER 3 s then
 * ALL_RED `allRedSec`, and a held or extended green has none.
 */
export function advanceSignal(
  node: IntersectionNode,
  state: NodeSignalState,
  controller: SignalController,
  demand: PhaseDemand[],
  dt: number,
  nowSec: number
): SignalTransition | null {
  const params = actuationOf(node);
  const ctx: ControllerContext = { params, nowSec };
  updateRedWait(node, state, demand, dt);
  for (let i = 0; i < demand.length; i++) demand[i].redWaitSec = state.redWaitSec[i];

  let transition: SignalTransition | null = null;
  if (node.signalColor === 'GREEN') {
    state.elapsedGreenSec += dt;
    node.remainingSeconds -= dt;
    state.forcedGreenSec = Math.max(0, state.forcedGreenSec - dt);
    const reason = state.forcedGreenSec > 0 ? null : controller.shouldEndGreen(node, demand, state.elapsedGreenSec, ctx);
    if (reason) {
      node.signalColor = 'AMBER';
      node.remainingSeconds = AMBER_SEC;
      state.pendingReason = reason;
      transition = { kind: 'end-green', fromPhase: node.activePhaseIndex, toPhase: node.activePhaseIndex, reason, atSec: nowSec };
    } else if (controller.greenRemaining && state.forcedGreenSec <= 0) {
      node.remainingSeconds = Math.max(0, controller.greenRemaining(node, demand, state.elapsedGreenSec, ctx));
    } else {
      node.remainingSeconds = Math.max(0, node.remainingSeconds);
    }
  } else {
    node.remainingSeconds -= dt;
    if (node.remainingSeconds <= 1e-9) {
      if (node.signalColor === 'AMBER' && params.allRedSec > 0) {
        node.signalColor = 'ALL_RED';
        node.remainingSeconds = params.allRedSec;
        transition = {
          kind: 'all-red',
          fromPhase: node.activePhaseIndex,
          toPhase: node.activePhaseIndex,
          reason: state.pendingReason ?? 'fixed',
          atSec: nowSec,
        };
      } else {
        const from = node.activePhaseIndex;
        const request = state.requested;
        const { index, reason } = request
          ? { index: request.index, reason: request.reason }
          : controller.nextPhase(node, demand, ctx, state.pendingReason ?? 'fixed');
        const waitedSec = state.redWaitSec[index] ?? 0;
        startGreen(node, state, index, reason, nowSec, request?.holdSec ?? 0);
        transition = { kind: 'green', fromPhase: from, toPhase: index, reason, atSec: nowSec, waitedSec };
      }
    }
  }
  node.redWaitSeconds = state.redWaitSec.map((v) => Math.round(v));
  node.greenElapsedSeconds = node.signalColor === 'GREEN' ? Math.round(state.elapsedGreenSec) : 0;
  return transition;
}

/**
 * Operator command (priority, flush, green-wave preset): asks for phase `index`.
 * A different green phase is reached through AMBER 3 s → ALL_RED → GREEN (R8);
 * the active green is just held for `holdSec`. Returns the end-green transition
 * when a clearance starts now, else null.
 */
export function requestPhase(
  node: IntersectionNode,
  state: NodeSignalState,
  index: number,
  holdSec: number,
  reason: SwitchReason,
  nowSec: number
): SignalTransition | null {
  if (node.signalColor === 'GREEN' && node.activePhaseIndex === index) {
    if (holdSec > 0) {
      state.forcedGreenSec = Math.max(state.forcedGreenSec, holdSec);
      node.remainingSeconds = Math.max(node.remainingSeconds, holdSec);
    }
    state.requested = null;
    delete node.requestedPhaseIndex;
    return null;
  }
  state.requested = { index, holdSec, reason };
  node.requestedPhaseIndex = index;
  if (node.signalColor !== 'GREEN') return null;
  node.signalColor = 'AMBER';
  node.remainingSeconds = AMBER_SEC;
  state.forcedGreenSec = 0;
  state.pendingReason = reason;
  node.greenElapsedSeconds = 0;
  return { kind: 'end-green', fromPhase: node.activePhaseIndex, toPhase: node.activePhaseIndex, reason, atSec: nowSec };
}

/** Seconds of clearance still to run before a requested phase can start. */
export function clearanceLeftSec(node: IntersectionNode): number {
  const allRed = actuationOf(node).allRedSec;
  if (node.signalColor === 'AMBER') return Math.max(0, node.remainingSeconds) + allRed;
  if (node.signalColor === 'ALL_RED') return Math.max(0, node.remainingSeconds);
  return 0;
}

/** Starts the green of `index` and records why (R15). */
export function startGreen(
  node: IntersectionNode,
  state: NodeSignalState,
  index: number,
  reason: SwitchReason,
  nowSec: number,
  forcedSec = 0
): void {
  node.activePhaseIndex = index;
  node.signalColor = 'GREEN';
  node.remainingSeconds = forcedSec > 0 ? forcedSec : node.phases[index].greenSeconds;
  node.lastSwitchReason = reason;
  node.lastSwitchAtSec = nowSec;
  state.elapsedGreenSec = 0;
  state.forcedGreenSec = forcedSec;
  state.pendingReason = null;
  state.requested = null;
  delete node.requestedPhaseIndex;
  state.redWaitSec[index] = 0;
  node.redWaitSeconds = state.redWaitSec.map((v) => Math.round(v));
  node.greenElapsedSeconds = 0;
}
