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
/**
 * Calibration (FEAT-002 Q1, resolved): share of a phase's MVP inflow that is always
 * seeded as local demand, even when corridors are expected to bring all of it.
 */
export const LOCAL_DEMAND_FLOOR_SHARE = 0.12;

export interface SeedOverrides {
  /** Lanes per corridor id. */
  lanes?: Record<string, number>;
  /** Local exit share per phase key `${nodeId}:${phaseIndex}`. */
  exitShare?: Record<string, number>;
  /**
   * The phases' `inflowPerMin` are total arrival rates that already include corridor
   * arrivals (true for the FEAT-001 Palma data). Local demand is then seeded net of the
   * expected corridor arrivals (`netLocalDemandPerMin`). Default false: `inflowPerMin`
   * is the local demand itself (hand-built networks).
   */
  inflowIncludesCorridors?: boolean;
  /** Scale of every phase's `inflowPerMin` before local demand is seeded (default 1). */
  demandScale?: number;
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

function validScale(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 1;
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

  const scale = validScale(overrides?.demandScale);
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
      demand.push({ originId, vehPerHour: phase.inflowPerMin * scale * 60 });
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

  // Calibration (FEAT-002 Q1): MVP inflows already include corridor arrivals.
  if (overrides?.inflowIncludesCorridors) {
    const local = netLocalDemandPerMin(intersections, links, movements, scale);
    for (const d of demand) d.vehPerHour = (local.get(d.originId) ?? 0) * 60;
  }

  return { nodes: intersections, links, movements, origins, demand, phaseLocals };
}

/**
 * Calibration (FEAT-002 Q1, resolved): local demand per phase, net of corridor arrivals.
 *
 * The MVP `inflowPerMin` of a phase, times `demandScale`, is its total arrival rate I_p,
 * and part of it already comes in on corridors; seeding all of it as local demand counted
 * those vehicles twice. With every phase discharging its own arrival rate at steady state,
 * the corridor arrivals into phase p are
 *   A_p = Σ_{links l ending at p} I_{from(l)} · r(from(l) → l).
 * Where A_p > (1 − f) · I_p (f = LOCAL_DEMAND_FLOOR_SHARE) the heuristic turning ratios
 * send more traffic down the corridors than the phase receives in the MVP data (e.g. five
 * corridors merging at Porta des Camp). The ratios of those incoming movements are then
 * scaled by k_p = (1 − f) · I_p / A_p and the removed share leaves the network at the
 * upstream phase (its local exit), so every ratio set still sums to 1. Finally
 *   d_p = I_p − k_p · A_p ≥ f · I_p
 * is the seeded local demand, so each phase's steady-state arrival rate is exactly I_p
 * and every phase keeps at least a share f of local traffic. Mutates `movements`.
 */
export function netLocalDemandPerMin(
  intersections: IntersectionNode[],
  links: LinkSpec[],
  movements: PhaseMovements[],
  demandScale = 1
): Map<string, number> {
  const scale = validScale(demandScale);
  const inflow = new Map<string, number>();
  for (const node of intersections) {
    node.phases.forEach((phase, i) => inflow.set(phaseKey(node.id, i), Math.max(0, phase.inflowPerMin) * scale));
  }
  const linkById = new Map(links.map((l) => [l.id, l]));
  const target = (m: Movement): string | undefined => {
    if (m.toLinkId === null) return undefined;
    const link = linkById.get(m.toLinkId);
    return link ? phaseKey(link.toId, link.toPhaseIndex) : undefined;
  };
  const arrivalsFor = (): Map<string, number> => {
    const a = new Map<string, number>();
    for (const pm of movements) {
      const from = inflow.get(phaseKey(pm.nodeId, pm.phaseIndex)) ?? 0;
      for (const m of pm.movements) {
        const to = target(m);
        if (to !== undefined && m.ratio > 0) a.set(to, (a.get(to) ?? 0) + from * m.ratio);
      }
    }
    return a;
  };

  const arrivals = arrivalsFor();
  const keep = new Map<string, number>();
  for (const [key, a] of arrivals) {
    const allowed = (1 - LOCAL_DEMAND_FLOOR_SHARE) * (inflow.get(key) ?? 0);
    if (a > allowed) keep.set(key, a > 0 ? allowed / a : 0);
  }
  if (keep.size > 0) {
    for (const pm of movements) {
      let removed = 0;
      for (const m of pm.movements) {
        const k = keep.get(target(m) ?? '');
        if (k === undefined || !(m.ratio > 0)) continue;
        removed += m.ratio * (1 - k);
        m.ratio *= k;
      }
      if (removed <= 0) continue;
      const exit = pm.movements.find((m) => m.toLinkId === null);
      if (exit) exit.ratio += removed;
      else pm.movements.push({ toLinkId: null, ratio: removed });
    }
  }

  const balanced = keep.size > 0 ? arrivalsFor() : arrivals;
  const local = new Map<string, number>();
  for (const node of intersections) {
    node.phases.forEach((_, i) => {
      const key = phaseKey(node.id, i);
      const flowIn = inflow.get(key) ?? 0;
      local.set(localOriginId(node.id, i), Math.max(LOCAL_DEMAND_FLOOR_SHARE * flowIn, flowIn - (balanced.get(key) ?? 0)));
    });
  }
  return local;
}
