/**
 * Crafted stress scenarios on the reference network (FEAT-011 R6): one healthy
 * run and, for each detector, one run built to fail it. Every crafted run is the
 * healthy run (night preset, 1×, manual control) plus one perturbation, so the
 * failure it causes is the only one and names the element the perturbation hit.
 */
import type { FailureKind } from './detectors.js';
import { engineGraph, type StressHookContext, type StressOptions, type StressRun } from './runner.js';
import { phaseKey, type Movement, type RoadGraph } from '../network/graph.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';

export interface CraftedScenario {
  name: string;
  /** Detector the scenario targets (undefined = healthy run). */
  detector?: FailureKind;
  /** Element the failure must name (origin, phase, node or district id). */
  target?: string;
  run: StressRun;
  options: StressOptions;
}

/** Stress window of the growth scenarios: the 30-min window needs time to fill and complete. */
export const GROWTH_RUN_SEC = 5400;

/** Base of every crafted run: manual control, no incident set (demand is overridden to 1×). */
const BASE_RUN: StressRun = { demand: 1.5, incidents: 'none', mode: 'manual' };
const NIGHT = (ctx: StressHookContext) => ctx.engine.setScenario('night-flow');

/** A throwaway graph of the reference network, to pick targets. */
function referenceGraph(): RoadGraph {
  return engineGraph(new PalmaTrafficEngine(false, { now: () => 0 }));
}

function scenario(name: string, opts: StressOptions & { detector?: FailureKind; target?: string }): CraftedScenario {
  const { detector, target, ...options } = opts;
  return {
    name,
    detector,
    target,
    run: BASE_RUN,
    options: {
      durationSec: 3600,
      recoverySec: 900,
      demandFactor: 1,
      collectAll: true,
      ...options,
      hooks: { prepare: NIGHT, ...options.hooks },
    },
  };
}

/** Healthy run (design): night preset at 1×, nothing closed. Every detector must pass. */
export function healthyScenario(durationSec = GROWTH_RUN_SEC): CraftedScenario {
  return scenario('healthy night 1×', { durationSec });
}

/** Closes links through the FEAT-004 incident API; returns their incident ids. */
function closeLinks(ctx: StressHookContext, linkIds: string[], capacityFactor = 0): string[] {
  return linkIds.map(
    (linkId) =>
      ctx.engine.createIncident({
        linkId,
        type: capacityFactor > 0 ? 'capacity' : 'closure',
        capacityFactor,
        source: 'stress-scenario',
      }).id
  );
}

/** Sets every local-street exit (movement to `null`) of a node's phases to ratio 0; returns a restore function. */
function closeLocalExits(graph: RoadGraph, nodeId: string): () => void {
  const node = graph.nodes.get(nodeId);
  const saved: Array<{ m: Movement; ratio: number }> = [];
  for (let i = 0; i < (node?.phases.length ?? 0); i++) {
    for (const m of graph.movements.get(phaseKey(nodeId, i)) ?? []) {
      if (m.toLinkId === null) {
        saved.push({ m, ratio: m.ratio });
        m.ratio = 0;
      }
    }
  }
  return () => {
    for (const { m, ratio } of saved) m.ratio = ratio;
  };
}

/**
 * R1 — entry-queue growth (design: "close the only link of a gateway origin at
 * 2× demand"): the busiest island gateway with a single outgoing corridor gets
 * that corridor closed and its origins' demand doubled. Its local exit share
 * still drains a little, so the entry queue grows without bound.
 */
export function entryGrowthScenario(): CraftedScenario {
  const graph = referenceGraph();
  const demandOf = (nodeId: string) =>
    [...graph.origins.values()].filter((o) => o.nodeId === nodeId).reduce((acc, o) => acc + o.vehPerHour, 0);
  const gateway = [...graph.nodes.values()]
    .filter((n) => n.kind === 'island-gateway' && (graph.outgoing.get(n.id)?.length ?? 0) === 1)
    .sort((a, b) => demandOf(b.id) - demandOf(a.id) || a.id.localeCompare(b.id))[0];
  const link = graph.outgoing.get(gateway.id)?.[0] as string;
  // The origin at the phase that feeds the closed corridor.
  const feeding = [...graph.origins.values()].find((o) =>
    (graph.movements.get(phaseKey(o.nodeId, o.phaseIndex)) ?? []).some((m) => m.toLinkId === link && m.ratio > 0)
  );
  return scenario(`entry growth: ${gateway.id} closed at 2×`, {
    detector: 'unbounded-entry',
    target: feeding?.id,
    durationSec: GROWTH_RUN_SEC,
    hooks: {
      setup: (ctx) => {
        closeLinks(ctx, [link]);
        for (const o of ctx.graph.origins.values()) if (o.nodeId === gateway.id) o.vehPerHour *= 2;
      },
    },
  });
}

