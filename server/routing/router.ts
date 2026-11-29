import type { Route } from '../../shared/types.js';
import type { LinkState, RoadGraph } from '../network/graph.js';

/** Live travel times older than this are ignored in favour of the simulated time (R3). */
export const LIVE_MAX_AGE_SEC = 15 * 60;
/** Two returned routes never share more than this share of their length (R2). */
export const MAX_OVERLAP = 0.8;
/** Upper bound of Yen paths generated per query, accepted or filtered (R16). */
export const MAX_YEN_PATHS = 60;

/** Inputs of one link's cost: free-flow time, an optional live factor with its age, the simulated time. */
export interface LinkCostInput {
  freeFlowSec: number;
  /** Live delay factor (live / free-flow travel time), from Google or fusion. */
  liveFactor?: number;
  /** Age of the live factor in seconds; missing = no live data. */
  liveAgeSec?: number;
  /** Simulated travel time of the link (load model). */
  simSec?: number;
  /** Link closed by an incident (R4). */
  closed?: boolean;
}

/**
 * Cost of a link in seconds (R3, R4): ∞ when closed; free-flow × live factor while
 * the live data is younger than 15 min; otherwise the simulated travel time.
 */
export function linkCostSec(input: LinkCostInput): number {
  if (input.closed) return Number.POSITIVE_INFINITY;
  const live =
    input.liveFactor !== undefined &&
    Number.isFinite(input.liveFactor) &&
    input.liveFactor > 0 &&
    input.liveAgeSec !== undefined &&
    input.liveAgeSec >= 0 &&
    input.liveAgeSec < LIVE_MAX_AGE_SEC;
  if (live) return input.freeFlowSec * (input.liveFactor as number);
  const sim = input.simSec;
  return sim !== undefined && Number.isFinite(sim) && sim > 0 ? sim : input.freeFlowSec;
}

/** Cost function of a query: seconds to traverse a link, `Infinity` = unusable. */
export type LinkCost = (linkId: string) => number;

