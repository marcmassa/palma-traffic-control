import type { IntersectionNode } from '../../shared/types.js';
import type { LinkState, Movement, OriginState, RoadGraph } from './graph.js';
import { phaseKey } from './graph.js';
import { demandWave, type SeededRng } from './rng.js';

/** Conservation tolerance per tick, in vehicles (R6). */
export const CONSERVATION_TOLERANCE = 1e-6;

/**
 * A movement after PMV adjustment; `divertedRatio` is the part moved there by a panel,
 * `followedRatio` the part of panel-diverted vehicles kept on an advertised route
 * downstream (FEAT-004 route-following share).
 */
export interface FlowMovement extends Movement {
  divertedRatio?: number;
  followedRatio?: number;
}

export interface FlowContext {
  /** Simulated time at the end of this step, in seconds. */
  nowSec: number;
  rng: SeededRng;
  /** Scenario multiplier for an origin's OD demand (R4). */
  demandMultiplier(origin: OriginState): number;
  /** Vehicles a phase may discharge during `dtSec` (0 when it is not green). */
  dischargeCapacity(node: IntersectionNode, phaseIndex: number, dtSec: number): number;
  /** Movements of a phase after PMV diversion (R13); defaults to the graph's movements. */
  movementsFor?(key: string): readonly FlowMovement[] | undefined;
  /** Travel time of a link for a vehicle entering now; never below free-flow time (R10). */
  travelSec?(link: LinkState): number;
  /** Amplitude of the seeded demand wave (default 0.06; 0 disables it). */
  waveAmplitude?: number;
  /**
   * Gateway metering (FEAT-006 R2): maximum vehicles per minute an origin may
   * release from its entry queue; undefined = no cap. Held vehicles stay queued.
   */
  releaseCapPerMin?(origin: OriginState): number | undefined;
}

export interface FlowStepResult {
  entered: number;
  exited: number;
  diverted: number;
  discharged: number;
  /** Node id → vehicles discharged by its phases this step. */
  dischargedByNode: Map<string, number>;
  /** Node id → queued vehicle-seconds accumulated this step. */
  queuedVehSecByNode: Map<string, number>;
  /** Link id → vehicles that entered / left the link this step. */
  linkInflow: Map<string, number>;
  linkOutflow: Map<string, number>;
  /** Link id → panel-diverted vehicles that entered it (diverted or route-following share). */
  divertedInflow: Map<string, number>;
}

export interface NetworkCounts {
  originQueued: number;
  onLinks: number;
  inPhaseQueues: number;
  inNetwork: number;
}

export function freeStorage(link: LinkState): number {
  return Math.max(0, link.storageVeh - link.movingVeh - link.queuedVeh);
}

export function linkVehicles(link: LinkState): number {
  return link.movingVeh + link.queuedVeh;
}

/** Vehicles waiting at a phase stop line: local streets plus links that end there. */
export function phaseQueue(graph: RoadGraph, key: string): number {
  let total = graph.phaseLocals.get(key)?.queuedVeh ?? 0;
  for (const id of graph.phaseIncoming.get(key) ?? []) {
    total += (graph.links.get(id) as LinkState).queuedVeh;
  }
  return total;
}

/** Puts vehicles on a link as a cohort that reaches the stop line after `travelSec`. */
export function enterLink(link: LinkState, vehicles: number, nowSec: number, travelSec: number): void {
  if (vehicles <= 0) return;
  const last = link.cohorts[link.cohorts.length - 1];
  // FIFO: a cohort never overtakes the one ahead of it.
  const readyAtSec = Math.max(nowSec + Math.max(travelSec, link.freeFlowSec), last?.readyAtSec ?? 0);
  if (last && last.readyAtSec === readyAtSec) last.vehicles += vehicles;
  else link.cohorts.push({ vehicles, readyAtSec });
  link.movingVeh += vehicles;
}

export function countNetwork(graph: RoadGraph): NetworkCounts {
  let originQueued = 0;
  for (const origin of graph.origins.values()) originQueued += origin.queuedVeh;
  let onLinks = 0;
  for (const link of graph.links.values()) onLinks += link.movingVeh + link.queuedVeh;
  let localQueued = 0;
  for (const local of graph.phaseLocals.values()) localQueued += local.queuedVeh;
  // Link-queued vehicles are both on a link and in a phase queue; count them once.
  return { originQueued, onLinks, inPhaseQueues: localQueued, inNetwork: originQueued + onLinks + localQueued };
}

function add(map: Map<string, number>, key: string, value: number): void {
  map.set(key, (map.get(key) ?? 0) + value);
}

/**
 * Advances the flow model by `dtSec` (R4–R10): demand, origin release, cohort
 * arrivals and green discharge limited by downstream free storage (spillback).
 */
