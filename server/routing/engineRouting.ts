import type {
  AdvisoryTrigger,
  CorridorSegment,
  DiversionPlan,
  DynamicMessagePanel,
  Incident,
  PanelSetting,
  Route,
  TrafficEvent,
} from '../../shared/types.js';
import type { RouteFollow } from '../network/diversion.js';
import type { RoadGraph } from '../network/graph.js';
import {
  addIncident,
  capacityFactorOf,
  createIncidentStore,
  expireIncidents,
  type IncidentInput,
  type IncidentStore,
  isClosed,
  removeIncident,
} from './incidents.js';
import { type CongestedArea, congestedArea } from './area.js';
import { type AreaBypassMissing, type FlowSnapshot, isAreaBypassMissing, planAroundArea, planForLink } from './planner.js';
import { kShortestRoutes, type LinkCost, linkCostSec } from './router.js';

/** A plan applied later than this after it was computed is stale (design, 409). */
export const PLAN_STALE_SEC = 60;
const PLAN_KEEP = 20;

interface PanelSnapshot {
  diversionPct: number;
  autoBalance: boolean;
  activeMessage: string;
}

interface AppliedPlan {
  plan: DiversionPlan;
  appliedAtSimSec: number;
  /** Panel id → panel fields before the plan touched it (R12 revert). */
  before: Record<string, PanelSnapshot>;
}

/**
 * Routing state of one engine (FEAT-004). Plain data only, so `engine.clone()`
 * (one structuredClone) copies it like the rest of the engine.
 */
export interface RoutingState {
  incidents: IncidentStore;
  plans: Record<string, DiversionPlan>;
  planOrder: string[];
  planSeq: number;
  applied: Record<string, AppliedPlan>;
  /** Panel id → links its diversion uses while a plan controls it. */
  overrides: Record<
    string,
    {
      planId: string;
      primaryLinkId: string;
      alternativeLinkId: string;
      /** Advertised route the diverted vehicles follow (route-following share); `[0]` = alternativeLinkId. */
      routeLinkIds?: string[];
    }
  >;
  /** Segment id → wall-clock ms of its last live travel-time update (R3). */
  liveAtMs: Record<string, number>;
  /** Link id → vehicles/min it carried when its first incident started. */
  preIncidentFlow: Record<string, number>;
  /** Panel id → last plan computed for it and when (R7). */
  panelPlans: Record<string, { planId: string; atSimSec: number }>;
}

export function createRoutingState(): RoutingState {
  return {
    incidents: createIncidentStore(),
    plans: {},
    planOrder: [],
    planSeq: 0,
    applied: {},
    overrides: {},
    liveAtMs: {},
    preIncidentFlow: {},
    panelPlans: {},
  };
}

/** What the routing code needs from the engine. */
export interface RoutingHost {
  graph: RoadGraph;
  panels: DynamicMessagePanel[];
  segments: readonly CorridorSegment[];
  nowSimSec: number;
  nowMs: number;
  event(severity: TrafficEvent['severity'], message: string, intersectionId?: string): void;
  setTrigger(panelId: string, trigger: AdvisoryTrigger): void;
}

function segmentMap(host: RoutingHost): Map<string, CorridorSegment> {
  return new Map(host.segments.map((s) => [s.id, s]));
}

/** Marks live travel-time data for these segments as received now (R3). */
export function markLive(state: RoutingState, segmentIds: Iterable<string>, nowMs: number): void {
  for (const id of segmentIds) state.liveAtMs[id] = nowMs;
}

