import type { IntersectionNode } from '../../shared/types.js';
import {
  conflictingDemand,
  maxRedPending,
  type ControllerContext,
  type PhaseDemand,
  type SignalController,
  type SwitchReason,
} from './controller.js';
import { QUEUE_EMPTY_VEH } from './detectors.js';
import { longestWaiting } from './maxPressure.js';

/**
 * Demand-actuated control (R2–R7): hold green on a clear road, skip phases
 * without demand, gap-out when arrivals stop, max-out, and max red wait.
 */
export const actuatedController: SignalController = {
  shouldEndGreen(node: IntersectionNode, demand: PhaseDemand[], elapsed: number, ctx: ControllerContext): SwitchReason | null {
    const phase = node.phases[node.activePhaseIndex];
    if (elapsed < phase.minGreenSeconds) return null; // R4
    if (!conflictingDemand(node, demand)) return null; // R2: hold, no clearance
    if (maxRedPending(node, demand, ctx.params) >= 0) return 'max-red'; // R7
    if (elapsed >= phase.maxGreenSeconds) return 'max-out'; // R6
    const current = demand[node.activePhaseIndex];
    if (current.queue < QUEUE_EMPTY_VEH && current.secondsSinceArrival >= ctx.params.gapSec) return 'gap-out'; // R5
    return null;
  },
  nextPhase(node: IntersectionNode, demand: PhaseDemand[], ctx: ControllerContext, endReason: SwitchReason) {
    const n = node.phases.length;
    const current = node.activePhaseIndex;
    const pending = maxRedPending(node, demand, ctx.params);
    if (pending >= 0 && pending !== current) return { index: pending, reason: 'max-red' };
    // R3 + R10: next phase in order with demand that can discharge.
    for (let step = 1; step < n; step++) {
      const i = (current + step) % n;
      if (demand[i].hasDemand && !demand[i].downstreamFull) {
        return { index: i, reason: step === 1 ? endReason : 'skip' };
      }
    }
    // Every phase with demand is blocked by full links: serve the longest wait (no deadlock).
    const waiting = longestWaiting(demand, current);
    if (waiting >= 0) return { index: waiting, reason: 'max-red' };
    return { index: current, reason: 'skip' };
  },
  greenRemaining(node: IntersectionNode, _demand: PhaseDemand[], elapsed: number) {
    return node.phases[node.activePhaseIndex].maxGreenSeconds - elapsed;
  },
};
