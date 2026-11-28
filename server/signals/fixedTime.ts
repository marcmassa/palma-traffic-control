import type { IntersectionNode } from '../../shared/types.js';
import {
  actuationOf,
  AMBER_SEC,
  type ControllerContext,
  type PhaseDemand,
  type SignalController,
  type SwitchReason,
} from './controller.js';

/** A green slot of a cycle, in cycle-local seconds `[startSec, endSec)`. */
export interface GreenSlot {
  phaseIndex: number;
  startSec: number;
  endSec: number;
}

/** Fixed cycle of one node: favoured green starts at local 0 = `offsetSec` after the reference (R11). */
export interface CycleSchedule {
  cycleSec: number;
  offsetSec: number;
  slots: GreenSlot[];
}

/** Corridor plan of a green-wave preset (subset of `GREEN_WAVE_PRESETS[id].plan`). */
export type CorridorPlan = Record<string, { offset: number; favoredPhaseIndex: number }>;

export function clearanceSec(node: IntersectionNode): number {
  return AMBER_SEC + actuationOf(node).allRedSec;
}

function naturalCycle(node: IntersectionNode): number {
  return node.phases.reduce((acc, p) => acc + p.greenSeconds, 0) + node.phases.length * clearanceSec(node);
}

function minimalCycle(node: IntersectionNode): number {
  return node.phases.reduce((acc, p) => acc + p.minGreenSeconds, 0) + node.phases.length * clearanceSec(node);
}

/**
 * Common-cycle schedules for a corridor (R11): the cycle is the reference
 * intersection's (offset 0), raised only if some node cannot fit its min
 * greens. Each node's favoured green takes the slack; others shrink toward
 * their min green when the favoured green would fall below its own.
 */
export function buildCorridorSchedules(nodes: IntersectionNode[], plan: CorridorPlan): Record<string, CycleSchedule> {
  const members = nodes.filter((n) => plan[n.id]);
  if (members.length === 0) return {};
  const reference = members.reduce((a, b) => (plan[b.id].offset < plan[a.id].offset ? b : a));
  const cycleSec = Math.max(naturalCycle(reference), ...members.map(minimalCycle));
  const schedules: Record<string, CycleSchedule> = {};
  for (const node of members) {
    const { offset, favoredPhaseIndex } = plan[node.id];
    const n = node.phases.length;
    const favored = node.phases[favoredPhaseIndex];
    const clear = clearanceSec(node);
    const order = Array.from({ length: n }, (_, k) => (favoredPhaseIndex + k) % n);
    const greens = node.phases.map((p) => p.greenSeconds);
    const others = order.slice(1);
    const othersSum = () => others.reduce((acc, i) => acc + greens[i], 0);
    const deficit = favored.minGreenSeconds - (cycleSec - othersSum() - n * clear);
    if (deficit > 0) {
      const slack = others.map((i) => Math.max(0, greens[i] - node.phases[i].minGreenSeconds));
      const totalSlack = slack.reduce((a, b) => a + b, 0);
      others.forEach((i, k) => {
        const cut = totalSlack > 0 ? Math.min(slack[k], Math.ceil((deficit * slack[k]) / totalSlack)) : 0;
        greens[i] -= cut;
      });
    }
    greens[favoredPhaseIndex] = Math.max(favored.minGreenSeconds, cycleSec - othersSum() - n * clear);
    const slots: GreenSlot[] = [];
    let t = 0;
    for (const i of order) {
      slots.push({ phaseIndex: i, startSec: t, endSec: t + greens[i] });
      t += greens[i] + clear;
    }
    schedules[node.id] = { cycleSec, offsetSec: offset, slots };
  }
  return schedules;
}

/** A node's own fixed-time cycle: phases in order from 0, offset `cycleOffsetSeconds` (manual mode). */
export function buildNodeSchedule(node: IntersectionNode): CycleSchedule {
  const clear = clearanceSec(node);
  const slots: GreenSlot[] = [];
  let t = 0;
  node.phases.forEach((p, i) => {
    slots.push({ phaseIndex: i, startSec: t, endSec: t + p.greenSeconds });
    t += p.greenSeconds + clear;
  });
  return { cycleSec: t, offsetSec: node.cycleOffsetSeconds, slots };
}

export function buildNodeSchedules(nodes: IntersectionNode[]): Record<string, CycleSchedule> {
  return Object.fromEntries(nodes.map((n) => [n.id, buildNodeSchedule(n)]));
}

