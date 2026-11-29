/**
 * Small networks for the FEAT-004 tests (router, incidents, planner, engine).
 * Not used by the running server.
 */
import type { CorridorSegment, DynamicMessagePanel, IntersectionNode } from '../../shared/types.js';
import type { LinkSpec, NetworkData, PhaseMovements } from '../network/graph.js';
import type { SeedInput } from '../network/seed.js';

export function testNode(
  id: string,
  opts: { lat?: number; lng?: number; outflowPerMin?: number; inflowPerMin?: number; kind?: IntersectionNode['kind'] } = {}
): IntersectionNode {
  return {
    id,
    code: id.toUpperCase(),
    name: id,
    district: 'test',
    description: '',
    kind: opts.kind ?? 'urban-signal',
    lat: opts.lat ?? 39.57,
    lng: opts.lng ?? 2.65,
    isBottleneck: false,
    saturationPct: 0,
    avgWaitSeconds: 0,
    totalQueue: 0,
    activePhaseIndex: 0,
    signalColor: 'GREEN',
    remainingSeconds: 100_000,
    cycleOffsetSeconds: 0,
    flushRemainingSeconds: 0,
    phases: [
      {
        id: `${id}-p0`,
        name: 'P0',
        directionLabel: '',
        greenSeconds: 100_000,
        minGreenSeconds: 10,
        maxGreenSeconds: 100_000,
        queueVehicles: 0,
        inflowPerMin: opts.inflowPerMin ?? 0,
        outflowPerMin: opts.outflowPerMin ?? 60,
      },
    ],
  };
}

export function testLink(id: string, fromId: string, toId: string, freeFlowSec: number, extra: Partial<LinkSpec> = {}): LinkSpec {
  return {
    id,
    fromId,
    toId,
    fromPhaseIndex: 0,
    toPhaseIndex: 0,
    lengthMeters: freeFlowSec * 13.3,
    lanes: 2,
    freeFlowSec,
    capacityVehPerMin: 30,
    ...extra,
  };
}

/** NetworkData with equal movement shares onto every outgoing link (and a 10 % local exit). */
export function networkOf(nodeIds: string[], links: LinkSpec[]): NetworkData {
  const nodes = nodeIds.map((id) => testNode(id));
  const movements: PhaseMovements[] = nodeIds.map((id) => {
    const out = links.filter((l) => l.fromId === id);
    const exit = out.length === 0 ? 1 : 0.1;
    return {
      nodeId: id,
      phaseIndex: 0,
      movements: [...out.map((l) => ({ toLinkId: l.id, ratio: (1 - exit) / out.length })), { toLinkId: null, ratio: exit }],
    };
  });
  return { nodes, links, movements, origins: [], demand: [] };
}

/** Deterministic pseudo-random number in [0, 1) from an integer. */
function hash01(n: number): number {
  let x = (n * 2654435761) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x45d9f3b) >>> 0;
  x ^= x >>> 16;
  return x / 4294967296;
}

/**
 * A rows × cols grid of nodes `n<r>_<c>`. `oneWay` alternates street directions
 * (Manhattan style); otherwise every neighbour pair has both directions.
 * Free-flow times vary between 40 and 80 s.
 */
export function gridNetwork(rows: number, cols: number, oneWay = false): NetworkData {
  const ids: string[] = [];
  const links: LinkSpec[] = [];
  const nid = (r: number, c: number) => `n${r}_${c}`;
  let seq = 0;
  const add = (a: string, b: string) => {
    const ff = 40 + Math.round(hash01(++seq) * 40);
    links.push(testLink(`${a}>${b}`, a, b, ff));
  };
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) ids.push(nid(r, c));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (c + 1 < cols) {
        if (!oneWay || r % 2 === 0 || r === 0 || r === rows - 1) add(nid(r, c), nid(r, c + 1));
        if (!oneWay || r % 2 === 1 || r === 0 || r === rows - 1) add(nid(r, c + 1), nid(r, c));
      }
      if (r + 1 < rows) {
        if (!oneWay || c % 2 === 0 || c === 0 || c === cols - 1) add(nid(r, c), nid(r + 1, c));
        if (!oneWay || c % 2 === 1 || c === 0 || c === cols - 1) add(nid(r + 1, c), nid(r, c));
      }
    }
  }
  return networkOf(ids, links);
}

