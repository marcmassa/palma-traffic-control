/** Test helpers for the signal controllers (FEAT-003): synthetic nodes and a demand-driven loop. */
import type { IntersectionNode } from '../../shared/types.js';
import {
  advanceSignal,
  createSignalState,
  type NodeSignalState,
  type PhaseDemand,
  type SignalController,
  type SignalTransition,
} from './controller.js';

export interface PhaseSpec {
  min: number;
  max: number;
  green?: number;
  inflowPerMin?: number;
  queue?: number;
  name?: string;
}

export function makeNode(id: string, phases: PhaseSpec[], activePhaseIndex = 0): IntersectionNode {
  return {
    id,
    code: id.toUpperCase(),
    name: id,
    district: 'test',
    description: '',
    kind: 'urban-signal',
    lat: 39.57,
    lng: 2.65,
    isBottleneck: false,
    saturationPct: 0,
    avgWaitSeconds: 0,
    totalQueue: 0,
    activePhaseIndex,
    signalColor: 'GREEN',
    remainingSeconds: phases[activePhaseIndex].green ?? phases[activePhaseIndex].min,
    cycleOffsetSeconds: 0,
    flushRemainingSeconds: 0,
    actuation: { gapSec: 3, allRedSec: 2, maxRedSec: 120 },
    phases: phases.map((p, i) => ({
      id: `${id}-p${i}`,
      name: p.name ?? `Fase ${i}`,
      directionLabel: '',
      greenSeconds: p.green ?? p.min,
      minGreenSeconds: p.min,
      maxGreenSeconds: p.max,
      queueVehicles: p.queue ?? 0,
      inflowPerMin: p.inflowPerMin ?? 0,
      outflowPerMin: 60,
    })),
  };
}

export type DemandFn = (tSec: number, phaseIndex: number, node: IntersectionNode) => Partial<PhaseDemand>;

export interface RunResult {
  transitions: SignalTransition[];
  /** Colour and phase after every step, index = step number − 1. */
  timeline: Array<{ t: number; color: IntersectionNode['signalColor']; phase: number; elapsed: number }>;
  state: NodeSignalState;
}

/** Drives one node with synthetic demand for `seconds` 1-s steps. */
export function runNode(
  node: IntersectionNode,
  controller: SignalController,
  demandAt: DemandFn,
  seconds: number,
  stopWhen?: (t: SignalTransition) => boolean
): RunResult {
  const state = createSignalState(node);
  const transitions: SignalTransition[] = [];
  const timeline: RunResult['timeline'] = [];
  for (let t = 1; t <= seconds; t++) {
    const demand: PhaseDemand[] = node.phases.map((_, i) => {
      const partial = demandAt(t, i, node);
      const queue = partial.queue ?? 0;
      return {
        secondsSinceArrival: 1e6,
        redWaitSec: 0,
        downstreamFull: false,
        pressure: queue,
        ...partial,
        queue,
        hasDemand: partial.hasDemand ?? queue >= 0.5,
      };
    });
    const tr = advanceSignal(node, state, controller, demand, 1, t);
    timeline.push({ t, color: node.signalColor, phase: node.activePhaseIndex, elapsed: state.elapsedGreenSec });
    if (tr) {
      transitions.push(tr);
      if (stopWhen?.(tr)) break;
    }
  }
  return { transitions, timeline, state };
}