/**
 * R1 only, R2 passes (FEAT-011 amendment, T22): the entry backlog grows while
 * the stop line does not. The busiest gateway origin is metered (FEAT-006
 * release cap) to 10 % of its demand, so vehicles pile up outside the network
 * and its stop line downstream gets less traffic, not more. R1 must fire naming
 * the origin; R2 (stop line only) must not fire anywhere.
 */
export function entryBacklogOnlyScenario(): CraftedScenario {
  const graph = referenceGraph();
  const origin = [...graph.origins.values()]
    .filter((o) => graph.nodes.get(o.nodeId)?.kind === 'island-gateway')
    .sort((a, b) => b.vehPerHour - a.vehPerHour || a.id.localeCompare(b.id))[0];
  return scenario(`entry backlog only: ${origin.id} metered to 10 %`, {
    detector: 'unbounded-entry',
    target: origin.id,
    durationSec: GROWTH_RUN_SEC,
    hooks: {
      setup: (ctx) => {
        const o = ctx.graph.origins.get(origin.id);
        if (!o) throw new Error(`scenario origin ${origin.id} missing`);
        ctx.engine.setMetering(origin.id, (o.vehPerHour * ctx.engine.getDemandMultiplier(o.id) * 0.1) / 60);
      },
    },
  });
}

/** Demand factor of the stop-line growth scenario: the night network copes with it untouched. */
export const STOP_LINE_DEMAND = 2.5;

/**
 * R2 — stop-line growth (FEAT-011 amendment; design: "force a phase's green to
 * its minimum" with more demand on that approach): a corridor phase with no
 * origin of its own (so no entry backlog can be counted) gets its minimum
 * green, the node's other phases their maximum, and the night network
 * 2.5× demand. Its approach links have storage headroom, so the stop-line
 * queue keeps growing above 80 % of that storage for 30 min.
 */
export function stopLineGrowthScenario(nodeId = 'pm-reina', phaseIndex = 1): CraftedScenario {
  const key = phaseKey(nodeId, phaseIndex);
  return scenario(`stop-line growth: ${key} at min green, night ${STOP_LINE_DEMAND}×`, {
    detector: 'unbounded',
    target: key,
    durationSec: 4200,
    demandFactor: STOP_LINE_DEMAND,
    hooks: { setup: (ctx) => starvePhase(ctx, nodeId, phaseIndex) },
  });
}

/** Minimum green for one phase of a node, maximum for its other phases. */
function starvePhase(ctx: StressHookContext, nodeId: string, phaseIndex: number): void {
  const node = ctx.graph.nodes.get(nodeId);
  if (!node) throw new Error(`scenario node ${nodeId} missing`);
  const phaseDurations: Record<string, number> = {};
  node.phases.forEach((p, i) => {
    phaseDurations[p.id] = i === phaseIndex ? p.minGreenSeconds : p.maxGreenSeconds;
  });
  ctx.engine.updateIntersectionTiming(nodeId, { phaseDurations });
}

/**
 * R2 with a large entry backlog at the same phase (design: "force a phase's
 * green to its minimum with 3× demand on that approach"): a local-street phase
 * (approach storage = its local streets only) gets its minimum green, the
 * node's other phases their maximum, and its origin 3× demand. The stop line
 * fills its storage and the origin's backlog grows behind it; R2 samples the
 * stop-line queue alone (≤ storage), R1 the backlog. Since the amendment
 * 2026-11-29 (b) (slope > 0.5 veh/min) the full-but-flat stop line is not R2
 * growth: only R1 fails.
 */
export function phaseGrowthScenario(nodeId = 'pm-reina', phaseIndex = 2): CraftedScenario {
  const key = phaseKey(nodeId, phaseIndex);
  return scenario(`phase growth: ${key} at min green, 3× demand`, {
    detector: 'unbounded',
    target: key,
    durationSec: GROWTH_RUN_SEC,
    hooks: {
      setup: (ctx) => {
        starvePhase(ctx, nodeId, phaseIndex);
        for (const o of ctx.graph.origins.values()) {
          if (o.nodeId === nodeId && o.phaseIndex === phaseIndex) o.vehPerHour *= 3;
        }
      },
    },
  });
}