/** Live link cost of the engine: live factor while fresh, simulated time otherwise, ∞ closed (R3, R4). */
export function routingCost(state: RoutingState, host: RoutingHost): LinkCost {
  const segs = segmentMap(host);
  const cache = new Map<string, number>();
  return (linkId) => {
    const hit = cache.get(linkId);
    if (hit !== undefined) return hit;
    const link = host.graph.links.get(linkId);
    if (!link) return Number.POSITIVE_INFINITY;
    const seg = segs.get(linkId);
    const at = state.liveAtMs[linkId];
    const delay = seg?.googleDelayFactor;
    const value = linkCostSec({
      freeFlowSec: link.freeFlowSec,
      liveFactor: delay,
      liveAgeSec: at !== undefined ? (host.nowMs - at) / 1000 : undefined,
      // The load model's time without the live factor folded in.
      simSec: seg ? seg.travelTimeSec / Math.max(1, delay ?? 1) : undefined,
      closed: isClosed(state.incidents, linkId),
    });
    cache.set(linkId, value);
    return value;
  };
}

function nameOf(host: RoutingHost): (linkId: string) => string {
  const segs = segmentMap(host);
  return (id) => segs.get(id)?.name ?? id;
}

/** k alternative routes between two nodes (R1–R4). */
export function queryRoutes(state: RoutingState, host: RoutingHost, from: string, to: string, k: number): Route[] {
  return kShortestRoutes(host.graph, from, to, k, routingCost(state, host), { nameOf: nameOf(host) });
}

export function flowSnapshot(state: RoutingState, host: RoutingHost): FlowSnapshot {
  const segs = segmentMap(host);
  return {
    nowSimSec: host.nowSimSec,
    panels: host.panels,
    cost: routingCost(state, host),
    demandPerMin: (id) => {
      const seg = segs.get(id);
      return Math.max(seg?.inflowPerMin ?? 0, seg?.outflowPerMin ?? 0, state.preIncidentFlow[id] ?? 0);
    },
    capacityFactor: (id) => capacityFactorOf(state.incidents, id),
    loadPct: (id) => segs.get(id)?.currentLoadPct ?? 0,
    nameOf: nameOf(host),
  };
}

/** Computes and stores a plan for a link (R8–R11); it is not applied. */
export function computePlan(state: RoutingState, host: RoutingHost, targetLinkId: string): DiversionPlan {
  const id = `plan-${++state.planSeq}`;
  return storePlan(state, host, planForLink(host.graph, targetLinkId, flowSnapshot(state, host), { id }));
}

/** Congested area of a bottleneck from the engine's current node saturations (FEAT-012 R1). */
export function areaOf(host: RoutingHost, bottleneckId: string): CongestedArea {
  return congestedArea({ intersections: [...host.graph.nodes.values()] }, host.graph, bottleneckId);
}

/**
 * Computes and stores a diversion plan around a bottleneck's congested area
 * (FEAT-012 R1–R6); it is not applied. Without a bypass it stores nothing and
 * returns the `no-area-bypass` reason.
 */
export function computeAreaPlan(state: RoutingState, host: RoutingHost, bottleneckId: string): DiversionPlan | AreaBypassMissing {
  const result = planAroundArea(host.graph, flowSnapshot(state, host), areaOf(host, bottleneckId), {
    id: `plan-${state.planSeq + 1}`,
  });
  if (isAreaBypassMissing(result)) return result;
  state.planSeq++;
  return storePlan(state, host, result);
}

function storePlan(state: RoutingState, host: RoutingHost, plan: DiversionPlan): DiversionPlan {
  const id = plan.id;
  state.plans[id] = plan;
  state.planOrder.push(id);
  while (state.planOrder.length > PLAN_KEEP) {
    const idx = state.planOrder.findIndex((p) => !state.applied[p]);
    if (idx < 0) break;
    const [old] = state.planOrder.splice(idx, 1);
    delete state.plans[old];
  }
  for (const s of plan.settings) state.panelPlans[s.panelId] = { planId: id, atSimSec: host.nowSimSec };
  return plan;
}

export function controlsPanel(state: RoutingState, panelId: string): boolean {
  return state.overrides[panelId] !== undefined;
}

