import type { SimulationState } from '../../shared/types.js';
import type { LinkState, RoadGraph } from '../network/graph.js';
import { phaseKey } from '../network/graph.js';

/**
 * Congested area of a bottleneck (FEAT-012 R1) and the through share of a
 * primary route across it (R4).
 */

/** A node joins the area at this saturation (%) or above. */
export const AREA_SATURATION_PCT = 72;
/** A node joins the area within this many links of the bottleneck (either direction). */
export const AREA_HOPS = 2;

export interface CongestedArea {
  bottleneckId: string;
  nodeIds: Set<string>;
  /** Nodes outside the area entered by a link leaving an area node, sorted. */
  rejoinNodeIds: string[];
}

/**
 * The bottleneck plus every node within `hops` links of it (incoming or
 * outgoing, whatever their saturation in between) whose saturation is at least
 * `satThreshold` % in the current state (R1).
 */
export function congestedArea(
  state: Pick<SimulationState, 'intersections'>,
  g: RoadGraph,
  bottleneckId: string,
  satThreshold = AREA_SATURATION_PCT,
  hops = AREA_HOPS
): CongestedArea {
  const sat = new Map(state.intersections.map((n) => [n.id, n.saturationPct]));
  const nodeIds = new Set<string>([bottleneckId]);
  const seen = new Set<string>([bottleneckId]);
  let frontier = [bottleneckId];
  for (let depth = 0; depth < hops && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      const neighbours = [
        ...(g.outgoing.get(id) ?? []).map((l) => (g.links.get(l) as LinkState).toId),
        ...(g.incoming.get(id) ?? []).map((l) => (g.links.get(l) as LinkState).fromId),
      ];
      for (const n of neighbours) {
        if (seen.has(n)) continue;
        seen.add(n);
        next.push(n);
        if ((sat.get(n) ?? 0) >= satThreshold) nodeIds.add(n);
      }
    }
    frontier = next;
  }
  const rejoin = new Set<string>();
  for (const id of nodeIds) {
    for (const l of g.outgoing.get(id) ?? []) {
      const to = (g.links.get(l) as LinkState).toId;
      if (!nodeIds.has(to)) rejoin.add(to);
    }
  }
  return { bottleneckId, nodeIds, rejoinNodeIds: [...rejoin].sort() };
}

/** Share of the phase discharge that leaves the network at the stop line a link feeds. */
export function localExitRatio(g: RoadGraph, linkId: string): number {
  const link = g.links.get(linkId);
  if (!link) return 0;
  const moves = g.movements.get(phaseKey(link.toId, link.toPhaseIndex)) ?? [];
  let exit = 0;
  for (const m of moves) if (m.toLinkId === null) exit += Math.max(0, m.ratio);
  return exit;
}

/**
 * Through share of a primary route (R4): 1 − Σ local-exit ratios met at the
 * stop lines inside the area along the route, clamped to 0..1.
 */
export function throughShare(g: RoadGraph, primaryLinkIds: readonly string[], area: CongestedArea): number {
  let exits = 0;
  for (const id of primaryLinkIds) {
    const link = g.links.get(id);
    if (link && area.nodeIds.has(link.toId)) exits += localExitRatio(g, id);
  }
  return Math.max(0, Math.min(1, 1 - exits));
}
