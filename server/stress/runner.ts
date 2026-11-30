/**
 * One stress run (FEAT-007 R1–R5): builds an engine, applies a demand factor,
 * an incident set and a control mode, steps it second by second and feeds the
 * online detectors. A recovery tail at 1× demand (incidents lifted) follows the
 * stress window so the gridlock detector can check recovery.
 */
import type { ControlMode, IntersectionNode } from '../../shared/types.js';
import type { RoadGraph } from '../network/graph.js';
import { phaseKey } from '../network/graph.js';
import { linkVehicles, phaseQueue } from '../network/flow.js';
import { PalmaTrafficEngine, type EngineOptions } from '../trafficEngine.js';
import {
  ENTRY_FLOOR_SEC,
  GRIDLOCK_RECOVERY_SEC,
  PHASE_FLOOR_SHARE,
  StressMonitor,
  type DistrictRecovery,
  type GrowthSample,
  type NodeSample,
  type PhaseSample,
  type QueueSample,
  type StressFailure,
} from './detectors.js';
import { districtBaselines, districtsOf, sumByDistrict } from './districts.js';

export const DEMAND_FACTORS = [1.5, 2, 3] as const;
export const INCIDENT_SETS = ['none', 'two-closures', 'gateway-closed'] as const;
/**
 * Control modes of the matrix (R1). Exhaustive at compile time: a mode added to
 * `ControlMode` without listing it here fails typecheck.
 */
const MODE_TABLE: Record<ControlMode, true> = { manual: true, adaptive: true, actuated: true, 'green-wave': true };
export const STRESS_MODES = Object.keys(MODE_TABLE) as ControlMode[];

/**
 * FEAT-011 amendment 2026-11-29 (b): demand factors of the CI smoke subset, where the network
 * should cope, so growth failures gate CI again (R10).
 */
export const SMOKE_DEMAND_FACTORS = [1, 1.2] as const;
export type DemandFactor = (typeof DEMAND_FACTORS)[number] | (typeof SMOKE_DEMAND_FACTORS)[number];
export type IncidentSet = (typeof INCIDENT_SETS)[number];

export interface StressRun {
  demand: DemandFactor;
  incidents: IncidentSet;
  mode: ControlMode;
}

export interface StressVerdict {
  run: StressRun;
  ok: boolean;
  failure?: { kind: StressFailure['kind'] | 'error'; at: number; id?: string; detail: string };
  /** FEAT-011 R9: every detector failure (first per detector and element) over the whole run, in order. */
  failures?: StressFailure[];
  /** FEAT-011 R7: largest origin entry queue seen. */
  worstEntryQueue?: { id: string; veh: number } | null;
  /** FEAT-011 R7: largest stop-line queue of a phase seen (R2 sample, entry backlog excluded). */
  worstPhaseQueue?: { id: string; veh: number } | null;
  /** FEAT-011 R7: district slowest back above 50 % of its 1× discharge after demand returned to 1×. */
  slowestDistrict?: (DistrictRecovery & { recoveryMeasured: boolean }) | null;
  /** FEAT-011: harness warnings (nodes without district, districts with baseline 0). */
  warnings?: string[];
  /** Largest stop-line queue seen, in vehicles. */
  worstQueue: number;
  worstRedWaitSec: number;
  /** Vehicles leaving the network per simulated hour over the whole run. */
  throughputVehH: number;
  /** Closed link ids (incident set). */
  closedLinks: string[];
  simulatedSec: number;
  wallMs: number;
}

/** What a hook sees: the engine, its flow graph and the simulated second about to be stepped. */
export interface StressHookContext {
  engine: PalmaTrafficEngine;
  graph: RoadGraph;
  t: number;
}

/** Crafted scenarios (FEAT-011 R6) perturb a run through these hooks. */
export interface StressHooks {
  /** Before baselines and demand scaling (e.g. a scenario preset). */
  prepare?(ctx: StressHookContext): void;
  /** After demand scaling and the incident set (e.g. extra closures). */
  setup?(ctx: StressHookContext): void;
  /** Before every step. */
  onTick?(ctx: StressHookContext): void;
  /** At the start of the recovery tail, after demand is back to 1× and the incident set is lifted. */
  onRecovery?(ctx: StressHookContext): void;
}

