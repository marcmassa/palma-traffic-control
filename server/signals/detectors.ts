import type { IntersectionNode } from '../../shared/types.js';
import { phaseQueue, type FlowMovement } from '../network/flow.js';
import { phaseKey, type RoadGraph } from '../network/graph.js';
import type { PhaseDemand } from './controller.js';
import { phasePressure } from './maxPressure.js';

/** A phase asks for green with at least this many vehicles queued. */
export const DEMAND_MIN_VEH = 0.5;
/** Below this the queue counts as empty for gap-out (R5). */
export const QUEUE_EMPTY_VEH = 1;
/** "Never" for a detector that has not counted a vehicle yet. */
const NO_ARRIVAL_SEC = 1e6;

/**
 * Virtual loop detector state of one node: plain data so that `engine.clone()`
 * (structuredClone) copies it.
 */
export interface NodeDetectorState {
  lastQueue: number[];
  /** Fractional vehicles counted but not yet a whole detection. */
  arrivalAccum: number[];
  secondsSinceArrival: number[];
}

export function createDetectorState(graph: RoadGraph, node: IntersectionNode): NodeDetectorState {
  return {
    lastQueue: node.phases.map((_, i) => phaseQueue(graph, phaseKey(node.id, i))),
    arrivalAccum: node.phases.map(() => 0),
    secondsSinceArrival: node.phases.map(() => NO_ARRIVAL_SEC),
  };
}

/** Pedestrian / bus phases are never skipped (Q1). */
export function isPedestrianPhase(phase: IntersectionNode['phases'][number]): boolean {
  return /vianant|peaton|pedestr/i.test(`${phase.name} ${phase.directionLabel}`);
}

/**
 * Reads the stop-line arrivals of the last flow step (T2): arrivals of a phase =
 * queue growth + vehicles it discharged. Only the green phase discharges, so the
 * node's discharge belongs to it.
 */
export function observeArrivals(
  graph: RoadGraph,
  node: IntersectionNode,
  state: NodeDetectorState,
  dischargedByNode: number,
  greenPhaseIndex: number | null,
  dt: number
): void {
  for (let i = 0; i < node.phases.length; i++) {
    const queue = phaseQueue(graph, phaseKey(node.id, i));
    const discharged = i === greenPhaseIndex ? dischargedByNode : 0;
    const arrivals = Math.max(0, queue - (state.lastQueue[i] ?? 0) + discharged);
    state.lastQueue[i] = queue;
    state.arrivalAccum[i] = (state.arrivalAccum[i] ?? 0) + arrivals;
    if (state.arrivalAccum[i] >= 1) {
      // A loop counts whole vehicles; keep the fractional rest for the next one.
      state.arrivalAccum[i] -= Math.floor(state.arrivalAccum[i]);
      state.secondsSinceArrival[i] = 0;
    } else {
      state.secondsSinceArrival[i] = Math.min(NO_ARRIVAL_SEC, (state.secondsSinceArrival[i] ?? NO_ARRIVAL_SEC) + dt);
    }
  }
}

function movementsOf(graph: RoadGraph, key: string, override?: (key: string) => readonly FlowMovement[] | undefined) {
  return override?.(key) ?? graph.movements.get(key) ?? [];
}

/** Current demand of every phase of a node (R2, R5, R9, R10). */
export function phaseDemand(
  graph: RoadGraph,
  node: IntersectionNode,
  state: NodeDetectorState,
  redWaitSec: readonly number[],
  movementsFor?: (key: string) => readonly FlowMovement[] | undefined
): PhaseDemand[] {
  return node.phases.map((phase, i) => {
    const key = phaseKey(node.id, i);
    const queue = phaseQueue(graph, key);
    const { pressure, downstreamFull } = phasePressure(graph, movementsOf(graph, key, movementsFor), queue);
    return {
      queue,
      secondsSinceArrival: state.secondsSinceArrival[i] ?? NO_ARRIVAL_SEC,
      redWaitSec: redWaitSec[i] ?? 0,
      downstreamFull,
      pressure,
      hasDemand: queue >= DEMAND_MIN_VEH || isPedestrianPhase(phase),
    };
  });
}