/**
 * R3 — node gridlock (design: "close every outgoing link of one node"): every
 * exit of the node is closed, its corridors through the incident API and its
 * local-street exits by movement ratio 0. `lift` reopens them when demand
 * returns to 1× (the passing twin: the node discharges again).
 */
export function nodeGridlockScenario(lift = false, nodeId = 'pm-reina'): CraftedScenario {
  let restore: (() => void) | undefined;
  let incidents: string[] = [];
  return scenario(`node gridlock: every exit of ${nodeId} closed${lift ? ', lifted at 1×' : ''}`, {
    detector: 'gridlock-node',
    target: nodeId,
    durationSec: 1200,
    hooks: {
      setup: (ctx) => {
        incidents = closeLinks(ctx, ctx.graph.outgoing.get(nodeId) ?? []);
        restore = closeLocalExits(ctx.graph, nodeId);
      },
      ...(lift
        ? {
            onRecovery: (ctx: StressHookContext) => {
              for (const id of incidents) ctx.engine.removeIncident(id);
              restore?.();
            },
          }
        : {}),
    },
  });
}

/**
 * R4 — district gridlock (design: "close all links leaving a district"): the
 * district's local-street exits are closed and its corridors cut to 1 % of
 * capacity, so its discharge collapses below 10 % of the 1× baseline while its
 * node still trickles (no node gridlock). `liftAtSec` reopens everything at that
 * simulated second (the passing twin: closed for 15 min, then it recovers).
 */
export function districtGridlockScenario(liftAtSec?: number, nodeId = 'pm-progres'): CraftedScenario {
  const graph = referenceGraph();
  const district = graph.nodes.get(nodeId)?.district as string;
  let restore: (() => void) | undefined;
  let incidents: string[] = [];
  const lift = (ctx: StressHookContext) => {
    for (const id of incidents) ctx.engine.removeIncident(id);
    incidents = [];
    restore?.();
    restore = undefined;
  };
  return scenario(`district gridlock: ${district} cut off${liftAtSec !== undefined ? ` for ${liftAtSec / 60} min` : ''}`, {
    detector: 'gridlock-district',
    target: district,
    durationSec: liftAtSec !== undefined ? 1800 : 1200,
    hooks: {
      setup: (ctx) => {
        const nodes = [...ctx.graph.nodes.values()].filter((n) => n.kind !== 'island-gateway' && n.district === district);
        for (const n of nodes) {
          const leaving = (ctx.graph.outgoing.get(n.id) ?? []).filter(
            (id) => ctx.graph.nodes.get(ctx.graph.links.get(id)?.toId ?? '')?.district !== district
          );
          incidents.push(...closeLinks(ctx, leaving, 0.01));
          const undo = closeLocalExits(ctx.graph, n.id);
          const prev = restore;
          restore = () => {
            prev?.();
            undo();
          };
        }
      },
      ...(liftAtSec !== undefined ? { onTick: (ctx: StressHookContext) => ctx.t === liftAtSec && lift(ctx) } : {}),
    },
  });
}

/**
 * FEAT-007 starvation: a stuck controller keeps re-requesting phase 0 of a node
 * every second, so its other phases wait past their bound. `target` is the node:
 * the failure names one of its phases other than 0.
 */
export function starvationScenario(nodeId = 'pm-espanya'): CraftedScenario {
  return scenario(`starvation: ${nodeId} stuck on phase 0`, {
    detector: 'starvation',
    target: nodeId,
    durationSec: 1200,
    hooks: {
      onTick: (ctx) => {
        const node = ctx.graph.nodes.get(nodeId);
        if (node && !(node.activePhaseIndex === 0 && node.signalColor === 'GREEN')) {
          ctx.engine.updateIntersectionTiming(nodeId, { activePhaseIndex: 0 });
        }
      },
    },
  });
}

/** FEAT-007 conservation: at `atSec` 5 vehicles vanish from the fullest local-street queue. */
export function conservationScenario(atSec = 600): CraftedScenario {
  return scenario('conservation: 5 vehicles deleted from a stop line', {
    detector: 'lost',
    durationSec: 1200,
    hooks: {
      onTick: (ctx) => {
        if (ctx.t !== atSec) return;
        const fullest = [...ctx.graph.phaseLocals.values()].sort((a, b) => b.queuedVeh - a.queuedVeh)[0];
        if (fullest) fullest.queuedVeh = Math.max(0, fullest.queuedVeh - 5);
      },
    },
  });
}
