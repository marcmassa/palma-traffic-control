import type { IntersectionNode } from '../../shared/types.js';

/** Average space one queued vehicle takes in a lane, in metres (R1). */
export const VEHICLE_SPACING_M = 7;
/** Tolerance for the sum of a phase's movement ratios (R2). */
export const RATIO_TOLERANCE = 1e-6;

/** Share of a phase's discharge sent to one outgoing link, or to the node's local exit. */
export interface Movement {
  /** `null` = local exit: the vehicles leave the network. */
  toLinkId: string | null;
  ratio: number;
}

export interface PhaseMovements {
  nodeId: string;
  phaseIndex: number;
  movements: Movement[];
}

/** A place that injects vehicles: a gateway or the local streets around a node phase. */
export interface Origin {
  id: string;
  nodeId: string;
  phaseIndex: number;
  /** Link the generated vehicles enter first; without one they join the phase queue. */
  firstLinkId?: string;
}

/** Vehicles per hour generated at an origin (destination = the movement chain). */
export interface OdDemand {
  originId: string;
  vehPerHour: number;
}

/** Static description of a directed link (a corridor). */
export interface LinkSpec {
  id: string;
  fromId: string;
  toId: string;
  fromPhaseIndex: number;
  toPhaseIndex: number;
  lengthMeters: number;
  lanes: number;
  freeFlowSec: number;
  capacityVehPerMin: number;
}

/** Local-street storage of a phase queue (vehicles that did not arrive on a link). */
export interface PhaseLocalSpec {
  nodeId: string;
  phaseIndex: number;
  storageVeh: number;
  /** Vehicles already waiting at construction time. */
  initialQueued?: number;
}

export interface NetworkData {
  nodes: IntersectionNode[];
  links: LinkSpec[];
  movements: PhaseMovements[];
  origins: Origin[];
  demand: OdDemand[];
  phaseLocals?: PhaseLocalSpec[];
}

/** A group of vehicles that entered a link together and reach its stop line together. */
export interface Cohort {
  vehicles: number;
  readyAtSec: number;
}

export interface LinkState extends LinkSpec {
  storageVeh: number;
  /** Travelling vehicles, FIFO by `readyAtSec`. */
  cohorts: Cohort[];
  /** Vehicles on the link that have not reached the stop line. */
  movingVeh: number;
  /** Vehicles at the stop line, part of the target phase queue. */
  queuedVeh: number;
}

export interface PhaseLocalState {
  storageVeh: number;
  queuedVeh: number;
}

export interface OriginState extends Origin {
  vehPerHour: number;
  /** Generated vehicles that could not enter yet (R9). */
  queuedVeh: number;
}

export interface RoadGraph {
  nodes: Map<string, IntersectionNode>;
  links: Map<string, LinkState>;
  /** Key `${nodeId}:${phaseIndex}`. */
  movements: Map<string, Movement[]>;
  /** Node id → ids of links leaving it. */
  outgoing: Map<string, string[]>;
  /** Node id → ids of links entering it. */
  incoming: Map<string, string[]>;
  /** Phase key → ids of links whose stop line feeds that phase. */
  phaseIncoming: Map<string, string[]>;
  /** Phase key → local-street queue. */
  phaseLocals: Map<string, PhaseLocalState>;
  origins: Map<string, OriginState>;
}

export class NetworkDataError extends Error {
  constructor(
    public readonly id: string,
    public readonly reason: string
  ) {
    super(`Invalid network data at "${id}": ${reason}`);
    this.name = 'NetworkDataError';
  }
}

export function phaseKey(nodeId: string, phaseIndex: number): string {
  return `${nodeId}:${phaseIndex}`;
}

/** Storage capacity of a link in vehicles: lanes × length / 7 (R1). */
export function linkStorage(lanes: number, lengthMeters: number): number {
  return (lanes * lengthMeters) / VEHICLE_SPACING_M;
}