/** Route an applied plan advertises on a panel, with its setting; undefined if no plan controls the panel. */
export function advertisedRoute(
  state: RoutingState,
  panelId: string
): { plan: DiversionPlan; setting: PanelSetting; route: Route } | undefined {
  for (const applied of Object.values(state.applied)) {
    if (!(panelId in applied.before)) continue;
    const setting = applied.plan.settings.find((s) => s.panelId === panelId);
    const route = applied.plan.alternatives.find((r) => r.id === setting?.advertisedRouteId);
    if (setting && route) return { plan: applied.plan, setting, route };
  }
  return undefined;
}

/** Panels as the flow model must see them: plan-controlled ones divert along the plan's links. */
export function effectivePanels(state: RoutingState, panels: DynamicMessagePanel[]): DynamicMessagePanel[] {
  if (Object.keys(state.overrides).length === 0) return panels;
  return panels.map((p) => {
    const o = state.overrides[p.id];
    return o ? { ...p, primarySegmentId: o.primaryLinkId, alternativeSegmentId: o.alternativeLinkId } : p;
  });
}

/**
 * Advertised routes the flow model makes diverted vehicles follow beyond the
 * first link (design: route-following share), for plan-controlled panels that divert now.
 */
export function routeFollows(state: RoutingState, graph: RoadGraph, panels: readonly DynamicMessagePanel[]): RouteFollow[] {
  const follows: RouteFollow[] = [];
  for (const panel of panels) {
    const o = state.overrides[panel.id];
    if (!o?.routeLinkIds || o.routeLinkIds.length < 2 || !(Math.min(panel.diversionPct, panel.maxDiversionPct) > 0)) continue;
    const primary = graph.links.get(o.primaryLinkId);
    if (!primary || primary.fromId !== panel.sourceNodeId) continue;
    follows.push({ panelId: panel.id, linkIds: o.routeLinkIds });
  }
  return follows;
}

function linkName(host: RoutingHost, linkId: string): string {
  return host.segments.find((s) => s.id === linkId)?.name ?? linkId;
}

/** Restores the panels of an applied plan; returns their codes. No event. */
function undoPlan(state: RoutingState, host: RoutingHost, planId: string): string[] {
  const applied = state.applied[planId];
  if (!applied) return [];
  const codes: string[] = [];
  for (const [panelId, before] of Object.entries(applied.before)) {
    if (state.overrides[panelId]?.planId === planId) delete state.overrides[panelId];
    const panel = host.panels.find((p) => p.id === panelId);
    if (!panel) continue;
    panel.diversionPct = before.diversionPct;
    panel.autoBalance = before.autoBalance;
    panel.activeMessage = before.activeMessage;
    codes.push(panel.code);
  }
  delete state.applied[planId];
  return codes;
}

/** Sets every panel of a plan in one go; returns the codes of the panels set. No event. */
function doPlan(
  state: RoutingState,
  host: RoutingHost,
  plan: DiversionPlan,
  panelFilter: (panel: DynamicMessagePanel) => boolean,
  trigger: AdvisoryTrigger
): string[] {
  // A panel belongs to one plan at a time: older plans sharing a panel are reverted first.
  const touched = new Set(
    plan.settings
      .map((s) => host.panels.find((p) => p.id === s.panelId))
      .filter((p): p is DynamicMessagePanel => p !== undefined && panelFilter(p))
      .map((p) => p.id)
  );
  for (const other of Object.keys(state.applied)) {
    if (other === plan.id) continue;
    if (Object.keys(state.applied[other].before).some((id) => touched.has(id))) undoPlan(state, host, other);
  }
  const applied: AppliedPlan = { plan, appliedAtSimSec: host.nowSimSec, before: {} };
  const codes: string[] = [];
  const routes = new Map(plan.alternatives.map((r) => [r.id, r]));
  for (const setting of plan.settings) {
    const panel = host.panels.find((p) => p.id === setting.panelId);
    if (!panel || !panelFilter(panel)) continue;
    applied.before[panel.id] = {
      diversionPct: panel.diversionPct,
      autoBalance: panel.autoBalance,
      activeMessage: panel.activeMessage,
    };
    panel.diversionPct = Math.max(0, Math.min(panel.maxDiversionPct, Math.round(setting.diversionPct)));
    panel.activeMessage = setting.message;
    host.setTrigger(panel.id, trigger);
    const route = routes.get(setting.advertisedRouteId);
    const primaryLinkId = plan.panelPrimaryLinkIds?.[panel.id]?.[0];
    if (route && primaryLinkId && route.linkIds[0] && route.linkIds[0] !== primaryLinkId) {
      state.overrides[panel.id] = {
        planId: plan.id,
        primaryLinkId,
        alternativeLinkId: route.linkIds[0],
        routeLinkIds: [...route.linkIds],
      };
    } else {
      delete state.overrides[panel.id];
    }
    codes.push(panel.code);
  }
  state.applied[plan.id] = applied;
  return codes;
}