/** Binary min-heap keyed by a number. */
class MinHeap<T> {
  private items: { key: number; value: T }[] = [];
  get size(): number {
    return this.items.length;
  }
  push(key: number, value: T): void {
    const a = this.items;
    a.push({ key, value });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].key <= a[i].key) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): { key: number; value: T } | undefined {
    const a = this.items;
    if (a.length === 0) return undefined;
    const top = a[0];
    const last = a.pop() as { key: number; value: T };
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].key < a[m].key) m = l;
        if (r < a.length && a[r].key < a[m].key) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Dijkstra from `from` to `to` over finite-cost links; `bannedLinks` and
 * `bannedNodes` are skipped (Yen's spur search). Returns link ids or null.
 */
export function shortestPath(
  g: RoadGraph,
  from: string,
  to: string,
  cost: LinkCost,
  bannedLinks?: ReadonlySet<string>,
  bannedNodes?: ReadonlySet<string>
): string[] | null {
  if (!g.nodes.has(from) || !g.nodes.has(to)) return null;
  if (from === to) return [];
  const dist = new Map<string, number>([[from, 0]]);
  const via = new Map<string, string>();
  const done = new Set<string>();
  const heap = new MinHeap<string>();
  heap.push(0, from);
  while (heap.size > 0) {
    const { key: d, value: node } = heap.pop() as { key: number; value: string };
    if (done.has(node)) continue;
    done.add(node);
    if (node === to) break;
    for (const linkId of g.outgoing.get(node) ?? []) {
      if (bannedLinks?.has(linkId)) continue;
      const link = g.links.get(linkId) as LinkState;
      if (bannedNodes?.has(link.toId) || done.has(link.toId)) continue;
      const c = cost(linkId);
      if (!Number.isFinite(c) || c < 0) continue;
      const nd = d + c;
      if (nd < (dist.get(link.toId) ?? Number.POSITIVE_INFINITY)) {
        dist.set(link.toId, nd);
        via.set(link.toId, linkId);
        heap.push(nd, link.toId);
      }
    }
  }
  if (!done.has(to)) return null;
  const path: string[] = [];
  let node = to;
  while (node !== from) {
    const linkId = via.get(node) as string;
    path.push(linkId);
    node = (g.links.get(linkId) as LinkState).fromId;
  }
  return path.reverse();
}

function pathCost(linkIds: readonly string[], cost: LinkCost): number {
  let total = 0;
  for (const id of linkIds) total += cost(id);
  return total;
}

function pathLength(g: RoadGraph, linkIds: readonly string[]): number {
  let total = 0;
  for (const id of linkIds) total += g.links.get(id)?.lengthMeters ?? 0;
  return total;
}

/** Share of the shorter route's length that both routes use (R2). */
export function routeOverlap(g: RoadGraph, a: readonly string[], b: readonly string[]): number {
  const inB = new Set(b);
  let shared = 0;
  for (const id of a) if (inB.has(id)) shared += g.links.get(id)?.lengthMeters ?? 0;
  const shorter = Math.min(pathLength(g, a), pathLength(g, b));
  return shorter > 0 ? shared / shorter : 0;
}

/** Stable short id of a link sequence. */
export function routeId(linkIds: readonly string[]): string {
  let h = 0x811c9dc5;
  const text = linkIds.join('>');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `route-${h.toString(36)}`;
}

export interface RouteOptions {
  /** Display name of a link (default: the link id). */
  nameOf?: (linkId: string) => string;
  /** Nodes no returned route may enter or leave (FEAT-012 R2: a congested area). */
  excludeNodeIds?: ReadonlySet<string>;
}

/** Builds the wire `Route` of a link sequence; its name is the longest link's name. */
export function toRoute(g: RoadGraph, linkIds: readonly string[], cost: LinkCost, opts: RouteOptions = {}): Route {
  let freeFlowSec = 0;
  let longest = '';
  let longestM = -1;
  for (const id of linkIds) {
    const link = g.links.get(id) as LinkState;
    freeFlowSec += link.freeFlowSec;
    if (link.lengthMeters > longestM) {
      longestM = link.lengthMeters;
      longest = id;
    }
  }
  return {
    id: routeId(linkIds),
    linkIds: [...linkIds],
    liveSec: Math.round(pathCost(linkIds, cost) * 10) / 10,
    freeFlowSec: Math.round(freeFlowSec * 10) / 10,
    lengthM: Math.round(pathLength(g, linkIds)),
    name: longest ? (opts.nameOf ? opts.nameOf(longest) : longest) : '',
  };
}

/**
 * Yen's k loopless shortest routes (R1), ordered by cost, skipping any route that
 * shares more than 80 % of its length with one already returned (R2). Links of
 * infinite cost (closed, R4) are never used, nor any node in `opts.excludeNodeIds`.
 */
export function kShortestRoutes(
  g: RoadGraph,
  from: string,
  to: string,
  k: number,
  baseCost: LinkCost,
  opts: RouteOptions = {}
): Route[] {
  if (k < 1 || from === to) return [];
  const excluded = opts.excludeNodeIds;
  if (excluded?.has(from) || excluded?.has(to)) return [];
  // An excluded node is unreachable: every link into or out of it costs ∞ (FEAT-012 R2).
  const cost: LinkCost =
    excluded && excluded.size > 0
      ? (id) => {
          const link = g.links.get(id);
          if (!link || excluded.has(link.toId) || excluded.has(link.fromId)) return Number.POSITIVE_INFINITY;
          return baseCost(id);
        }
      : baseCost;
  const first = shortestPath(g, from, to, cost);
  if (!first) return [];

  const generated: string[][] = [first];
  const accepted: string[][] = [first];
  const seen = new Set<string>([first.join('>')]);
  const candidates = new MinHeap<string[]>();

  while (accepted.length < k && generated.length < MAX_YEN_PATHS) {
    const prev = generated[generated.length - 1];
    // Spur from every node of the previous path (Yen).
    let spurNode = from;
    const rootNodes = new Set<string>();
    for (let i = 0; i < prev.length; i++) {
      const root = prev.slice(0, i);
      const bannedLinks = new Set<string>();
      for (const p of generated) {
        if (p.length > i && root.every((id, j) => p[j] === id)) bannedLinks.add(p[i]);
      }
      rootNodes.add(spurNode);
      const bannedNodes = new Set(rootNodes);
      bannedNodes.delete(spurNode);
      const spur = shortestPath(g, spurNode, to, cost, bannedLinks, bannedNodes);
      if (spur) {
        const total = [...root, ...spur];
        const key = total.join('>');
        if (!seen.has(key)) {
          seen.add(key);
          candidates.push(pathCost(total, cost), total);
        }
      }
      spurNode = (g.links.get(prev[i]) as LinkState).toId;
    }
    const next = candidates.pop();
    if (!next) break;
    generated.push(next.value);
    if (accepted.every((a) => routeOverlap(g, a, next.value) <= MAX_OVERLAP)) accepted.push(next.value);
  }

  return accepted.map((ids) => toRoute(g, ids, cost, opts));
}