function push(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Builds the indexed graph and validates every reference (R1, R2, R3). */
export function buildGraph(data: NetworkData): RoadGraph {
  const nodes = new Map<string, IntersectionNode>();
  for (const node of data.nodes) {
    if (nodes.has(node.id)) throw new NetworkDataError(node.id, 'duplicate node id');
    if (node.phases.length === 0) throw new NetworkDataError(node.id, 'node has no phases');
    nodes.set(node.id, node);
  }

  const hasPhase = (nodeId: string, phaseIndex: number) => {
    const node = nodes.get(nodeId);
    return Boolean(node && Number.isInteger(phaseIndex) && phaseIndex >= 0 && phaseIndex < node.phases.length);
  };

  const links = new Map<string, LinkState>();
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  const phaseIncoming = new Map<string, string[]>();
  for (const spec of data.links) {
    if (links.has(spec.id)) throw new NetworkDataError(spec.id, 'duplicate link id');
    if (!nodes.has(spec.fromId)) throw new NetworkDataError(spec.id, `unknown source node ${spec.fromId}`);
    if (!nodes.has(spec.toId)) throw new NetworkDataError(spec.id, `unknown target node ${spec.toId}`);
    if (!hasPhase(spec.fromId, spec.fromPhaseIndex)) {
      throw new NetworkDataError(spec.id, `unknown source phase ${spec.fromPhaseIndex}`);
    }
    if (!hasPhase(spec.toId, spec.toPhaseIndex)) {
      throw new NetworkDataError(spec.id, `unknown target phase ${spec.toPhaseIndex}`);
    }
    const storageVeh = linkStorage(spec.lanes, spec.lengthMeters);
    if (!(storageVeh > 0) || !Number.isFinite(storageVeh)) {
      throw new NetworkDataError(spec.id, 'link storage must be positive');
    }
    if (!(spec.freeFlowSec > 0)) throw new NetworkDataError(spec.id, 'free-flow time must be positive');
    links.set(spec.id, { ...spec, storageVeh, cohorts: [], movingVeh: 0, queuedVeh: 0 });
    push(outgoing, spec.fromId, spec.id);
    push(incoming, spec.toId, spec.id);
    push(phaseIncoming, phaseKey(spec.toId, spec.toPhaseIndex), spec.id);
  }

  const movements = new Map<string, Movement[]>();
  for (const pm of data.movements) {
    const key = phaseKey(pm.nodeId, pm.phaseIndex);
    if (!nodes.has(pm.nodeId)) throw new NetworkDataError(pm.nodeId, `movement at unknown node (${key})`);
    if (!hasPhase(pm.nodeId, pm.phaseIndex)) throw new NetworkDataError(key, 'movement at unknown phase');
    if (movements.has(key)) throw new NetworkDataError(key, 'duplicate movement list');
    let sum = 0;
    for (const m of pm.movements) {
      if (m.toLinkId !== null) {
        const link = links.get(m.toLinkId);
        if (!link) throw new NetworkDataError(m.toLinkId, `movement of ${key} targets an unknown link`);
        if (link.fromId !== pm.nodeId) {
          throw new NetworkDataError(m.toLinkId, `movement of ${key} targets a link that does not leave ${pm.nodeId}`);
        }
      }
      if (!Number.isFinite(m.ratio) || m.ratio < 0) throw new NetworkDataError(key, 'negative or invalid ratio');
      sum += m.ratio;
    }
    if (Math.abs(sum - 1) > RATIO_TOLERANCE) {
      throw new NetworkDataError(key, `movement ratios sum to ${sum}, expected 1`);
    }
    movements.set(key, pm.movements.map((m) => ({ ...m })));
  }
  for (const node of nodes.values()) {
    for (let i = 0; i < node.phases.length; i++) {
      if (!movements.has(phaseKey(node.id, i))) {
        throw new NetworkDataError(phaseKey(node.id, i), 'phase has no movements');
      }
    }
  }

  const phaseLocals = new Map<string, PhaseLocalState>();
  for (const local of data.phaseLocals ?? []) {
    const key = phaseKey(local.nodeId, local.phaseIndex);
    if (!hasPhase(local.nodeId, local.phaseIndex)) throw new NetworkDataError(key, 'local queue at unknown phase');
    if (!(local.storageVeh > 0)) throw new NetworkDataError(key, 'local storage must be positive');
    phaseLocals.set(key, { storageVeh: local.storageVeh, queuedVeh: Math.max(0, local.initialQueued ?? 0) });
  }

  const origins = new Map<string, OriginState>();
  for (const origin of data.origins) {
    if (origins.has(origin.id)) throw new NetworkDataError(origin.id, 'duplicate origin id');
    if (!nodes.has(origin.nodeId)) throw new NetworkDataError(origin.id, `origin at unknown node ${origin.nodeId}`);
    if (!hasPhase(origin.nodeId, origin.phaseIndex)) throw new NetworkDataError(origin.id, 'origin at unknown phase');
    if (origin.firstLinkId !== undefined) {
      if (!links.has(origin.firstLinkId)) {
        throw new NetworkDataError(origin.firstLinkId, `origin ${origin.id} enters an unknown link`);
      }
    } else if (!phaseLocals.has(phaseKey(origin.nodeId, origin.phaseIndex))) {
      throw new NetworkDataError(origin.id, 'origin without a first link needs a local queue at its phase');
    }
    origins.set(origin.id, { ...origin, vehPerHour: 0, queuedVeh: 0 });
  }
  for (const od of data.demand) {
    const origin = origins.get(od.originId);
    if (!origin) throw new NetworkDataError(od.originId, 'demand for an unknown origin');
    if (!Number.isFinite(od.vehPerHour) || od.vehPerHour < 0) {
      throw new NetworkDataError(od.originId, 'demand must be a non-negative number');
    }
    origin.vehPerHour += od.vehPerHour;
  }

  return { nodes, links, movements, outgoing, incoming, phaseIncoming, phaseLocals, origins };
}