function segment(
  id: string,
  fromId: string,
  toId: string,
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  capacityVehPerMin: number,
  via?: { lat: number; lng: number }
): CorridorSegment {
  return {
    id,
    name: `Via ${id}`,
    scope: 'urban',
    fromId,
    toId,
    fromPhaseIndex: 0,
    toPhaseIndex: 0,
    path: via ? [from, via, to] : [from, to],
    capacityVehPerMin,
    currentLoadPct: 0,
    avgSpeedKmh: 48,
    travelTimeSec: 60,
    freeFlowTimeSec: 60,
  };
}

export function testPanel(
  id: string,
  sourceNodeId: string,
  primarySegmentId: string,
  alternativeSegmentId: string,
  autoBalance: boolean
): DynamicMessagePanel {
  return {
    id,
    code: id.toUpperCase(),
    name: id,
    locationName: id,
    lat: 39.57,
    lng: 2.65,
    sourceNodeId,
    primarySegmentId,
    primaryLabel: `Primary ${primarySegmentId}`,
    alternativeSegmentId,
    alternativeLabel: `Alt ${alternativeSegmentId}`,
    diversionPct: 0,
    maxDiversionPct: 75,
    recommendedDiversionPct: 0,
    autoBalance,
    activeMessage: 'CIRCULACIÓ NORMAL',
  };
}

/**
 * Engine network with two panels feeding one target link `x-t` (S1 → X → T,
 * S2 → X → T) and a shared bypass through B (S1 → B → T, S2 → B → T).
 * Sources have high local demand; the bypass has spare capacity.
 */
export function twoPanelSeed(autoBalance: boolean): SeedInput {
  const p = {
    s1: { lat: 39.56, lng: 2.6 },
    s2: { lat: 39.58, lng: 2.6 },
    x: { lat: 39.57, lng: 2.615 },
    b: { lat: 39.57, lng: 2.6 },
    t: { lat: 39.57, lng: 2.64 },
  };
  const intersections = [
    testNode('s1', { ...p.s1, inflowPerMin: 40, outflowPerMin: 80 }),
    testNode('s2', { ...p.s2, inflowPerMin: 40, outflowPerMin: 80 }),
    testNode('x', { ...p.x, outflowPerMin: 80 }),
    testNode('b', { ...p.b, outflowPerMin: 200 }),
    testNode('t', { ...p.t, outflowPerMin: 200 }),
  ];
  const segments = [
    segment('s1-x', 's1', 'x', p.s1, p.x, 40),
    segment('s2-x', 's2', 'x', p.s2, p.x, 40),
    segment('x-t', 'x', 't', p.x, p.t, 30),
    segment('s1-b', 's1', 'b', p.s1, p.b, 200),
    segment('s2-b', 's2', 'b', p.s2, p.b, 200),
    segment('b-t', 'b', 't', p.b, p.t, 200, { lat: 39.575, lng: 2.62 }),
  ];
  const panels = [
    testPanel('pmv-s1', 's1', 's1-x', 's1-b', autoBalance),
    testPanel('pmv-s2', 's2', 's2-x', 's2-b', autoBalance),
  ];
  return {
    intersections,
    segments,
    panels,
    overrides: { exitShare: { 's1:0': 0.05, 's2:0': 0.05, 'x:0': 0.05, 'b:0': 0.05 } },
  };
}

/**
 * Engine network for the route-following share: panel PMV-S at S feeds the
 * target `x-t` (S → X → T); the advertised alternative has three links
 * S → A → C → T, and A and C also branch off the route (A → D, C → E), so
 * default turning ratios send only part of the diverted traffic along it.
 */