export function stepFlow(graph: RoadGraph, ctx: FlowContext, dtSec: number): FlowStepResult {
  const result: FlowStepResult = {
    entered: 0,
    exited: 0,
    diverted: 0,
    discharged: 0,
    dischargedByNode: new Map(),
    queuedVehSecByNode: new Map(),
    linkInflow: new Map(),
    linkOutflow: new Map(),
    divertedInflow: new Map(),
  };
  if (dtSec <= 0) return result;
  const now = ctx.nowSec;
  const travel = (link: LinkState) => (ctx.travelSec ? ctx.travelSec(link) : link.freeFlowSec);
  const amplitude = ctx.waveAmplitude ?? 0.06;

  // 2. Demand (R4) and 3. origin release (R9).
  for (const origin of graph.origins.values()) {
    const wave = amplitude > 0 ? demandWave(ctx.rng, amplitude) : 1;
    const generated = (origin.vehPerHour / 3600) * ctx.demandMultiplier(origin) * wave * dtSec;
    if (generated > 0) {
      origin.queuedVeh += generated;
      result.entered += generated;
    }
    if (origin.queuedVeh <= 0) continue;
    const capPerMin = ctx.releaseCapPerMin?.(origin);
    const releasable =
      capPerMin !== undefined && Number.isFinite(capPerMin)
        ? Math.min(origin.queuedVeh, (Math.max(0, capPerMin) * dtSec) / 60)
        : origin.queuedVeh;
    if (origin.firstLinkId !== undefined) {
      const link = graph.links.get(origin.firstLinkId) as LinkState;
      const move = Math.min(releasable, freeStorage(link));
      if (move > 0) {
        origin.queuedVeh -= move;
        enterLink(link, move, now, travel(link));
        add(result.linkInflow, link.id, move);
      }
    } else {
      const local = graph.phaseLocals.get(phaseKey(origin.nodeId, origin.phaseIndex));
      if (!local) continue;
      const move = Math.min(releasable, Math.max(0, local.storageVeh - local.queuedVeh));
      if (move > 0) {
        origin.queuedVeh -= move;
        local.queuedVeh += move;
      }
    }
  }

  // 4. Arrivals at the stop line (R10).
  for (const link of graph.links.values()) {
    while (link.cohorts.length > 0 && link.cohorts[0].readyAtSec <= now) {
      const cohort = link.cohorts.shift()!;
      link.movingVeh -= cohort.vehicles;
      link.queuedVeh += cohort.vehicles;
    }
    if (link.cohorts.length === 0 && link.movingVeh !== 0) {
      // Floating-point residue: keep it on the link instead of dropping it.
      link.queuedVeh += link.movingVeh;
      link.movingVeh = 0;
    }
  }

  // 5. Discharge of green phases with spillback (R5, R7, R8).
  for (const node of graph.nodes.values()) {
    let queuedVehSec = 0;
    for (let phaseIndex = 0; phaseIndex < node.phases.length; phaseIndex++) {
      const key = phaseKey(node.id, phaseIndex);
      const queue = phaseQueue(graph, key);
      if (queue <= 0) continue;
      const cap = ctx.dischargeCapacity(node, phaseIndex, dtSec);
      const served = Math.min(queue, Math.max(0, cap));
      let sent = 0;
      if (served > 0) {
        const movements: readonly FlowMovement[] = ctx.movementsFor?.(key) ?? graph.movements.get(key) ?? [];
        let ratioSum = 0;
        for (const m of movements) if (m.ratio > 0) ratioSum += m.ratio;
        for (const m of movements) {
          if (m.ratio <= 0) continue;
          const want = (served * m.ratio) / ratioSum;
          let send: number;
          if (m.toLinkId !== null) {
            const link = graph.links.get(m.toLinkId) as LinkState;
            send = Math.min(want, freeStorage(link));
            if (send > 0) {
              enterLink(link, send, now, travel(link));
              add(result.linkInflow, link.id, send);
            }
          } else {
            send = want;
            result.exited += send;
          }
          if (send > 0 && m.divertedRatio) result.diverted += send * (m.divertedRatio / m.ratio);
          if (send > 0 && m.toLinkId !== null && (m.divertedRatio || m.followedRatio)) {
            add(result.divertedInflow, m.toLinkId, (send * ((m.divertedRatio ?? 0) + (m.followedRatio ?? 0))) / m.ratio);
          }
          sent += send;
        }
      }
      if (sent > 0) {
        // Take the discharged vehicles from every part of the queue in proportion.
        const keep = Math.max(0, 1 - sent / queue);
        const local = graph.phaseLocals.get(key);
        if (local) local.queuedVeh *= keep;
        for (const id of graph.phaseIncoming.get(key) ?? []) {
          const link = graph.links.get(id) as LinkState;
          const left = link.queuedVeh * (1 - keep);
          if (left > 0) {
            link.queuedVeh -= left;
            add(result.linkOutflow, id, left);
          }
        }
        result.discharged += sent;
        add(result.dischargedByNode, node.id, sent);
      }
      queuedVehSec += (queue - sent) * dtSec;
    }
    result.queuedVehSecByNode.set(node.id, queuedVehSec);
  }

  return result;
}

/**
 * Corridor load from vehicles (R12): 0.6 × occupancy + 0.4 × outflow / capacity,
 * as a percentage in [0, 100]. Node saturation is deliberately not an input.
 * `liveFactor` is the link's own live/free-flow duration ratio (FEAT-001 R12,
 * clamped to [0.7, 2.5] by the caller), applied to that load; 1 = no live data.
 */
export function linkLoadPct(occupancy: number, outflowPerMin: number, capacityVehPerMin: number, liveFactor = 1): number {
  const flowRatio = capacityVehPerMin > 0 ? outflowPerMin / capacityVehPerMin : 0;
  const factor = Number.isFinite(liveFactor) && liveFactor > 0 ? liveFactor : 1;
  return Math.max(0, Math.min(100, (0.6 * occupancy + 0.4 * flowRatio) * factor * 100));
}
