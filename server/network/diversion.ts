import type { DynamicMessagePanel } from '../../shared/types.js';
import type { FlowMovement } from './flow.js';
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