export interface StressOptions {
  /** Stress window in simulated seconds (R1: 7 200). */
  durationSec?: number;
  /** Recovery tail at 1× after the window (R5: 15 min). */
  recoverySec?: number;
  seed?: number;
  /** Overrides the starvation bound of every phase (harness self-test). */
  maxRedWaitSec?: number;
  engine?: EngineOptions;
  /** FEAT-011: demand factor instead of `run.demand` (crafted scenarios run at 1×). */
  demandFactor?: number;
  /** FEAT-011: scenario hooks (R6). */
  hooks?: StressHooks;
  /**
   * FEAT-011 R9: keep running after the first failure so every detector is evaluated to the end
   * and every failure is reported (default true). `false` stops the run at its first failure.
   */
  collectAll?: boolean;
}

/** Amber after each green in the engine (seconds). */
const AMBER_SEC = 3;

export function allRuns(): StressRun[] {
  const runs: StressRun[] = [];
  for (const demand of DEMAND_FACTORS) {
    for (const incidents of INCIDENT_SETS) {
      for (const mode of STRESS_MODES) runs.push({ demand, incidents, mode });
    }
  }
  return runs;
}

export function runLabel(run: StressRun): string {
  return `${run.demand}x/${run.incidents}/${run.mode}`;
}

/** The flow graph of an engine. It is private to the engine; only the harness reaches into it. */
export function engineGraph(engine: PalmaTrafficEngine): RoadGraph {
  return (engine as unknown as { graph: RoadGraph }).graph;
}

/** Warm-up used to rank corridors by traffic before closing them (simulated seconds). */
const WARMUP_SEC = 600;

/**
 * Links closed by an incident set, chosen deterministically. Two closures: the
 * two urban corridors carrying the most vehicles after a warm-up of the same
 * engine (a clone), so the closures hit real traffic.
 */
export function incidentLinks(engine: PalmaTrafficEngine, incidents: IncidentSet): string[] {
  if (incidents === 'none') return [];
  const graph = engineGraph(engine);
  if (incidents === 'two-closures') {
    const isUrban = (id: string) => graph.nodes.get(id)?.kind === 'urban-signal';
    const probe = engine.clone();
    for (let i = 0; i < WARMUP_SEC; i++) probe.step(1);
    return probe
      .getState()
      .segments.filter((s) => isUrban(s.fromId) && isUrban(s.toId))
      .sort((a, b) => (b.inflowPerMin ?? 0) - (a.inflowPerMin ?? 0) || a.id.localeCompare(b.id))
      .slice(0, 2)
      .map((s) => s.id);
  }
  // One gateway closed: every corridor into and out of the busiest island gateway.
  const gateways = [...graph.nodes.values()].filter((n) => n.kind === 'island-gateway');
  const degree = (n: IntersectionNode) => (graph.incoming.get(n.id)?.length ?? 0) + (graph.outgoing.get(n.id)?.length ?? 0);
  gateways.sort((a, b) => degree(b) - degree(a) || a.id.localeCompare(b.id));
  const gateway = gateways[0];
  if (!gateway) return [];
  return [...(graph.incoming.get(gateway.id) ?? []), ...(graph.outgoing.get(gateway.id) ?? [])];
}

/**
 * Starvation bound of a phase (R4): max red wait (FEAT-003 `actuation.maxRedSec`)
 * + max green + clearance (amber + all-red).
 */
export function starvationBound(node: IntersectionNode, phaseIndex: number, override?: number): number {
  const phase = node.phases[phaseIndex];
  const clearance = AMBER_SEC + (node.actuation?.allRedSec ?? 0);
  const maxRedWait =
    override ??
    node.actuation?.maxRedSec ??
    // Without actuation data: one full cycle of the other phases at their max green.
    node.phases.reduce((acc, p, i) => (i === phaseIndex ? acc : acc + p.maxGreenSeconds + clearance), clearance);
  return maxRedWait + phase.maxGreenSeconds + clearance;
}