function panelById(host: RoutingHost, id: string): DynamicMessagePanel {
  return host.panels.find((p) => p.id === id) as DynamicMessagePanel;
}

export type ApplyResult = 'ok' | 'not-found' | 'stale';

/** Applies a stored plan to all its panels in the same tick, with one event (R12). */
export function applyPlan(state: RoutingState, host: RoutingHost, planId: string): ApplyResult {
  const plan = state.plans[planId];
  if (!plan) return 'not-found';
  if (host.nowSimSec - (plan.createdAtSimSec ?? host.nowSimSec) > PLAN_STALE_SEC) return 'stale';
  if (state.applied[planId]) undoPlan(state, host, planId);
  const codes = doPlan(state, host, plan, () => true, 'operator');
  host.event(
    'success',
    `Plan de desvío ${plan.id} aplicado sobre ${linkName(host, plan.targetLinkId)}: ${codes.length} paneles (${codes.join(', ')}).`
  );
  return 'ok';
}

export type RevertResult = 'ok' | 'not-found' | 'not-applied';

/** Restores every panel of an applied plan in the same tick, with one event (R12). */
export function revertPlan(state: RoutingState, host: RoutingHost, planId: string): RevertResult {
  if (!state.plans[planId] && !state.applied[planId]) return 'not-found';
  if (!state.applied[planId]) return 'not-applied';
  const codes = undoPlan(state, host, planId);
  host.event('info', `Plan de desvío ${planId} revertido: ${codes.length} paneles restaurados (${codes.join(', ')}).`);
  return 'ok';
}

export function activePlans(state: RoutingState): DiversionPlan[] {
  return Object.values(state.applied).map((a) => a.plan);
}

/**
 * Recomputes the plans touched by an incident change on `linkId` (R7): applied
 * plans whose target or panel primary routes use the link are replaced by a
 * fresh plan; a new incident also plans for its own link, applied automatically
 * to auto-balance panels only (operator-owned panels get a suggestion event).
 */