export function routeFollowSeed(): SeedInput {
  const p = {
    s: { lat: 39.57, lng: 2.6 },
    x: { lat: 39.57, lng: 2.61 },
    t: { lat: 39.57, lng: 2.62 },
    a: { lat: 39.575, lng: 2.605 },
    c: { lat: 39.575, lng: 2.615 },
    d: { lat: 39.58, lng: 2.605 },
    e: { lat: 39.58, lng: 2.615 },
  };
  const intersections = [
    testNode('s', { ...p.s, inflowPerMin: 40, outflowPerMin: 80 }),
    testNode('x', { ...p.x, outflowPerMin: 80 }),
    testNode('a', { ...p.a, outflowPerMin: 200 }),
    testNode('c', { ...p.c, outflowPerMin: 200 }),
    testNode('t', { ...p.t, outflowPerMin: 200 }),
    testNode('d', { ...p.d, outflowPerMin: 200 }),
    testNode('e', { ...p.e, outflowPerMin: 200 }),
  ];
  const segments = [
    segment('s-x', 's', 'x', p.s, p.x, 40),
    segment('x-t', 'x', 't', p.x, p.t, 30),
    segment('s-a', 's', 'a', p.s, p.a, 200),
    segment('a-c', 'a', 'c', p.a, p.c, 200),
    segment('c-t', 'c', 't', p.c, p.t, 200),
    segment('a-d', 'a', 'd', p.a, p.d, 200),
    segment('c-e', 'c', 'e', p.c, p.e, 200),
  ];
  const panels = [testPanel('pmv-s', 's', 's-x', 's-a', false)];
  return { intersections, segments, panels, overrides: { exitShare: { 's:0': 0.05, 'a:0': 0.05, 'c:0': 0.05 } } };
}

/**
 * Engine network for FEAT-012 (area-aware diversion): panel PMV-S at S feeds a
 * congested area X → Y (both saturated, short links of low capacity) on its way
 * to T; a bypass S → B → T with spare capacity avoids both area nodes and rejoins
 * at T. A second approach S → C → Y enters the area at Y (not a bypass).
 */
export function areaBypassSeed(): SeedInput {
  const p = {
    s: { lat: 39.57, lng: 2.6 },
    x: { lat: 39.57, lng: 2.61 },
    y: { lat: 39.57, lng: 2.62 },
    t: { lat: 39.57, lng: 2.63 },
    b: { lat: 39.58, lng: 2.615 },
    c: { lat: 39.565, lng: 2.61 },
  };
  const intersections = [
    testNode('s', { ...p.s, inflowPerMin: 60, outflowPerMin: 200 }),
    testNode('x', { ...p.x, outflowPerMin: 12 }),
    testNode('y', { ...p.y, outflowPerMin: 12 }),
    testNode('t', { ...p.t, outflowPerMin: 200 }),
    testNode('b', { ...p.b, outflowPerMin: 200 }),
    testNode('c', { ...p.c, outflowPerMin: 200 }),
  ];
  const segments = [
    segment('s-x', 's', 'x', p.s, p.x, 60),
    segment('x-y', 'x', 'y', p.x, p.y, 8),
    segment('y-t', 'y', 't', p.y, p.t, 8),
    segment('s-c', 's', 'c', p.s, p.c, 60),
    segment('c-y', 'c', 'y', p.c, p.y, 60),
    segment('s-b', 's', 'b', p.s, p.b, 200),
    segment('b-t', 'b', 't', p.b, p.t, 200),
  ];
  const panels = [testPanel('pmv-s', 's', 's-x', 's-b', false)];
  return {
    intersections,
    segments,
    panels,
    overrides: { exitShare: { 's:0': 0.04, 'x:0': 0.05, 'y:0': 0.05, 'c:0': 0.05, 'b:0': 0.05 } },
  };
}