/** Signal state the clock prescribes at `nowSec` (used to start a node in step with its cycle). */
export function clockState(
  schedule: CycleSchedule,
  nowSec: number
): { phaseIndex: number; color: 'GREEN' | 'AMBER' | 'ALL_RED'; remainingSec: number; elapsedGreenSec: number } {
  const tLocal = localTime(schedule, nowSec);
  const slot = slotAt(schedule, tLocal);
  if (slot) {
    return { phaseIndex: slot.phaseIndex, color: 'GREEN', remainingSec: slot.endSec - tLocal, elapsedGreenSec: tLocal - slot.startSec };
  }
  // In a clearance: the last slot that ended before tLocal.
  const ended = [...schedule.slots].reverse().find((s) => s.endSec <= tLocal) ?? schedule.slots[schedule.slots.length - 1];
  const into = tLocal >= ended.endSec ? tLocal - ended.endSec : tLocal + schedule.cycleSec - ended.endSec;
  const nextStart = schedule.slots.find((s) => s.startSec > tLocal)?.startSec ?? schedule.cycleSec;
  const clearanceLeft = nextStart - tLocal;
  if (into < AMBER_SEC) {
    return { phaseIndex: ended.phaseIndex, color: 'AMBER', remainingSec: AMBER_SEC - into, elapsedGreenSec: 0 };
  }
  return { phaseIndex: ended.phaseIndex, color: 'ALL_RED', remainingSec: clearanceLeft, elapsedGreenSec: 0 };
}

export function localTime(schedule: CycleSchedule, nowSec: number): number {
  const t = (nowSec - schedule.offsetSec) % schedule.cycleSec;
  return t < 0 ? t + schedule.cycleSec : t;
}

export function slotAt(schedule: CycleSchedule, tLocal: number): GreenSlot | undefined {
  return schedule.slots.find((s) => tLocal >= s.startSec && tLocal < s.endSec);
}

/** Green slot that is active at `tLocal`, or the next one to start. */
function currentOrNextSlot(schedule: CycleSchedule, tLocal: number): GreenSlot {
  return slotAt(schedule, tLocal) ?? schedule.slots.find((s) => s.startSec > tLocal) ?? schedule.slots[0];
}

/** Sequential fixed time: each phase gets `greenSeconds`, in order (nodes without a schedule). */
export const sequentialController: SignalController = {
  shouldEndGreen(node: IntersectionNode): SwitchReason | null {
    return node.remainingSeconds <= 1e-9 ? 'fixed' : null;
  },
  nextPhase(node: IntersectionNode) {
    return { index: (node.activePhaseIndex + 1) % node.phases.length, reason: 'fixed' };
  },
};

/**
 * Cycle clock with offsets (manual and green wave, R11): a node with a schedule
 * ends its green when the clock leaves its slot and starts the green whose slot
 * is current or next; nodes without a schedule run sequential fixed time.
 */
export function cycleClockController(schedules: Record<string, CycleSchedule>): SignalController {
  return {
    shouldEndGreen(node: IntersectionNode, demand: PhaseDemand[], elapsed: number, ctx: ControllerContext) {
      const schedule = schedules[node.id];
      if (!schedule) return sequentialController.shouldEndGreen(node, demand, elapsed, ctx);
      const slot = slotAt(schedule, localTime(schedule, ctx.nowSec));
      if (slot?.phaseIndex === node.activePhaseIndex) return null;
      return elapsed >= node.phases[node.activePhaseIndex].minGreenSeconds ? 'fixed' : null;
    },
    nextPhase(node: IntersectionNode, demand: PhaseDemand[], ctx: ControllerContext, endReason: SwitchReason) {
      const schedule = schedules[node.id];
      if (!schedule) return sequentialController.nextPhase(node, demand, ctx, endReason);
      return { index: currentOrNextSlot(schedule, localTime(schedule, ctx.nowSec)).phaseIndex, reason: 'fixed' };
    },
    greenRemaining(node: IntersectionNode, _demand: PhaseDemand[], elapsed: number, ctx: ControllerContext) {
      const schedule = schedules[node.id];
      if (!schedule) return node.remainingSeconds;
      const tLocal = localTime(schedule, ctx.nowSec);
      const slot = slotAt(schedule, tLocal);
      if (slot?.phaseIndex === node.activePhaseIndex) return slot.endSec - tLocal;
      return node.phases[node.activePhaseIndex].minGreenSeconds - elapsed;
    },
  };
}