export function onIncidentChange(
  state: RoutingState,
  host: RoutingHost,
  linkId: string,
  change: 'created' | 'removed'
): DiversionPlan[] {
  const recomputed: DiversionPlan[] = [];
  const handledTargets = new Set<string>();
  for (const applied of Object.values(state.applied)) {
    const plan = applied.plan;
    if (!state.applied[plan.id]) continue;
    const uses =
      plan.targetLinkId === linkId ||
      Object.values(plan.panelPrimaryLinkIds ?? {}).some((ids) => ids.includes(linkId)) ||
      // FEAT-012: an area plan also depends on its bypasses having capacity.
      (plan.areaBottleneckId !== undefined && plan.alternatives.some((r) => r.linkIds.includes(linkId)));
    if (!uses || handledTargets.has(plan.targetLinkId)) continue;
    handledTargets.add(plan.targetLinkId);
    const panelIds = Object.keys(applied.before);
    undoPlan(state, host, plan.id);
    // FEAT-012: an area plan is recomputed around its area, never replaced by a link plan.
    const area = plan.areaBottleneckId ? computeAreaPlan(state, host, plan.areaBottleneckId) : undefined;
    if (area && isAreaBypassMissing(area)) {
      host.event('info', `Plan ${plan.id} retirado: sin desvío útil tras el cambio en ${linkName(host, linkId)}.`);
      continue;
    }
    const fresh = area ?? computePlan(state, host, plan.targetLinkId);
    recomputed.push(fresh);
    if (fresh.settings.some((s) => s.diversionPct > 0)) {
      doPlan(state, host, fresh, (p) => panelIds.includes(p.id) || p.autoBalance, 'auto');
      host.event('info', `Plan ${plan.id} recalculado como ${fresh.id} por cambio de incidencia en ${linkName(host, linkId)}.`);
    } else {
      host.event('info', `Plan ${plan.id} retirado: sin desvío útil tras el cambio en ${linkName(host, linkId)}.`);
    }
  }
  if (change === 'created' && !handledTargets.has(linkId)) {
    const fresh = computePlan(state, host, linkId);
    recomputed.push(fresh);
    const diverting = fresh.settings.filter((s) => s.diversionPct > 0);
    const auto = diverting.filter((s) => panelById(host, s.panelId)?.autoBalance);
    const manual = diverting.filter((s) => !panelById(host, s.panelId)?.autoBalance);
    if (auto.length > 0) {
      const codes = doPlan(state, host, fresh, (p) => auto.some((s) => s.panelId === p.id), 'auto');
      host.event('success', `Desvío automático ${fresh.id} por incidencia en ${linkName(host, linkId)}: ${codes.join(', ')}.`);
    }
    if (manual.length > 0) {
      const codes = manual.map((s) => panelById(host, s.panelId).code);
      host.event('warning', `Plan sugerido ${fresh.id} para ${linkName(host, linkId)}: paneles ${codes.join(', ')} en manual.`);
    }
  }
  return recomputed;
}

/** Creates an incident and reroutes around it in the same tick (R5, R7). */
export function createIncident(state: RoutingState, host: RoutingHost, input: IncidentInput): Incident {
  const seg = host.segments.find((s) => s.id === input.linkId);
  if (!state.incidents.items.some((i) => i.linkId === input.linkId)) {
    state.preIncidentFlow[input.linkId] = Math.max(seg?.inflowPerMin ?? 0, seg?.outflowPerMin ?? 0);
  }
  const incident = addIncident(state.incidents, input, host.nowSimSec);
  host.event(
    'warning',
    incident.type === 'closure'
      ? `Incidencia ${incident.id}: corte total en ${linkName(host, incident.linkId)}.`
      : `Incidencia ${incident.id}: capacidad al ${Math.round(incident.capacityFactor * 100)}% en ${linkName(host, incident.linkId)}.`
  );
  onIncidentChange(state, host, incident.linkId, 'created');
  return incident;
}

function afterRemoval(state: RoutingState, host: RoutingHost, incident: Incident, expired: boolean): void {
  if (!state.incidents.items.some((i) => i.linkId === incident.linkId)) delete state.preIncidentFlow[incident.linkId];
  host.event(
    'info',
    `Incidencia ${incident.id} ${expired ? 'finalizada' : 'retirada'}: ${linkName(host, incident.linkId)} recupera capacidad.`
  );
  onIncidentChange(state, host, incident.linkId, 'removed');
}

export function deleteIncident(state: RoutingState, host: RoutingHost, id: string): Incident | undefined {
  const incident = removeIncident(state.incidents, id);
  if (incident) afterRemoval(state, host, incident, false);
  return incident;
}

/** Removes incidents whose end time has passed in simulated time (R6). */
export function expireDueIncidents(state: RoutingState, host: RoutingHost): Incident[] {
  const expired = expireIncidents(state.incidents, host.nowSimSec);
  for (const incident of expired) afterRemoval(state, host, incident, true);
  return expired;
}
