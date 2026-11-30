import type {
  CandidatePlan,
  Forecast,
  IntersectionNode,
  PlanAction,
  PlanActionKind,
  SimulationState,
} from '../../shared/types.js';
import { GREEN_WAVE_PRESETS } from '../palmaNetwork.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';
import { bfsUpstream, buildRoadVectors, promoteRedirections } from './roadVectors.js';

/**
 * Candidate generators (FEAT-006 R1). For one predicted bottleneck they build
 * small, explainable plans of four kinds — signal plan, green wave, diversion
 * (FEAT-004 `planForLink` on the worst inbound link, plus PMV redirections
 * promoted over BFS/DFS road vectors) and gateway metering — interleaved by
 * kind so every applicable kind survives the cap of 8.
 */

export const MAX_CANDIDATES = 8;
/** Default plan duration: the evaluation horizon (R3). */
export const PLAN_DURATION_MIN = 30;
/** Metering cuts of the feeding origin's current release rate (design: −20 %, −40 %). */
export const METERING_CUTS = [0.2, 0.4] as const;
/** Extra green a flush gives the longest queue (as `triggerBottleneckFlush`). */
const FLUSH_EXTRA_GREEN_SEC = 14;

export interface GenerateOptions {
  /** Bottleneck to plan for (default: the forecast's most severe one). */
  bottleneckNodeId?: string;
  durationMin?: number;
  /** Start of the plans (default: now in simulated time). */
  startIso?: string;
  /** Filled with the bottleneck's congested area and the area diversion's outcome (FEAT-012 R1, R6). */
  report?: AreaDiversionReport;
}

/** What the area-aware diversion generator found for one bottleneck (FEAT-012). */
export interface AreaDiversionReport {
  areaNodeIds?: string[];
  /** `ok`, `no-area-bypass` (with `detail`), or why the plan sets no panel. */
  areaDiversionReason?: string;
  detail?: string;
}

/**
 * Signal plan combined with the area diversion (R7). The generator cannot run
 * the candidates, so "best" is the prior measured on the reference network
 * (FEAT-006 impl note: adaptive mode is the only recommended signal plan, then
 * max-pressure retime, then flush), among the signal plans generated.
 */
export const SIGNAL_PLAN_PRIORITY = ['adaptive', 'retime', 'flush'] as const;

/** The predicted bottlenecks of a forecast, most severe first (then earliest onset). */
export function rankedBottlenecks(f: Forecast | undefined): string[] {
  if (!f) return [];
  return [...f.bottlenecks]
    .sort(
      (a, b) =>
        b.peakSaturationPct - a.peakSaturationPct ||
        (a.onsetMin ?? 0) - (b.onsetMin ?? 0) ||
        a.nodeId.localeCompare(b.nodeId)
    )
    .map((b) => b.nodeId);
}

function resolveNodeId(source: Forecast | IntersectionNode | string | undefined, opts: GenerateOptions): string | undefined {
  if (typeof source === 'string') return source;
  if (!source) return opts.bottleneckNodeId;
  if ('phases' in source) return source.id;
  return opts.bottleneckNodeId ?? rankedBottlenecks(source)[0];
}

/** Greens toward max-pressure (queue and arrivals), keeping the node's cycle length. */
export function maxPressureGreens(node: IntersectionNode): Record<string, number> {
  const pressures = node.phases.map((p) => Math.max(1, p.queueVehicles * 1.35 + p.inflowPerMin * 0.9));
  const total = pressures.reduce((acc, v) => acc + v, 0);
  const budget = node.phases.reduce((acc, p) => acc + p.greenSeconds, 0);
  const greens: Record<string, number> = {};
  node.phases.forEach((p, i) => {
    const target = Math.round((pressures[i] / total) * budget);
    greens[p.id] = Math.max(p.minGreenSeconds, Math.min(p.maxGreenSeconds, target));
  });
  return greens;
}

function distanceSq(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dx = (a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180);
  const dy = a.lat - b.lat;
  return dx * dx + dy * dy;
}