/** Storage of a phase's approach: its incoming links plus its local streets, in vehicles (R2). */
export function approachStorage(graph: RoadGraph, key: string): number {
  return (
    (graph.phaseLocals.get(key)?.storageVeh ?? 0) +
    (graph.phaseIncoming.get(key) ?? []).reduce((acc, id) => acc + (graph.links.get(id)?.storageVeh ?? 0), 0)
  );
}

export function runStress(run: StressRun, opts: StressOptions = {}): StressVerdict {
  const started = performance.now();
  const durationSec = opts.durationSec ?? 7200;
  const recoverySec = opts.recoverySec ?? GRIDLOCK_RECOVERY_SEC;
  const collectAll = opts.collectAll ?? true;
  const verdict: StressVerdict = {
    run,
    ok: false,
    worstQueue: 0,
    worstRedWaitSec: 0,
    throughputVehH: 0,
    closedLinks: [],
    simulatedSec: 0,
    wallMs: 0,
    failures: [],
    worstEntryQueue: null,
    worstPhaseQueue: null,
    slowestDistrict: null,
    warnings: [],
  };
  let monitor = new StressMonitor();
  try {
    const engine = new PalmaTrafficEngine(false, {
      now: () => 0,
      seed: opts.seed,
      ...opts.engine,
      // The harness reports drift itself (R2) instead of the engine throwing.
      strictConservation: false,
    });
    engine.setMode(run.mode);
    const graph = engineGraph(engine);
    const hooks = opts.hooks ?? {};
    hooks.prepare?.({ engine, graph, t: 0 });

    // FEAT-011 R4, R5: districts and their 1× baselines, before demand is scaled.
    const districts = districtsOf(engine.getState());
    const baselines = districtBaselines(engine, districts.byNode);
    verdict.warnings = [...districts.warnings, ...baselines.warnings];
    monitor = new StressMonitor({ districtBaselines: baselines.perMin });

    const factor = opts.demandFactor ?? run.demand;
    const baseDemand = new Map([...graph.origins.values()].map((o) => [o.id, o.vehPerHour]));
    for (const origin of graph.origins.values()) origin.vehPerHour = (baseDemand.get(origin.id) ?? 0) * factor;

    // Simultaneous closures through the FEAT-004 incident API, lifted for the recovery tail.
    verdict.closedLinks = incidentLinks(engine, run.incidents);
    const incidentIds = verdict.closedLinks.map(
      (linkId) => engine.createIncident({ linkId, type: 'closure', capacityFactor: 0, source: 'stress' }).id
    );
    hooks.setup?.({ engine, graph, t: 0 });

    const nodes = [...graph.nodes.values()];
    const bounds = new Map<string, number>();
    for (const node of nodes) {
      node.phases.forEach((_, i) => bounds.set(phaseKey(node.id, i), starvationBound(node, i, opts.maxRedWaitSec)));
    }
    const linkSamples: QueueSample[] = [...graph.links.values()].map((l) => ({ id: l.id, queue: 0, storage: 0 }));
    const linkList = [...graph.links.values()];
    const phaseSamples: PhaseSample[] = [];
    const phaseRefs: Array<{ node: IntersectionNode; index: number; key: string }> = [];
    for (const node of nodes) {
      node.phases.forEach((_, index) => {
        const key = phaseKey(node.id, index);
        phaseRefs.push({ node, index, key });
        phaseSamples.push({ id: key, demand: false, green: false, boundSec: bounds.get(key) as number });
      });
    }

    // FEAT-011 R1: origin entry queues (the backlog outside the network). R2: the stop-line queue
    // only (entry backlog excluded), above 80 % of the storage of its approach (incoming links +
    // local streets).
    const originList = [...graph.origins.values()];
    const entrySamples: GrowthSample[] = originList.map((o) => ({ id: o.id, queue: 0, floor: 0 }));
    const phaseGrowthSamples: GrowthSample[] = phaseRefs.map(({ key }) => ({
      id: key,
      queue: 0,
      floor: PHASE_FLOOR_SHARE * approachStorage(graph, key),
    }));
    const stopLine = new Array<number>(phaseRefs.length).fill(0);
    // R3: per-node discharge and largest phase queue; R4: per-district discharge.
    const nodeSamples: NodeSample[] = nodes.map((n) => ({ id: n.id, discharged: 0, queued: 0 }));
    const nodeIndex = new Map(nodes.map((n, i) => [n.id, i]));
    const districtDischarge = new Map<string, number>();

    const exitedAtStart = engine.getTotals().exited;
    const total = durationSec + recoverySec;
    let t = 0;
    for (; t < total; t++) {
      if (t === durationSec) {
        // Recovery tail: demand back to 1×, incidents lifted (R5).
        for (const origin of graph.origins.values()) origin.vehPerHour = baseDemand.get(origin.id) ?? 0;
        for (const id of incidentIds) engine.removeIncident(id);
        monitor.markDemandNormal(t);
        hooks.onRecovery?.({ engine, graph, t });
      }
      hooks.onTick?.({ engine, graph, t });
      engine.step(1);

      for (let i = 0; i < linkList.length; i++) {
        const link = linkList[i];
        linkSamples[i].queue = linkVehicles(link);
        linkSamples[i].storage = link.storageVeh;
      }
      for (let i = 0; i < phaseRefs.length; i++) {
        const { node, index, key } = phaseRefs[i];
        const queue = phaseQueue(graph, key);
        stopLine[i] = queue;
        if (queue > verdict.worstQueue) verdict.worstQueue = queue;
        phaseSamples[i].demand = queue > 0.5;
        phaseSamples[i].green = node.activePhaseIndex === index && node.signalColor === 'GREEN';
      }
      const discharge = engine.getLastStepDischargeByNode();
      for (const s of nodeSamples) {
        s.discharged = discharge.get(s.id) ?? 0;
        s.queued = 0;
      }
      for (let i = 0; i < phaseRefs.length; i++) {
        const s = nodeSamples[nodeIndex.get(phaseRefs[i].node.id) as number];
        if (stopLine[i] > s.queued) s.queued = stopLine[i];
      }
      sumByDistrict(discharge, districts.byNode, districtDischarge);

      const minute = (t + 1) % 60 === 0;
      if (minute) {
        for (let i = 0; i < originList.length; i++) {
          const o = originList[i];
          entrySamples[i].queue = o.queuedVeh;
          entrySamples[i].floor = ((o.vehPerHour * engine.getDemandMultiplier(o.id)) / 3600) * ENTRY_FLOOR_SEC;
        }
        for (let i = 0; i < phaseRefs.length; i++) phaseGrowthSamples[i].queue = stopLine[i];
      }
      const totals = engine.getTotals();
      const failure = monitor.check({
        t: t + 1,
        totals,
        links: linkSamples,
        phases: phaseSamples,
        nodes: nodeSamples,
        districts: districtDischarge,
        ...(minute ? { entries: entrySamples, phaseQueues: phaseGrowthSamples } : {}),
      });
      if (failure && !collectAll) break;
    }
    if (!monitor.failure || collectAll) monitor.finish(t);
    verdict.simulatedSec = Math.min(t + 1, total);
    const round1 = (q: { id: string; veh: number } | null) => (q ? { id: q.id, veh: Math.round(q.veh * 10) / 10 } : null);
    verdict.worstEntryQueue = round1(monitor.entryGrowth.worst);
    verdict.worstPhaseQueue = round1(monitor.phaseGrowth.worst);
    const slowest = monitor.districtGridlock.slowest();
    verdict.slowestDistrict = slowest ? { ...slowest, recoveryMeasured: monitor.districtGridlock.recoveryMeasured } : null;
    verdict.failures = monitor.failures.map((f) => ({ ...f }));
    const exited = engine.getTotals().exited - exitedAtStart;
    verdict.throughputVehH = Math.round((exited / Math.max(1, verdict.simulatedSec)) * 3600);
    verdict.worstRedWaitSec = monitor.starvation.worstRedWaitSec;
    verdict.worstQueue = Math.round(verdict.worstQueue * 10) / 10;
    verdict.ok = monitor.failure === null;
    if (monitor.failure) verdict.failure = { ...monitor.failure };
  } catch (err) {
    verdict.ok = false;
    verdict.failure = { kind: 'error', at: verdict.simulatedSec, detail: (err as Error).stack ?? String(err) };
  }
  verdict.wallMs = Math.round(performance.now() - started);
  return verdict;
}
