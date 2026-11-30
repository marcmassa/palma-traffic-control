import type { CorridorSegment, DynamicMessagePanel } from '../../shared/types.js';

/**
 * Road vectors: every corridor as a directed edge with a heading, so the
 * autopilot can reason about approaches (which direction feeds a bottleneck)
 * and about alternative paths. BFS walks upstream in layers to find the panels
 * that can act on a bottleneck; DFS enumerates simple alternative paths that
 * avoid the congested corridor.
 */

export type Heading = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

export interface RoadVector {
  segmentId: string;
  from: string;
  to: string;
  /** Unit direction in a local metric frame (x = east, y = north). */
  dx: number;
  dy: number;
  bearingDeg: number;
  heading: Heading;
  lengthM: number;
  travelSec: number;
  loadPct: number;
  capacityVehPerMin: number;
  /** Vehicles per minute the corridor can still absorb. */
  spareVehPerMin: number;
}

export interface RoadVectorGraph {
  vectors: Map<string, RoadVector>;
  out: Map<string, RoadVector[]>;
  in: Map<string, RoadVector[]>;
}

const HEADINGS: Heading[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

function headingOf(bearingDeg: number): Heading {
  return HEADINGS[Math.round(bearingDeg / 45) % 8];
}

/** Splits each corridor into one directed vector from its first to its last point. */
export function buildRoadVectors(segments: CorridorSegment[]): RoadVectorGraph {
  const vectors = new Map<string, RoadVector>();
  const out = new Map<string, RoadVector[]>();
  const inc = new Map<string, RoadVector[]>();

  for (const seg of segments) {
    const a = seg.path[0];
    const b = seg.path[seg.path.length - 1];
    const cos = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
    const x = (b.lng - a.lng) * 111_320 * cos;
    const y = (b.lat - a.lat) * 111_320;
    const norm = Math.hypot(x, y) || 1;
    let lengthM = 0;
    for (let i = 1; i < seg.path.length; i++) {
      const p = seg.path[i - 1];
      const q = seg.path[i];
      const c = Math.cos((((p.lat + q.lat) / 2) * Math.PI) / 180);
      lengthM += Math.hypot((q.lng - p.lng) * 111_320 * c, (q.lat - p.lat) * 111_320);
    }
    const bearingDeg = (Math.atan2(x, y) * 180) / Math.PI + 360;
    const vector: RoadVector = {
      segmentId: seg.id,
      from: seg.fromId,
      to: seg.toId,
      dx: x / norm,
      dy: y / norm,
      bearingDeg: bearingDeg % 360,
      heading: headingOf(bearingDeg % 360),
      lengthM,
      travelSec: Math.max(1, seg.travelTimeSec),
      loadPct: seg.currentLoadPct,
      capacityVehPerMin: seg.capacityVehPerMin,
      spareVehPerMin: Math.max(0, seg.capacityVehPerMin * (1 - seg.currentLoadPct / 100)),
    };
    vectors.set(seg.id, vector);
    if (!out.has(seg.fromId)) out.set(seg.fromId, []);
    if (!inc.has(seg.toId)) inc.set(seg.toId, []);
    out.get(seg.fromId)!.push(vector);
    inc.get(seg.toId)!.push(vector);
  }
  return { vectors, out, in: inc };
}

export interface UpstreamLayer {
  depth: number;
  segmentIds: string[];
}

/**
 * Reverse BFS from a node: layer d holds the corridors whose vehicles reach the
 * node after d+1 corridors. Each corridor appears once, at its shortest depth.
 */
export function bfsUpstream(g: RoadVectorGraph, nodeId: string, maxDepth: number): UpstreamLayer[] {
  const layers: UpstreamLayer[] = [];
  const seenNodes = new Set<string>([nodeId]);
  const seenSegs = new Set<string>();
  let frontier = [nodeId];
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const layer: string[] = [];
    const next: string[] = [];
    for (const n of frontier) {
      for (const v of g.in.get(n) ?? []) {
        if (seenSegs.has(v.segmentId)) continue;
        seenSegs.add(v.segmentId);
        layer.push(v.segmentId);
        if (!seenNodes.has(v.from)) {
          seenNodes.add(v.from);
          next.push(v.from);
        }
      }
    }
    if (layer.length > 0) layers.push({ depth, segmentIds: layer });
    frontier = next;
  }
  return layers;
}

export interface AlternativePath {
  segmentIds: string[];
  travelSec: number;
  /** Lowest spare capacity along the path (veh/min): the bottleneck of the detour. */
  minSpareVehPerMin: number;
  maxLoadPct: number;
}

/**
 * DFS over simple paths from `from` to any node in `targets`, never using
 * `avoidSegmentId` nor passing through `avoidNodeId`. Depth-limited and capped
 * so it stays cheap on the reference network. Results sorted by travel time.
 */