/** Green-wave corridor through the node, or the nearest one to it. */
function nearestCorridor(state: SimulationState, node: IntersectionNode) {
  const presets = Object.values(GREEN_WAVE_PRESETS);
  const through = presets.find((p) => p.plan[node.id]);
  if (through) return through;
  const byId = new Map(state.intersections.map((n) => [n.id, n]));
  let best: (typeof presets)[number] | undefined;
  let bestD = Number.POSITIVE_INFINITY;
  for (const preset of presets) {
    for (const id of Object.keys(preset.plan)) {
      const other = byId.get(id);
      if (!other) continue;
      const d = distanceSq(node, other);
      if (d < bestD) {
        bestD = d;
        best = preset;
      }
    }
  }
  return best;
}

/** Origin that feeds the bottleneck most: upstream (BFS layers) demand weighted by 1 / depth. */
export function feedingOrigin(
  engine: PalmaTrafficEngine,
  state: SimulationState,
  nodeId: string
): { id: string; nodeId: string; ratePerMin: number } | undefined {
  const depthOfNode = new Map<string, number>();
  const graph = buildRoadVectors(state.segments);
  for (const layer of bfsUpstream(graph, nodeId, 3)) {
    for (const segId of layer.segmentIds) {
      const from = graph.vectors.get(segId)?.from;
      if (from && from !== nodeId && !depthOfNode.has(from)) depthOfNode.set(from, layer.depth + 1);
    }
  }
  const origins = engine.getOrigins().filter((o) => o.vehPerHour > 0);
  const pick = (pool: typeof origins, depthOf: (o: (typeof origins)[number]) => number) => {
    let best: { id: string; nodeId: string; ratePerMin: number; weight: number } | undefined;
    for (const o of pool) {
      const ratePerMin = (o.vehPerHour * o.multiplier) / 60;
      const weight = ratePerMin / depthOf(o);
      if (!best || weight > best.weight || (weight === best.weight && o.id < best.id)) {
        best = { id: o.id, nodeId: o.nodeId, ratePerMin, weight };
      }
    }
    return best;
  };
  const upstream = pick(
    origins.filter((o) => depthOfNode.has(o.nodeId)),
    (o) => depthOfNode.get(o.nodeId) as number
  );
  const chosen = upstream ?? pick(origins.filter((o) => o.nodeId === nodeId), () => 1);
  return chosen ? { id: chosen.id, nodeId: chosen.nodeId, ratePerMin: chosen.ratePerMin } : undefined;
}

interface Draft {
  variant: string;
  kind: PlanActionKind;
  label: string;
  actions: PlanAction[];
}

/** Signal plans for one node: retime toward max-pressure, quick flush, adaptive mode. */
function signalPlanDrafts(state: SimulationState, node: IntersectionNode): { drafts: Draft[]; flushAction: PlanAction } {
  const nodeId = node.id;
  const drafts: Draft[] = [];
  const greens = maxPressureGreens(node);
  if (node.phases.some((p) => greens[p.id] !== p.greenSeconds)) {
    drafts.push({
      variant: 'retime',
      kind: 'signal-plan',
      label: `Reprogramación de ${node.code} hacia max-pressure`,
      actions: [{ kind: 'signal-plan', nodeId, greens }],
    });
  }
  let maxIdx = 0;
  node.phases.forEach((p, i) => {
    if (p.queueVehicles > node.phases[maxIdx].queueVehicles) maxIdx = i;
  });
  const flushPhase = node.phases[maxIdx];
  const flushAction: PlanAction = {
    kind: 'signal-plan',
    nodeId,
    greens: { [flushPhase.id]: Math.min(flushPhase.maxGreenSeconds, flushPhase.greenSeconds + FLUSH_EXTRA_GREEN_SEC) },
    flush: true,
  };
  drafts.push({
    variant: 'flush',
    kind: 'signal-plan',
    label: `Descarga rápida en ${node.code}`,
    actions: [flushAction],
  });
  if (state.mode !== 'adaptive') {
    drafts.push({
      variant: 'adaptive',
      kind: 'signal-plan',
      label: 'Modo adaptativo por presión',
      actions: [{ kind: 'signal-plan', nodeId, greens: {}, mode: 'adaptive' }],
    });
  }
  return { drafts, flushAction };
}

