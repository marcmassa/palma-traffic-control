import type { CorridorSegment, DynamicMessagePanel, IntersectionNode, LatLng } from '../../shared/types.js';
import type { LinkSpec, Movement, NetworkData, OdDemand, Origin, PhaseLocalSpec, PhaseMovements } from './graph.js';
import { phaseKey } from './graph.js';

/**
 * Heuristic seeding of the flow model from the FEAT-001 network data (design, Q1).
 * Real turning ratios and OD volumes are not available; FEAT-008 calibrates them.
 */
export const URBAN_LANES = 2;
export const HIGHWAY_LANES = 3;
export const URBAN_FREE_FLOW_KMH = 48;
export const HIGHWAY_FREE_FLOW_KMH = 90;
export const URBAN_EXIT_SHARE = 0.35;
export const GATEWAY_EXIT_SHARE = 0.15;
/** Local-street storage behind each phase stop line (vehicles not arriving on a corridor). */
export const LOCAL_STORAGE_VEH = 85;

export interface SeedOverrides {
  /** Lanes per corridor id. */
  lanes?: Record<string, number>;
  /** Local exit share per phase key `${nodeId}:${phaseIndex}`. */
  exitShare?: Record<string, number>;
}

export interface SeedInput {
  intersections: IntersectionNode[];
  segments: CorridorSegment[];
  panels?: DynamicMessagePanel[];
  overrides?: SeedOverrides;
}

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(a: LatLng, b: LatLng): number {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLng = (b.lng - a.lng) * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function pathLengthMeters(path: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += haversineMeters(path[i - 1], path[i]);
  return total;
}

export function isHighway(seg: CorridorSegment): boolean {
  return Boolean(seg.highwayCode) || seg.scope === 'island';
}

export function seedLink(seg: CorridorSegment, overrides?: SeedOverrides): LinkSpec {
  const lengthMeters = pathLengthMeters(seg.path);
  const highway = isHighway(seg);
  const lanes = overrides?.lanes?.[seg.id] ?? seg.lanes ?? (highway ? HIGHWAY_LANES : URBAN_LANES);
  const speedMs = ((highway ? HIGHWAY_FREE_FLOW_KMH : URBAN_FREE_FLOW_KMH) * 1000) / 3600;
  return {
    id: seg.id,
    fromId: seg.fromId,
    toId: seg.toId,
    fromPhaseIndex: seg.fromPhaseIndex,
    toPhaseIndex: seg.toPhaseIndex,
    lengthMeters,
    lanes,
    freeFlowSec: lengthMeters / speedMs,
    capacityVehPerMin: seg.capacityVehPerMin,
  };
}

/** Origin id of the local streets feeding a phase. */
export function localOriginId(nodeId: string, phaseIndex: number): string {
  return `local:${nodeId}:${phaseIndex}`;
}

/** Derives links, movements, local origins and OD demand from the FEAT-001 data (R1, R4, R5). */
export function seedNetwork(input: SeedInput): NetworkData {
  const { intersections, segments, panels = [], overrides } = input;
  const links = segments.map((seg) => seedLink(seg, overrides));

  const leaving = new Map<string, string[]>();
  for (const seg of segments) {
    const key = phaseKey(seg.fromId, seg.fromPhaseIndex);
    const list = leaving.get(key);
    if (list) list.push(seg.id);
    else leaving.set(key, [seg.id]);
  }

  const movements: PhaseMovements[] = [];
  const origins: Origin[] = [];
  const demand: OdDemand[] = [];
  const phaseLocals: PhaseLocalSpec[] = [];
  for (const node of intersections) {
    node.phases.forEach((phase, phaseIndex) => {
      const key = phaseKey(node.id, phaseIndex);
      const out = leaving.get(key) ?? [];
      const defaultExit = node.kind === 'island-gateway' ? GATEWAY_EXIT_SHARE : URBAN_EXIT_SHARE;
      const exitShare = out.length === 0 ? 1 : (overrides?.exitShare?.[key] ?? defaultExit);
      const list: Movement[] = out.map((toLinkId) => ({ toLinkId, ratio: (1 - exitShare) / out.length }));
      if (exitShare > 0) list.push({ toLinkId: null, ratio: exitShare });
      movements.push({ nodeId: node.id, phaseIndex, movements: list });

      const originId = localOriginId(node.id, phaseIndex);
      origins.push({ id: originId, nodeId: node.id, phaseIndex });
      demand.push({ originId, vehPerHour: phase.inflowPerMin * 60 });
      phaseLocals.push({
        nodeId: node.id,
        phaseIndex,
        storageVeh: LOCAL_STORAGE_VEH,
        initialQueued: Math.min(LOCAL_STORAGE_VEH, phase.queueVehicles),
      });
    });
  }

  // A PMV panel needs a movement onto its alternative link in its source phase (R13).
  const segById = new Map(segments.map((s) => [s.id, s]));
  for (const panel of panels) {
    const primary = segById.get(panel.primarySegmentId);
    const alternative = segById.get(panel.alternativeSegmentId);
    if (!primary || !alternative || alternative.fromId !== panel.sourceNodeId) continue;
    const pm = movements.find((m) => m.nodeId === panel.sourceNodeId && m.phaseIndex === primary.fromPhaseIndex);
    if (pm && !pm.movements.some((m) => m.toLinkId === alternative.id)) {
      pm.movements.push({ toLinkId: alternative.id, ratio: 0 });
    }
  }

  return { nodes: intersections, links, movements, origins, demand, phaseLocals };
}