export function dfsAlternatives(
  g: RoadVectorGraph,
  from: string,
  targets: Set<string>,
  avoidSegmentId: string,
  avoidNodeId: string | null,
  maxDepth = 5,
  maxPaths = 12
): AlternativePath[] {
  const found: AlternativePath[] = [];
  const onPath = new Set<string>([from]);
  const stack: RoadVector[] = [];

  function visit(node: string): void {
    if (found.length >= maxPaths) return;
    if (stack.length > 0 && targets.has(node)) {
      found.push({
        segmentIds: stack.map((v) => v.segmentId),
        travelSec: stack.reduce((acc, v) => acc + v.travelSec, 0),
        minSpareVehPerMin: Math.min(...stack.map((v) => v.spareVehPerMin)),
        maxLoadPct: Math.max(...stack.map((v) => v.loadPct)),
      });
      return;
    }
    if (stack.length >= maxDepth) return;
    for (const v of g.out.get(node) ?? []) {
      if (v.segmentId === avoidSegmentId || v.to === avoidNodeId || onPath.has(v.to)) continue;
      onPath.add(v.to);
      stack.push(v);
      visit(v.to);
      stack.pop();
      onPath.delete(v.to);
    }
  }

  visit(from);
  return found.sort((a, b) => a.travelSec - b.travelSec);
}

export interface PromotedRedirection {
  panelId: string;
  congestedSegmentId: string;
  approach: Heading;
  upstreamDepth: number;
  path: AlternativePath;
  primarySec: number;
  savingSec: number;
  diversionPct: number;
}

/**
 * Promotes a redirection on every panel upstream (BFS, ≤ maxDepth) of a
 * congested approach to `bottleneckId`, only when DFS finds a path that starts
 * with the panel's alternative corridor, rejoins the network after the
 * bottleneck, saves at least 10 % and 60 s, and has spare capacity. The share
 * is capped so the detour takes at most 80 % of its tightest spare capacity.
 */
export function promoteRedirections(
  g: RoadVectorGraph,
  bottleneckId: string,
  panels: DynamicMessagePanel[],
  maxDepth = 3,
  /** Saturation of the bottleneck node: queues build at the stop line, not on the link. */
  bottleneckSaturationPct = 0
): PromotedRedirection[] {
  const congestion = (v: RoadVector) => Math.max(v.loadPct, bottleneckSaturationPct);
  const inbound = (g.in.get(bottleneckId) ?? []).filter((v) => congestion(v) >= 60);
  if (inbound.length === 0) return [];
  const exits = new Set((g.out.get(bottleneckId) ?? []).map((v) => v.to));
  if (exits.size === 0) return [];

  const depthOfSeg = new Map<string, number>();
  for (const layer of bfsUpstream(g, bottleneckId, maxDepth)) {
    for (const id of layer.segmentIds) depthOfSeg.set(id, layer.depth);
  }

  const promoted: PromotedRedirection[] = [];
  for (const panel of panels) {
    const primary = g.vectors.get(panel.primarySegmentId);
    const alt = g.vectors.get(panel.alternativeSegmentId);
    const depth = depthOfSeg.get(panel.primarySegmentId);
    if (!primary || !alt || depth === undefined) continue;

    // The congested approach this panel feeds: the inbound vector reached from its primary.
    const congested =
      inbound.find((v) => v.segmentId === panel.primarySegmentId) ??
      [...inbound].sort((a, b) => b.loadPct - a.loadPct)[0];

    const alternatives = dfsAlternatives(
      g,
      primary.from,
      exits,
      congested.segmentId,
      bottleneckId
    ).filter((p) => p.segmentIds[0] === alt.segmentId);
    const best = alternatives[0];
    if (!best) continue;

    // Primary time: primary corridor + rest of the way through the bottleneck to an exit.
    const viaBottleneck = dfsAlternatives(g, primary.from, exits, '', null).filter((p) =>
      p.segmentIds.includes(congested.segmentId)
    )[0];
    const primarySec = viaBottleneck?.travelSec ?? primary.travelSec + congested.travelSec;
    const savingSec = primarySec - best.travelSec;
    if (savingSec < 60 || savingSec < primarySec * 0.1 || best.minSpareVehPerMin <= 0) continue;

    // Flow reaching the panel (veh/min): at least 30 % of the primary's capacity.
    const primaryFlow = Math.max(1, primary.capacityVehPerMin * Math.max(0.3, primary.loadPct / 100));
    const capPct = ((0.8 * best.minSpareVehPerMin) / primaryFlow) * 100;
    const needPct = Math.min(100, (congestion(congested) - 70) * 2.5);
    const diversionPct = Math.round(Math.max(0, Math.min(panel.maxDiversionPct, capPct, needPct)));
    if (diversionPct < 5) continue;

    promoted.push({
      panelId: panel.id,
      congestedSegmentId: congested.segmentId,
      approach: congested.heading,
      upstreamDepth: depth,
      path: best,
      primarySec,
      savingSec,
      diversionPct,
    });
  }
  return promoted.sort((a, b) => b.savingSec - a.savingSec);
}