/** Lead of an arrival plan's start before the expected docking (FEAT-009 R21). */
export const ARRIVAL_PLAN_LEAD_MIN = 10;

/**
 * FEAT-009 R21: signal-plan candidates for a port's road exit ahead of a ferry or
 * cruise docking. They start `ARRIVAL_PLAN_LEAD_MIN` before the docking (never
 * before now), so a recommended plan can be scheduled to run before the ship docks.
 */
export function generateArrivalCandidates(
  engine: PalmaTrafficEngine,
  exitNodeId: string,
  opts: { dockingIso: string; startIso: string; durationMin?: number; portId: string }
): CandidatePlan[] {
  const state = engine.getState();
  const node = state.intersections.find((n) => n.id === exitNodeId);
  if (!node) return [];
  const { drafts } = signalPlanDrafts(state, node);
  return drafts.map((d) => ({
    id: `${exitNodeId}:arrival-${opts.portId}-${d.variant}~${state.tick}`,
    bottleneckNodeId: exitNodeId,
    label: `${d.label} antes del atraque (${opts.dockingIso.slice(11, 16)})`,
    kind: d.kind,
    actions: d.actions,
    startIso: opts.startIso,
    durationMin: opts.durationMin ?? PLAN_DURATION_MIN,
  }));
}

/**
 * Candidate plans for a predicted bottleneck (R1), at most 8. `source` is a
 * forecast (its most severe bottleneck, or `opts.bottleneckNodeId`), a node or
 * a node id. The live engine is never modified (diversions are previewed on a
 * quiet clone).
 */
