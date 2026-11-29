import type { DynamicMessagePanel } from '../../shared/types.js';
import { type FlowMovement, linkVehicles, phaseQueue } from './flow.js';
import type { Movement, RoadGraph } from './graph.js';
import { phaseKey } from './graph.js';

/**
 * Moves `pct` % of the ratio of the movement onto `primaryLinkId` to the movement
 * onto `alternativeLinkId` (R13). The ratio sum is unchanged.
 */
export function divertMovements(
  movements: readonly Movement[],
  primaryLinkId: string,
  alternativeLinkId: string,
  pct: number
): FlowMovement[] {
  const share = Math.max(0, Math.min(100, pct)) / 100;
  const primary = movements.find((m) => m.toLinkId === primaryLinkId);
  const next: FlowMovement[] = movements.map((m) => ({ ...m }));
  if (!primary || share <= 0 || primary.ratio <= 0) return next;
  const shifted = primary.ratio * share;
  let alt = next.find((m) => m.toLinkId === alternativeLinkId);
  if (!alt) {
    alt = { toLinkId: alternativeLinkId, ratio: 0 };
    next.push(alt);
  }
  const prim = next.find((m) => m.toLinkId === primaryLinkId) as FlowMovement;
  prim.ratio -= shifted;
  alt.ratio += shifted;
  alt.divertedRatio = (alt.divertedRatio ?? 0) + shifted;
  return next;
}

/** Phase key → adjusted movements for every panel that diverts traffic now. */
export function panelMovementOverrides(
  graph: RoadGraph,
  panels: readonly DynamicMessagePanel[]
): Map<string, FlowMovement[]> {
  const overrides = new Map<string, FlowMovement[]>();
  for (const panel of panels) {
    const pct = Math.min(panel.diversionPct, panel.maxDiversionPct);
    if (!(pct > 0)) continue;
    const primary = graph.links.get(panel.primarySegmentId);
    const alternative = graph.links.get(panel.alternativeSegmentId);
    if (!primary || !alternative || primary.fromId !== panel.sourceNodeId) continue;
    if (alternative.fromId !== panel.sourceNodeId) continue;
    const key = phaseKey(panel.sourceNodeId, primary.fromPhaseIndex);
    const base = overrides.get(key) ?? graph.movements.get(key);
    if (!base) continue;
    overrides.set(key, divertMovements(base, primary.id, alternative.id, pct));
  }
  return overrides;
}

/** Advertised route that the vehicles a panel diverts follow (FEAT-004 route-following share). */
export interface RouteFollow {
  panelId: string;
  /** Links of the advertised route; `[0]` is the link the panel diverts onto. */
  linkIds: readonly string[];
}

/**
 * Sends the share `w` (0–1) of a phase's discharge to `toLinkId` and the rest by
 * the phase's own ratios: r' = (1 − w)·r + w·[to]. Ratios stay ≥ 0 and sum to 1.
 * The added share is marked as `followedRatio` (route-following vehicles).
 */
export function followMovements(movements: readonly FlowMovement[], toLinkId: string, w: number): FlowMovement[] {
  return followMovementsMany(movements, new Map([[toLinkId, w]]));
}

/** `followMovements` for several route links at once; shares are scaled down if they sum above 1. */
export function followMovementsMany(movements: readonly FlowMovement[], shares: ReadonlyMap<string, number>): FlowMovement[] {
  const next: FlowMovement[] = movements.map((m) => ({ ...m }));
  let sum = 0;
  for (const w of shares.values()) sum += Math.max(0, w);
  const scale = sum > 1 ? 1 / sum : 1;
  let total = 0;
  for (const m of movements) if (m.ratio > 0) total += m.ratio;
  if (!(sum > 0) || !(total > 0)) return next;
  const keep = (1 - sum * scale) / total;
  for (const m of next) {
    m.ratio = m.ratio > 0 ? m.ratio * keep : 0;
    if (m.divertedRatio) m.divertedRatio *= keep;
    if (m.followedRatio) m.followedRatio *= keep;
  }
  for (const [toLinkId, raw] of shares) {
    const w = Math.max(0, raw) * scale;
    if (!(w > 0)) continue;
    let to = next.find((m) => m.toLinkId === toLinkId);
    if (!to) {
      to = { toLinkId, ratio: 0 };
      next.push(to);
    }
    to.ratio += w;
    to.followedRatio = (to.followedRatio ?? 0) + w;
  }
  return next;
}

/** Links whose panel-diverted vehicles must be tracked: every route link that has a next one. */
export function routeTrackedLinks(routes: readonly RouteFollow[]): Set<string> {
  const ids = new Set<string>();
  for (const r of routes) for (let i = 0; i + 1 < r.linkIds.length; i++) ids.add(r.linkIds[i]);
  return ids;
}

/**
 * Route-following share (FEAT-004 design): the vehicles a panel diverts at its
 * source phase keep to the advertised route at every downstream phase. The
 * engine tracks how many panel-diverted vehicles each route link carries
 * (`divertedOn`, fed by `FlowStepResult.divertedInflow`). Phase queues are
 * aggregate, so at the end of route link i the diverted part of the phase
 * queue — (diverted / vehicles on link i) × its stop-line queue / phase
 * queue — is sent to route link i + 1 and the rest by the default ratios
 * (split evenly when several routes leave the same link differently). Uses the
 * graph state before the discharge of a step; the graph's own movements are
 * never changed, so the default ratios return when the route is not passed in.
 */
export function routeFollowingOverrides(
  graph: RoadGraph,
  base: ReadonlyMap<string, readonly FlowMovement[]>,
  routes: readonly RouteFollow[],
  divertedOn: (linkId: string) => number
): Map<string, FlowMovement[]> {
  const out = new Map<string, FlowMovement[]>();
  // Route link → the distinct next links routes take from it.
  const nextOf = new Map<string, Set<string>>();
  for (const r of routes) {
    for (let i = 0; i + 1 < r.linkIds.length; i++) {
      const set = nextOf.get(r.linkIds[i]) ?? new Set<string>();
      set.add(r.linkIds[i + 1]);
      nextOf.set(r.linkIds[i], set);
    }
  }
  // Phase key → route link it should feed → share of the phase discharge.
  const byPhase = new Map<string, Map<string, number>>();
  for (const [linkId, nexts] of nextOf) {
    const link = graph.links.get(linkId);
    if (!link || link.queuedVeh <= 0) continue;
    const vehicles = linkVehicles(link);
    const diverted = Math.min(vehicles, Math.max(0, divertedOn(linkId)));
    if (!(vehicles > 0) || !(diverted > 0)) continue;
    const key = phaseKey(link.toId, link.toPhaseIndex);
    const queue = phaseQueue(graph, key);
    if (!(queue > 0)) continue;
    const w = ((diverted / vehicles) * link.queuedVeh) / queue / nexts.size;
    for (const nextId of nexts) {
      const next = graph.links.get(nextId);
      if (!next || next.fromId !== link.toId) continue;
      const shares = byPhase.get(key) ?? new Map<string, number>();
      shares.set(nextId, (shares.get(nextId) ?? 0) + w);
      byPhase.set(key, shares);
    }
  }
  for (const [key, shares] of byPhase) {
    const movements = base.get(key) ?? graph.movements.get(key);
    if (movements) out.set(key, followMovementsMany(movements, shares));
  }
  return out;
}
