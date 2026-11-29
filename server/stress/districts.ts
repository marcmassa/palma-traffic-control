/**
 * Districts of the stress harness (FEAT-011 R4, R5): urban nodes grouped by
 * their `district` field, island gateways under `island`, and each district's
 * 1× discharge baseline measured on a warm-up clone of the engine.
 */
import type { IntersectionNode } from '../../shared/types.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';

/** District of every island gateway (R5). */
export const ISLAND_DISTRICT = 'island';
/** District of a node without a `district` field (design: error handling). */
export const UNASSIGNED_DISTRICT = 'unassigned';
/** Warm-up before the baseline is measured, and the measuring window (simulated seconds). */
export const BASELINE_WARMUP_SEC = 600;
export const BASELINE_MEASURE_SEC = 600;

export interface DistrictMap {
  /** Node id → district. */
  byNode: Map<string, string>;
  warnings: string[];
}

/** Node → district (R5): gateways → `island`, urban nodes → their `district`, else `unassigned`. */
export function districtsOf(state: { intersections: readonly Pick<IntersectionNode, 'id' | 'kind' | 'district'>[] }): DistrictMap {
  const byNode = new Map<string, string>();
  const unassigned: string[] = [];
  for (const node of state.intersections) {
    if (node.kind === 'island-gateway') {
      byNode.set(node.id, ISLAND_DISTRICT);
      continue;
    }
    const district = typeof node.district === 'string' ? node.district.trim() : '';
    if (district === '') unassigned.push(node.id);
    byNode.set(node.id, district === '' ? UNASSIGNED_DISTRICT : district);
  }
  const warnings =
    unassigned.length > 0 ? [`nodes without district grouped under "${UNASSIGNED_DISTRICT}": ${unassigned.join(', ')}`] : [];
  return { byNode, warnings };
}

/** Sums a per-node map into a per-district map (missing districts count 0). */
export function sumByDistrict(
  perNode: ReadonlyMap<string, number>,
  byNode: ReadonlyMap<string, string>,
  out = new Map<string, number>()
): Map<string, number> {
  out.clear();
  for (const district of byNode.values()) out.set(district, 0);
  for (const [nodeId, value] of perNode) {
    const district = byNode.get(nodeId);
    if (district !== undefined) out.set(district, (out.get(district) ?? 0) + value);
  }
  return out;
}

export interface DistrictBaselines {
  /** District → mean discharge at 1×, vehicles per minute (only districts with a baseline above 0). */
  perMin: Map<string, number>;
  warnings: string[];
}

/**
 * 1× baselines (R4): a clone of `engine` (which must still be at 1× demand, no
 * incidents) is warmed up, then its per-district discharge is averaged. A
 * district with baseline 0 is left out and reported as a warning.
 */
export function districtBaselines(
  engine: PalmaTrafficEngine,
  byNode: ReadonlyMap<string, string>,
  opts: { warmupSec?: number; measureSec?: number } = {}
): DistrictBaselines {
  const warmupSec = opts.warmupSec ?? BASELINE_WARMUP_SEC;
  const measureSec = opts.measureSec ?? BASELINE_MEASURE_SEC;
  const probe = engine.clone({ events: false, history: false });
  for (let i = 0; i < warmupSec; i++) probe.step(1);
  const totals = new Map<string, number>();
  const tick = new Map<string, number>();
  for (let i = 0; i < measureSec; i++) {
    probe.step(1);
    sumByDistrict(probe.getLastStepDischargeByNode(), byNode, tick);
    for (const [d, v] of tick) totals.set(d, (totals.get(d) ?? 0) + v);
  }
  const perMin = new Map<string, number>();
  const warnings: string[] = [];
  for (const district of new Set(byNode.values())) {
    const base = ((totals.get(district) ?? 0) / Math.max(1, measureSec)) * 60;
    if (base > 0) perMin.set(district, base);
    else warnings.push(`district "${district}" has a 1× baseline of 0 veh/min and is excluded from district gridlock`);
  }
  return { perMin, warnings };
}
