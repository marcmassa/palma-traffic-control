/**
 * Fixtures for the FEAT-006 planner tests. Not used by the running server.
 */
import type { CandidatePlan, Forecast, PlanAction, PlanGroup, RunMetrics } from '../../shared/types.js';
import { twoPanelSeed } from '../routing/testNetworks.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';

export const fixedNow = () => Date.UTC(2026, 5, 17, 6, 0, 0);

/** Small engine: S1, S2 → X → T with a bypass through B and two PMV panels (FEAT-004 fixture). */
export function smallEngine(seed = 1): PalmaTrafficEngine {
  return new PalmaTrafficEngine(false, { network: twoPanelSeed(false), seed, now: fixedNow });
}

export function stepN(engine: PalmaTrafficEngine, n: number, each?: () => void): void {
  for (let i = 0; i < n; i++) {
    engine.step(1);
    each?.();
  }
}

export function plan(id: string, actions: PlanAction[], opts: Partial<CandidatePlan> = {}): CandidatePlan {
  return {
    id,
    bottleneckNodeId: 'x',
    label: `Plan ${id}`,
    kind: actions[0]?.kind ?? 'signal-plan',
    actions,
    startIso: '2026-06-17T08:15:00+02:00',
    durationMin: 30,
    ...opts,
  };
}

export function metrics(score: number, extra: Partial<RunMetrics> = {}): RunMetrics {
  return {
    delayVehH: score,
    originQueueVehH: 0,
    score,
    avgWaitSec: 30,
    peakQueue: 10,
    throughputVehH: 1000,
    ...extra,
  };
}

/** A hand-made group: `scores` by plan id, baseline 100, recommended when ≥ 5 % better. */
export function group(
  candidates: CandidatePlan[],
  scores: Record<string, number>,
  atSimSec: number,
  bottleneckNodeId = 'x'
): PlanGroup {
  const results = candidates
    .map((c) => ({ c, score: scores[c.id] ?? 100 }))
    .sort((a, b) => a.score - b.score)
    .map(({ c, score }, i) => ({
      planId: c.id,
      metrics: metrics(score, { scoreByMinute: Array.from({ length: 30 }, (_, m) => (score * (m + 1)) / 30) }),
      improvementPct: 100 - score,
      recommended: 100 - score >= 5,
      rank: i + 1,
    }));
  return {
    bottleneckNodeId,
    evaluatedAtIso: '2026-06-17T08:15:00+02:00',
    evaluatedAtSimSec: atSimSec,
    horizonMin: 30,
    candidates,
    baseline: metrics(100),
    results,
    wallMs: 1,
    truncated: false,
  };
}

export function forecastFor(nodeIds: string[], createdAtIso = '2026-06-17T08:15:00+02:00'): Forecast {
  return {
    createdAtIso,
    horizonsMin: [15, 30, 60],
    saturationByNode: {},
    bottlenecks: nodeIds.map((nodeId, i) => ({
      nodeId,
      onsetIso: createdAtIso,
      onsetMin: i,
      peakSaturationPct: 95 - i,
      peakQueue: 50,
    })),
    usedLiveData: false,
    wallMs: 1,
  };
}

export function greensOf(engine: PalmaTrafficEngine, nodeId: string): Record<string, number> {
  const node = engine.getState().intersections.find((n) => n.id === nodeId);
  return Object.fromEntries((node?.phases ?? []).map((p) => [p.id, p.greenSeconds]));
}

export function panelPct(engine: PalmaTrafficEngine, panelId: string): number | undefined {
  return engine.getState().panels.find((p) => p.id === panelId)?.diversionPct;
}
