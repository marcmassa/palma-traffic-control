/**
 * WebSocket protocol v2 (FEAT-007 R9–R11), shared by server and client:
 * static/dynamic split of the state, delta application and reassembly.
 * The server-only `diff` lives in `server/ws/protocol.ts`.
 */
import type {
  DeltaPatch,
  DynamicLink,
  DynamicNode,
  DynamicPanel,
  DynamicPhase,
  DynamicState,
  SimMeta,
  SimulationState,
  StaticLink,
  StaticNetwork,
  StaticNode,
  StaticPanel,
  StaticPhase,
} from './types.js';

export const WS_PROTOCOL_VERSION = 2;
/** Events kept by the client after prepending new ones (the engine keeps 30). */
export const WS_EVENT_LIMIT = 30;

const NODE_STATIC = ['id', 'code', 'name', 'district', 'description', 'kind', 'highwayCode', 'lat', 'lng'] as const;
const PHASE_STATIC = ['id', 'name', 'directionLabel', 'minGreenSeconds', 'maxGreenSeconds'] as const;
const LINK_STATIC = [
  'id',
  'name',
  'highwayCode',
  'scope',
  'fromId',
  'toId',
  'fromPhaseIndex',
  'toPhaseIndex',
  'path',
  'capacityVehPerMin',
  'freeFlowTimeSec',
  'snappedToRoad',
  'liveSpans',
  'liveDurationSec',
  'staticDurationSec',
  'liveDistanceMeters',
  'lengthMeters',
  'lanes',
  'storageVeh',
] as const;
const PANEL_STATIC = [
  'id',
  'code',
  'name',
  'locationName',
  'lat',
  'lng',
  'sourceNodeId',
  'primarySegmentId',
  'primaryLabel',
  'alternativeSegmentId',
  'alternativeLabel',
  'maxDiversionPct',
] as const;

const ENTITY_KEYS = new Set(['intersections', 'segments', 'panels', 'kpis', 'events']);

/**
 * Display precision (design, risks): percentages and seconds to 1, everything
 * else (queues, flows, speeds) to 0.1. Float noise then stops looking like change.
 */
export function roundForDisplay(key: string, value: number): number {
  if (!Number.isFinite(value)) return value;
  if (/(Pct|Seconds|Sec)$/.test(key)) return Math.round(value);
  return Math.round(value * 10) / 10;
}

type Obj = Record<string, unknown>;

/** Splits `source` into its static keys and the rest (dynamic numbers rounded). */
function splitObject(source: Obj, staticKeys: readonly string[], skip: readonly string[] = []): { fixed: Obj; live: Obj } {
  const fixed: Obj = {};
  const live: Obj = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || skip.includes(key)) continue;
    if (staticKeys.includes(key)) fixed[key] = value;
    else live[key] = typeof value === 'number' ? roundForDisplay(key, value) : value;
  }
  return { fixed, live };
}

/** Static network and rounded dynamic state of a full state (R9). */
export function splitState(state: SimulationState): { network: StaticNetwork; dynamic: DynamicState } {
  const network: StaticNetwork = { intersections: [], segments: [], panels: [] };
  const dynamic: DynamicState = {
    intersections: {},
    segments: {},
    panels: {},
    kpis: state.kpis,
    events: state.events,
    meta: {} as SimMeta,
  };
  for (const node of state.intersections) {
    const { fixed, live } = splitObject(node as unknown as Obj, NODE_STATIC, ['phases']);
    const staticPhases: StaticPhase[] = [];
    const livePhases: DynamicPhase[] = [];
    for (const phase of node.phases) {
      const p = splitObject(phase as unknown as Obj, PHASE_STATIC);
      staticPhases.push(p.fixed as unknown as StaticPhase);
      livePhases.push(p.live as unknown as DynamicPhase);
    }
    network.intersections.push({ ...(fixed as unknown as StaticNode), phases: staticPhases });
    dynamic.intersections[node.id] = { ...(live as unknown as DynamicNode), phases: livePhases };
  }
  for (const seg of state.segments) {
    const { fixed, live } = splitObject(seg as unknown as Obj, LINK_STATIC);
    network.segments.push(fixed as unknown as StaticLink);
    dynamic.segments[seg.id] = live as unknown as DynamicLink;
  }
  for (const panel of state.panels) {
    const { fixed, live } = splitObject(panel as unknown as Obj, PANEL_STATIC);
    network.panels.push(fixed as unknown as StaticPanel);
    dynamic.panels[panel.id] = live as unknown as DynamicPanel;
  }
  const meta: Obj = {};
  for (const [key, value] of Object.entries(state)) {
    if (!ENTITY_KEYS.has(key) && value !== undefined) meta[key] = value;
  }
  dynamic.meta = meta as unknown as SimMeta;
  return { network, dynamic };
}

/** Rebuilds the full state the UI renders from the static network and a dynamic state. */
export function composeState(network: StaticNetwork, dynamic: DynamicState): SimulationState {
  return {
    ...(dynamic.meta as SimMeta),
    kpis: dynamic.kpis,
    events: dynamic.events,
    intersections: network.intersections.map((node) => {
      const live = dynamic.intersections[node.id];
      return {
        ...node,
        ...live,
        phases: node.phases.map((phase, i) => ({ ...phase, ...live?.phases?.[i] })),
      } as SimulationState['intersections'][number];
    }),
    segments: network.segments.map((seg) => ({ ...seg, ...dynamic.segments[seg.id] }) as SimulationState['segments'][number]),
    panels: network.panels.map((panel) => ({ ...panel, ...dynamic.panels[panel.id] }) as SimulationState['panels'][number]),
  } as SimulationState;
}

function patchFields<T extends Obj>(target: T, patch: Obj): T {
  const next: Obj = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next as T;
}

function patchEntities<T extends Obj>(current: Record<string, T>, patch?: Record<string, Obj | null>): Record<string, T> {
  if (!patch) return current;
  const next: Record<string, T> = { ...current };
  for (const [id, fields] of Object.entries(patch)) {
    if (fields === null) delete next[id];
    else next[id] = patchFields(next[id] ?? ({} as T), fields);
  }
  return next;
}

/** Applies a delta to a dynamic state without mutating it (R10). */
export function applyPatch(state: DynamicState, patch: DeltaPatch): DynamicState {
  let events = state.events;
  if (patch.eventsAll) events = patch.eventsAll;
  else if (patch.events && patch.events.length > 0) events = [...patch.events, ...state.events].slice(0, WS_EVENT_LIMIT);
  return {
    intersections: patchEntities(state.intersections as unknown as Record<string, Obj>, patch.intersections) as unknown as DynamicState['intersections'],
    segments: patchEntities(state.segments as unknown as Record<string, Obj>, patch.segments) as unknown as DynamicState['segments'],
    panels: patchEntities(state.panels as unknown as Record<string, Obj>, patch.panels) as unknown as DynamicState['panels'],
    kpis: patch.kpis ? patchFields(state.kpis as unknown as Obj, patch.kpis) as unknown as DynamicState['kpis'] : state.kpis,
    events,
    meta: patch.meta ? (patchFields(state.meta as unknown as Obj, patch.meta) as unknown as SimMeta) : state.meta,
  };
}

export function isEmptyPatch(patch: DeltaPatch): boolean {
  return Object.keys(patch).length === 0;
}