export function generateCandidates(
  engine: PalmaTrafficEngine,
  source: Forecast | IntersectionNode | string | undefined,
  opts: GenerateOptions = {}
): CandidatePlan[] {
  const nodeId = resolveNodeId(source, opts);
  if (!nodeId) return [];
  const state = engine.getState();
  const node = state.intersections.find((n) => n.id === nodeId);
  if (!node) return [];
  const byKind: Record<PlanActionKind, Draft[]> = { 'signal-plan': [], 'green-wave': [], diversion: [], metering: [] };

  // Signal plans: retime toward max-pressure, quick flush, adaptive mode.
  const signals = signalPlanDrafts(state, node);
  byKind['signal-plan'].push(...signals.drafts);
  const flushAction = signals.flushAction;

  // Green wave: the corridor through the node, or the nearest one.
  const corridor = nearestCorridor(state, node);
  if (corridor && !(state.mode === 'green-wave' && state.greenWaveCorridor === corridor.id)) {
    byKind['green-wave'].push({
      variant: `wave:${corridor.id}`,
      kind: 'green-wave',
      label: `Onda verde ${corridor.label}`,
      actions: [{ kind: 'green-wave', corridorId: corridor.id }],
    });
  }

  // Diversion (FEAT-012 R7): around the congested area, alone and with the best signal plan.
  const preview = engine.clone({ events: false, history: false });
  const area = preview.createAreaPlan(nodeId);
  const areaNodeIds = area.areaNodeIds ?? [nodeId];
  if (opts.report) {
    opts.report.areaNodeIds = [...areaNodeIds];
    opts.report.areaDiversionReason = area.reason;
    if ('detail' in area) opts.report.detail = area.detail;
  }
  if ('settings' in area && area.settings.some((s) => s.diversionPct > 0)) {
    const areaAction: PlanAction = { kind: 'diversion', planId: area.id, areaBottleneckId: nodeId };
    const label = `Desvío alrededor del área congestionada de ${node.code} (${area.settings.length} PMV, ${areaNodeIds.length} nodos evitados)`;
    byKind.diversion.push({ variant: 'area', kind: 'diversion', label, actions: [areaAction] });
    const best = SIGNAL_PLAN_PRIORITY.map((v) => byKind['signal-plan'].find((d) => d.variant === v)).find((d) => d);
    if (best) {
      byKind.diversion.push({
        variant: `area+${best.variant}`,
        kind: 'diversion',
        label: `${label} + ${best.label.charAt(0).toLowerCase()}${best.label.slice(1)}`,
        actions: [areaAction, ...best.actions],
      });
    }
  }

  // Diversion: FEAT-004 plan for the worst inbound link (previewed on a quiet clone).
  const inbound = state.segments
    .filter((s) => s.toId === nodeId)
    .sort((a, b) => b.currentLoadPct - a.currentLoadPct || a.id.localeCompare(b.id));
  if (inbound.length > 0) {
    for (const seg of inbound.slice(0, 2)) {
      const plan = preview.createPlan(seg.id);
      // A plan whose panels all stay at 0 % is doing nothing (no alternative with a gain).
      if (!plan.settings.some((s) => s.diversionPct > 0)) continue;
      byKind.diversion.push({
        variant: `diversion:${seg.id}`,
        kind: 'diversion',
        label: `Plan de desvío sobre ${seg.name} (${plan.settings.length} PMV, ahorro ${Math.round(plan.expectedSavingSec / 60)} min)`,
        actions: [{ kind: 'diversion', planId: plan.id, targetLinkId: seg.id }],
      });
      break;
    }
  }
  // Diversion: PMV redirections promoted by BFS/DFS over road vectors.
  const redirections = promoteRedirections(buildRoadVectors(state.segments), nodeId, state.panels, 3, node.saturationPct);
  if (redirections.length > 0) {
    const codes = redirections.map((r) => state.panels.find((p) => p.id === r.panelId)?.code ?? r.panelId);
    const panels = redirections.map((r) => ({
      panelId: r.panelId,
      diversionPct: r.diversionPct,
      routeLinkIds: [...r.path.segmentIds],
    }));
    const action: PlanAction = { kind: 'diversion', planId: `rv:${nodeId}`, panels };
    byKind.diversion.push({
      variant: 'redirect',
      kind: 'diversion',
      label: `Redirección ${codes.join(' + ')} (acceso ${redirections[0].approach}, ahorro ${Math.round(redirections[0].savingSec / 60)} min)`,
      actions: [action],
    });
    byKind.diversion.push({
      variant: 'redirect-flush',
      kind: 'diversion',
      label: `Redirección ${codes.join(' + ')} + descarga ${node.code}`,
      actions: [action, flushAction],
    });
  }

  // Gateway metering of the origin that feeds the bottleneck most.
  const origin = feedingOrigin(engine, state, nodeId);
  if (origin && origin.ratePerMin > 0) {
    const originCode = state.intersections.find((n) => n.id === origin.nodeId)?.code ?? origin.nodeId;
    for (const cut of METERING_CUTS) {
      const maxVehPerMin = Math.round(origin.ratePerMin * (1 - cut) * 10) / 10;
      byKind.metering.push({
        variant: `meter-${Math.round(cut * 100)}`,
        kind: 'metering',
        label: `Regulación de acceso en ${originCode} a ${maxVehPerMin} veh/min (−${Math.round(cut * 100)} %)`,
        actions: [{ kind: 'metering', originId: origin.id, maxVehPerMin }],
      });
    }
  }

  // Round-robin by kind so each applicable kind is kept under the cap.
  const queues = (['signal-plan', 'green-wave', 'diversion', 'metering'] as const).map((k) => [...byKind[k]]);
  const drafts: Draft[] = [];
  while (drafts.length < MAX_CANDIDATES && queues.some((q) => q.length > 0)) {
    for (const q of queues) {
      const next = q.shift();
      if (next && drafts.length < MAX_CANDIDATES) drafts.push(next);
    }
  }
  const startIso = opts.startIso ?? state.simDateTime ?? engine.getSimDateTime();
  const durationMin = opts.durationMin ?? PLAN_DURATION_MIN;
  return drafts.map((d) => ({
    id: `${nodeId}:${d.variant}~${state.tick}`,
    bottleneckNodeId: nodeId,
    label: d.label,
    kind: d.kind,
    actions: d.actions,
    startIso,
    durationMin,
    areaNodeIds: [...areaNodeIds],
  }));
}
