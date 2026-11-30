import type { IntersectionNode } from '../../shared/types.js';
import { freeStorage, linkVehicles, type FlowMovement } from '../network/flow.js';
import type { LinkState, RoadGraph } from '../network/graph.js';
import {
  conflictingDemand,
  maxRedPending,
  type ControllerContext,
  type PhaseDemand,
  type SignalController,
  type SwitchReason,
} from './controller.js';

/** A link with less free storage than this is full (R10). */
export const FULL_LINK_FREE_VEH = 1;

/**
 * Pressure of a phase: Σ ratio × (queue − vehicles on the downstream link);
 * a local exit has an empty downstream. `downstreamFull` = every downstream
 * link is full and there is no local exit (R9, R10).
 */
export function phasePressure(
  graph: RoadGraph,
  movements: readonly FlowMovement[],
  queue: number
): { pressure: number; downstreamFull: boolean } {
  let pressure = 0;
  let hasLink = false;
  let allFull = true;
  for (const m of movements) {
    if (m.ratio <= 0) continue;
    if (m.toLinkId === null) {
      allFull = false;
      pressure += m.ratio * queue;
      continue;
    }
    const link = graph.links.get(m.toLinkId) as LinkState | undefined;
    if (!link) continue;
    hasLink = true;
    if (freeStorage(link) >= FULL_LINK_FREE_VEH) allFull = false;
    pressure += m.ratio * (queue - linkVehicles(link));
  }
  return { pressure, downstreamFull: hasLink && allFull };
}

/** Phase with the highest pressure among those with demand that can discharge, or -1 (R9, R10). */
export function bestPressurePhase(demand: PhaseDemand[], exclude: number): number {
  let best = -1;
  for (let i = 0; i < demand.length; i++) {
    if (i === exclude || !demand[i].hasDemand || demand[i].downstreamFull) continue;
    if (best < 0 || demand[i].pressure > demand[best].pressure) best = i;
  }
  return best;
}

/** Phase with demand that waited longest (deadlock fallback when every phase is blocked). */
export function longestWaiting(demand: PhaseDemand[], exclude: number): number {
  let best = -1;
  for (let i = 0; i < demand.length; i++) {
    if (i === exclude || !demand[i].hasDemand) continue;
    if (best < 0 || demand[i].redWaitSec > demand[best].redWaitSec) best = i;
  }
  return best;
}

/**
 * Max-pressure adaptive control (R9, R10): decisions happen after min green and
 * the rebalanced `greenSeconds`; the green is extended while its own pressure is
 * the highest, and max red wait overrides pressure (R7).
 */
export const maxPressureController: SignalController = {
  shouldEndGreen(node: IntersectionNode, demand: PhaseDemand[], elapsed: number, ctx: ControllerContext): SwitchReason | null {
    const phase = node.phases[node.activePhaseIndex];
    if (elapsed < phase.minGreenSeconds) return null;
    if (!conflictingDemand(node, demand)) return null;
    if (maxRedPending(node, demand, ctx.params) >= 0) return 'max-red';
    if (elapsed < phase.greenSeconds) return null;
    const best = bestPressurePhase(demand, node.activePhaseIndex);
    if (best < 0) return elapsed >= phase.maxGreenSeconds && longestWaiting(demand, node.activePhaseIndex) >= 0 ? 'max-out' : null;
    if (elapsed >= phase.maxGreenSeconds) return 'max-out';
    const current = demand[node.activePhaseIndex];
    if (!current.downstreamFull && current.pressure >= demand[best].pressure) return null;
    return 'pressure';
  },
  nextPhase(node: IntersectionNode, demand: PhaseDemand[], ctx: ControllerContext) {
    const pending = maxRedPending(node, demand, ctx.params);
    if (pending >= 0) return { index: pending, reason: 'max-red' };
    const best = bestPressurePhase(demand, node.activePhaseIndex);
    if (best >= 0) return { index: best, reason: 'pressure' };
    const waiting = longestWaiting(demand, node.activePhaseIndex);
    if (waiting >= 0) return { index: waiting, reason: 'max-red' };
    return { index: node.activePhaseIndex, reason: 'pressure' };
  },
  greenRemaining(node: IntersectionNode, _demand: PhaseDemand[], elapsed: number) {
    const phase = node.phases[node.activePhaseIndex];
    return Math.max(phase.minGreenSeconds, phase.greenSeconds) - elapsed;
  },
};
