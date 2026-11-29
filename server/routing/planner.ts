import type { DiversionPlan, DynamicMessagePanel, PanelSetting, Route } from '../../shared/types.js';
import { phaseKey, type LinkState, type RoadGraph } from '../network/graph.js';
import { type CongestedArea, throughShare } from './area.js';
import { kShortestRoutes, type LinkCost, shortestPath, toRoute } from './router.js';

/** Diverted flow on an alternative link stays below this share of its spare capacity (R9). */
export const SPARE_CAPACITY_SHARE = 0.8;
/** An alternative must save at least this share of the primary time… (R10) */
export const MIN_GAIN_SHARE = 0.1;
/** …and at least this many seconds (R10). */
export const MIN_GAIN_SEC = 60;
/** Diversion aims to bring the target link down to this load. */
export const TARGET_LOAD_SHARE = 0.85;
/** A panel counts as upstream when its primary route reaches the target within this many links. */
export const MAX_UPSTREAM_LINKS = 4;
/** Closed links cost this multiple of free-flow time when timing a primary route through them. */
export const CLOSURE_TIME_PENALTY = 10;
export const ALTERNATIVES_PER_PANEL = 3;

/** What the planner needs to know about the current flow (engine snapshot). */
export interface FlowSnapshot {
  nowSimSec: number;
  panels: readonly DynamicMessagePanel[];
  /** Live link cost in seconds; `Infinity` for a closed link (router R3, R4). */
  cost: LinkCost;
  /** Vehicles per minute that want to use the link (inflow, outflow or pre-incident flow). */
  demandPerMin(linkId: string): number;
  /** Capacity factor left by incidents (1 = none). */
  capacityFactor(linkId: string): number;
  /** Link load in % (occupancy and outflow, FEAT-002 R12). */
  loadPct(linkId: string): number;
  nameOf?(linkId: string): string;
}

export interface PlanOptions {
  id?: string;
  k?: number;
  maxUpstreamLinks?: number;
}

/** Panel message of a diverting setting (R13): route name and whole-minute saving. */
export function diversionMessage(routeName: string, savingSec: number): string {
  return `${routeName.toUpperCase()} · AHORRA ${Math.max(0, Math.round(savingSec / 60))} MIN`;
}

export const NO_DIVERSION_MESSAGE = 'CIRCULACIÓ NORMAL';

/** An alternative is worth advertising only with ≥ 10 % and ≥ 60 s saving (R10). */
export function hasGain(primarySec: number, alternativeSec: number): boolean {
  const saving = primarySec - alternativeSec;
  return saving >= MIN_GAIN_SEC && saving >= MIN_GAIN_SHARE * primarySec;
}

function spareCapacity(g: RoadGraph, snap: FlowSnapshot, linkId: string): number {
  const link = g.links.get(linkId) as LinkState;
  return Math.max(0, link.capacityVehPerMin * snap.capacityFactor(linkId) - snap.demandPerMin(linkId));
}

interface PanelCandidate {
  panel: DynamicMessagePanel;
  primary: Route;
  alternatives: Route[];
  best?: Route;
  /** Vehicles per minute on the panel's primary first link. */
  flow: number;
  /** Links of the advertised route that receive extra flow. */
  extraLinks: string[];
  desired: number;
}

/**
 * Diversion plan for a congested link (R8–R11): every panel upstream of the link,
 * its best alternative with enough gain, and a diversion sized so the extra flow
 * of all panels together stays under 80 % of each alternative link's spare capacity.
 */
export function planForLink(g: RoadGraph, linkId: string, snap: FlowSnapshot, opts: PlanOptions = {}): DiversionPlan {
  const target = g.links.get(linkId);
  if (!target) throw new Error(`Unknown link ${linkId}`);
  const k = opts.k ?? ALTERNATIVES_PER_PANEL;
  const maxUpstream = opts.maxUpstreamLinks ?? MAX_UPSTREAM_LINKS;
  const nameOf = snap.nameOf ?? ((id: string) => id);
  const primaryCost: LinkCost = (id) => {
    const c = snap.cost(id);
    if (Number.isFinite(c)) return c;
    return (g.links.get(id) as LinkState).freeFlowSec * CLOSURE_TIME_PENALTY;
  };
  const altCost: LinkCost = (id) => (id === linkId ? Number.POSITIVE_INFINITY : snap.cost(id));
  const banTarget = new Set([linkId]);
  const banExit = new Set([target.toId]);

  const candidates: PanelCandidate[] = [];
  for (const panel of snap.panels) {
    if (!g.nodes.has(panel.sourceNodeId) || panel.sourceNodeId === target.toId) continue;
    const prefix =
      panel.sourceNodeId === target.fromId
        ? []
        : shortestPath(g, panel.sourceNodeId, target.fromId, primaryCost, banTarget, banExit);
    if (!prefix || prefix.length + 1 > maxUpstream) continue;
    const primaryIds = [...prefix, linkId];
    const primary = toRoute(g, primaryIds, primaryCost, { nameOf });
    const inPrimary = new Set(primaryIds);
    const alternatives = kShortestRoutes(g, panel.sourceNodeId, target.toId, k, altCost)
      .filter((r) => r.linkIds[0] !== primaryIds[0])
      .map((r) => {
        // Name an alternative after its longest link off the primary route.
        let best = r.linkIds[0];
        let bestM = -1;
        for (const id of r.linkIds) {
          const m = inPrimary.has(id) ? -1 : (g.links.get(id) as LinkState).lengthMeters;
          if (m > bestM) {
            bestM = m;
            best = id;
          }
        }
        return { ...r, name: nameOf(best) };
      });
    const best = alternatives.find((r) => hasGain(primary.liveSec, r.liveSec));
    const first = primaryIds[0];
    candidates.push({
      panel,
      primary,
      alternatives,
      best,
      flow: Math.max(0, snap.demandPerMin(first)),
      extraLinks: best ? best.linkIds.filter((id) => !inPrimary.has(id)) : [],
      desired: 0,
    });
  }

  // Vehicles per minute that must leave the target to bring it to 85 % load.
  const demand = snap.demandPerMin(linkId);
  const effectiveCap = target.capacityVehPerMin * snap.capacityFactor(linkId);
  let need = Math.max(0, demand - TARGET_LOAD_SHARE * effectiveCap);
  const load = snap.loadPct(linkId);
  if (need <= 0 && load > TARGET_LOAD_SHARE * 100) need = (demand * (load - TARGET_LOAD_SHARE * 100)) / load;

  const active = candidates.filter((c) => c.best && c.flow > 0);
  // A closed target takes nobody: everything the panels send towards it must divert.
  if (effectiveCap <= 0) need = Math.max(need, active.reduce((acc, c) => acc + c.flow, 0));
  const feed = active.reduce((acc, c) => acc + Math.min(c.flow, Math.max(demand, need)), 0);
  const share = feed > 0 ? Math.min(1, need / feed) : 0;
  for (const c of active) c.desired = c.flow * Math.min(c.panel.maxDiversionPct / 100, share);

  // Shared spare-capacity budget per alternative link (R9, R11).
  const demandOnLink = new Map<string, number>();
  for (const c of active) for (const id of c.extraLinks) demandOnLink.set(id, (demandOnLink.get(id) ?? 0) + c.desired);
  const scaleOfLink = new Map<string, number>();
  for (const [id, total] of demandOnLink) {
    const budget = SPARE_CAPACITY_SHARE * spareCapacity(g, snap, id);
    scaleOfLink.set(id, total > 0 ? Math.min(1, budget / total) : 1);
  }

  const settings: PanelSetting[] = [];
  const panelPrimaryLinkIds: Record<string, string[]> = {};
  let savedVehSec = 0;
  let divertedTotal = 0;
  let anyGain = false;
  let anyAlternative = false;
  for (const c of candidates) {
    panelPrimaryLinkIds[c.panel.id] = c.primary.linkIds;
    if (c.alternatives.length > 0) anyAlternative = true;
    if (c.best) anyGain = true;
    let pct = 0;
    let saving = 0;
    if (c.best && c.desired > 0) {
      let scale = 1;
      for (const id of c.extraLinks) scale = Math.min(scale, scaleOfLink.get(id) ?? 1);
      pct = Math.min(c.panel.maxDiversionPct, Math.floor(((c.desired * scale) / c.flow) * 100 + 1e-9));
      pct = Math.max(0, pct);
      saving = c.primary.liveSec - c.best.liveSec;
    }
    const divertedVehPerMin = (pct / 100) * c.flow;
    savedVehSec += divertedVehPerMin * saving;
    divertedTotal += divertedVehPerMin;
    const advertised = c.best ?? c.alternatives[0] ?? c.primary;
    settings.push({
      panelId: c.panel.id,
      diversionPct: pct,
      advertisedRouteId: advertised.id,
      message: pct > 0 && c.best ? diversionMessage(c.best.name, saving) : NO_DIVERSION_MESSAGE,
      savingSec: Math.round(Math.max(0, saving)),
      divertedVehPerMin: Math.round(divertedVehPerMin * 100) / 100,
    });
  }

  const main = candidates.reduce<PanelCandidate | undefined>((m, c) => (!m || c.flow > m.flow ? c : m), undefined);
  const alternatives: Route[] = [];
  const seenRoutes = new Set<string>();
  for (const c of [main, ...candidates]) {
    if (!c) continue;
    for (const r of c.best ? [c.best, ...c.alternatives] : c.alternatives) {
      if (!seenRoutes.has(r.id)) {
        seenRoutes.add(r.id);
        alternatives.push(r);
      }
    }
  }

  let reason = 'ok';
  if (candidates.length === 0) reason = 'no-upstream-panel';
  else if (!anyAlternative) reason = 'no-alternative';
  else if (!anyGain) reason = 'no-gain';
  else if (need <= 0) reason = 'not-congested';
  else if (divertedTotal <= 0) reason = 'no-spare-capacity';

  return {
    id: opts.id ?? `plan-${linkId}-${Math.round(snap.nowSimSec)}`,
    targetLinkId: linkId,
    primary: main?.primary ?? toRoute(g, [linkId], primaryCost, { nameOf }),
    alternatives,
    settings,
    expectedSavingSec: divertedTotal > 0 ? Math.round(savedVehSec / divertedTotal) : 0,
    reason,
    createdAtSimSec: snap.nowSimSec,
    panelPrimaryLinkIds,
  };
}

/* ---------- FEAT-012: diversions around a congested area ---------- */

/** A bypass may take at most this multiple of the primary route's free-flow time (FEAT-012 R6). */
export const AREA_BYPASS_MAX_TIME_FACTOR = 1.5;
/** Gateway panels are considered up to this many links upstream of the area (R5, beyond the 4 preferred). */
export const MAX_GATEWAY_UPSTREAM_LINKS = 8;
/** A panel the shared budget scales below this diversion (%) is dropped from the plan (design). */
export const MIN_AREA_DIVERSION_PCT = 5;

/** No route avoids the area (R6): `no-panel` = no panel upstream of it, `no-route` = no bypass within 1.5×. */
export interface AreaBypassMissing {
  reason: 'no-area-bypass';
  detail: 'no-panel' | 'no-route';
  bottleneckId: string;
  areaNodeIds: string[];
}

/** One panel that can divert around the area, as ranked by `rankAreaPanels` (R5). */
export interface AreaPanelCandidate {
  panel: DynamicMessagePanel;
  /** Links upstream of the area (1 = the panel's source feeds an area node directly). */
  depth: number;
  gateway: boolean;
  /** Source → area → first node after the area: the path into the area that carries most flow. */
  primary: Route;
  bypass: Route;
  /** Vehicles per minute on the panel's primary first link. */
  linkFlow: number;
  /** Vehicles per minute of that flow that follow the primary route to the area. */
  routeFlow: number;
  /** Through share of the primary across the area (R4). */
  through: number;
  /** Vehicles per minute the panel may divert before the shared budget: min(max diversion, through-flow). */
  divertable: number;
  /** Bypass links off the primary up to and including the link entering the rejoin node (R3). */
  budgetLinks: string[];
}

/** Links upstream of the area: node id → fewest links from it to an area node (BFS on incoming links). */
function upstreamDepths(g: RoadGraph, area: CongestedArea, maxDepth: number): Map<string, number> {
  const depth = new Map<string, number>();
  let frontier = [...area.nodeIds].sort();
  for (let d = 1; d <= maxDepth && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const l of g.incoming.get(id) ?? []) {
        const from = (g.links.get(l) as LinkState).fromId;
        if (area.nodeIds.has(from) || depth.has(from)) continue;
        depth.set(from, d);
        next.push(from);
      }
    }
    frontier = next;
  }
  return depth;
}

/** Share of the phase discharge at the end of `linkId` that turns onto `nextLinkId`. */
function turnRatio(g: RoadGraph, linkId: string, nextLinkId: string): number {
  const link = g.links.get(linkId) as LinkState;
  const moves = g.movements.get(phaseKey(link.toId, link.toPhaseIndex)) ?? [];
  let total = 0;
  let onto = 0;
  for (const m of moves) {
    if (!(m.ratio > 0)) continue;
    total += m.ratio;
    if (m.toLinkId === nextLinkId) onto += m.ratio;
  }
  return total > 0 ? onto / total : 0;
}

/**
 * Primary route of a panel across the area and the flow on it: of the loopless
 * paths from the panel's source into the area (at most `maxLinks` links), the one
 * that carries the most vehicles — flow on its first link × the turning ratios
 * along it — then the dominant open turn at each area node until the first node
 * outside the area (the rejoin node). Undefined when no traffic reaches the area.
 */
function areaPrimary(
  g: RoadGraph,
  source: string,
  area: CongestedArea,
  snap: FlowSnapshot,
  maxLinks: number
): { linkIds: string[]; routeFlow: number } | undefined {
  let best: { linkIds: string[]; routeFlow: number } | undefined;
  const path: string[] = [];
  const onPath = new Set<string>([source]);
  const visit = (node: string, flow: number) => {
    for (const linkId of g.outgoing.get(node) ?? []) {
      const link = g.links.get(linkId) as LinkState;
      if (onPath.has(link.toId)) continue;
      const prev = path[path.length - 1];
      const f = prev === undefined ? Math.max(0, snap.demandPerMin(linkId)) : flow * turnRatio(g, prev, linkId);
      if (!(f > 0)) continue;
      path.push(linkId);
      if (area.nodeIds.has(link.toId)) {
        if (!best || f > best.routeFlow + 1e-12) best = { linkIds: [...path], routeFlow: f };
      } else if (path.length < maxLinks) {
        onPath.add(link.toId);
        visit(link.toId, f);
        onPath.delete(link.toId);
      }
      path.pop();
    }
  };
  visit(source, 0);
  if (!best) return undefined;
  const ids = best.linkIds;
  const visited = new Set<string>([source, ...ids.map((id) => (g.links.get(id) as LinkState).toId)]);
  for (let guard = 0; guard <= area.nodeIds.size; guard++) {
    const last = g.links.get(ids[ids.length - 1]) as LinkState;
    if (!area.nodeIds.has(last.toId)) return { linkIds: ids, routeFlow: best.routeFlow };
    const moves = g.movements.get(phaseKey(last.toId, last.toPhaseIndex)) ?? [];
    let turn: { id: string; ratio: number } | undefined;
    for (const m of moves) {
      if (m.toLinkId === null || !(m.ratio > 0)) continue;
      const to = g.links.get(m.toLinkId);
      // Through traffic cannot cross a closed link.
      if (!to || visited.has(to.toId) || !Number.isFinite(snap.cost(to.id))) continue;
      if (!turn || m.ratio > turn.ratio || (m.ratio === turn.ratio && m.toLinkId < turn.id)) turn = { id: m.toLinkId, ratio: m.ratio };
    }
    if (!turn) {
      // No open turn of that phase (e.g. its exit is closed): through traffic needs another open way out.
      let cheapest = Number.POSITIVE_INFINITY;
      for (const id of g.outgoing.get(last.toId) ?? []) {
        const c = snap.cost(id);
        if (visited.has((g.links.get(id) as LinkState).toId) || !(c < cheapest)) continue;
        cheapest = c;
        turn = { id, ratio: 0 };
      }
    }
    if (!turn) return undefined;
    ids.push(turn.id);
    visited.add((g.links.get(turn.id) as LinkState).toId);
  }
  return undefined;
}

/**
 * Panels that can divert around the area (R2, R5, R6), ranked: panels up to 4
 * links upstream first, then gateway panels up to 8 links upstream, each group
 * by largest divertable through-flow. Each has a bypass from its source to the
 * primary's rejoin node that enters no area node and takes at most 1.5 × the
 * primary's free-flow time.
 */
export function rankAreaPanels(
  g: RoadGraph,
  snap: FlowSnapshot,
  area: CongestedArea,
  opts: { k?: number; maxUpstreamLinks?: number; maxGatewayUpstreamLinks?: number } = {}
): { candidates: AreaPanelCandidate[]; upstreamPanels: number } {
  const maxUpstream = opts.maxUpstreamLinks ?? MAX_UPSTREAM_LINKS;
  const maxGateway = Math.max(maxUpstream, opts.maxGatewayUpstreamLinks ?? MAX_GATEWAY_UPSTREAM_LINKS);
  const depths = upstreamDepths(g, area, maxGateway);
  const nameOf = snap.nameOf ?? ((id: string) => id);
  const primaryCost: LinkCost = (id) => {
    const c = snap.cost(id);
    if (Number.isFinite(c)) return c;
    return (g.links.get(id) as LinkState).freeFlowSec * CLOSURE_TIME_PENALTY;
  };
  const candidates: AreaPanelCandidate[] = [];
  let upstreamPanels = 0;
  for (const panel of snap.panels) {
    const source = panel.sourceNodeId;
    const depth = depths.get(source);
    if (depth === undefined || area.nodeIds.has(source)) continue;
    const gateway = g.nodes.get(source)?.kind === 'island-gateway';
    if (depth > maxUpstream && !gateway) continue;
    upstreamPanels++;
    const found = areaPrimary(g, source, area, snap, maxGateway);
    if (!found) continue;
    const primaryIds = found.linkIds;
    const primary = toRoute(g, primaryIds, primaryCost, { nameOf });
    const rejoin = (g.links.get(primaryIds[primaryIds.length - 1]) as LinkState).toId;
    const inPrimary = new Set(primaryIds);
    const maxSec = AREA_BYPASS_MAX_TIME_FACTOR * primary.freeFlowSec;
    const bypass = kShortestRoutes(g, source, rejoin, opts.k ?? ALTERNATIVES_PER_PANEL, snap.cost, {
      excludeNodeIds: area.nodeIds,
    }).find((r) => r.linkIds[0] !== primaryIds[0] && r.liveSec <= maxSec + 1e-9);
    if (!bypass) continue;
    // Name the bypass after its longest link off the primary route.
    let named = bypass.linkIds[0];
    let namedM = -1;
    for (const id of bypass.linkIds) {
      const m = inPrimary.has(id) ? -1 : (g.links.get(id) as LinkState).lengthMeters;
      if (m > namedM) {
        namedM = m;
        named = id;
      }
    }
    const linkFlow = Math.max(0, snap.demandPerMin(primaryIds[0]));
    const routeFlow = found.routeFlow;
    const through = throughShare(g, primaryIds, area);
    const divertable = Math.min((panel.maxDiversionPct / 100) * linkFlow, through * routeFlow);
    candidates.push({
      panel,
      depth,
      gateway,
      primary,
      bypass: { ...bypass, name: nameOf(named) },
      linkFlow,
      routeFlow,
      through,
      divertable,
      budgetLinks: bypass.linkIds.filter((id) => !inPrimary.has(id)),
    });
  }
  const preferred = (c: AreaPanelCandidate) => (c.depth <= maxUpstream ? 0 : 1);
  candidates.sort(
    (a, b) => preferred(a) - preferred(b) || b.divertable - a.divertable || a.panel.id.localeCompare(b.panel.id)
  );
  return { candidates, upstreamPanels };
}

/**
 * Diversion plan around the congested area of a bottleneck (FEAT-012 R2–R6):
 * ranked upstream panels divert their through-traffic onto bypasses that avoid
 * every area node, capped by the panel's maximum diversion, the through share
 * and a shared budget of 80 % of the spare capacity of every bypass link up to
 * the rejoin node (scaled proportionally; a panel scaled below 5 % is dropped).
 */
export function planAroundArea(
  g: RoadGraph,
  snap: FlowSnapshot,
  area: CongestedArea,
  opts: PlanOptions & { maxGatewayUpstreamLinks?: number } = {}
): DiversionPlan | AreaBypassMissing {
  const areaNodeIds = [...area.nodeIds].sort();
  const { candidates, upstreamPanels } = rankAreaPanels(g, snap, area, opts);
  if (candidates.length === 0) {
    return { reason: 'no-area-bypass', detail: upstreamPanels === 0 ? 'no-panel' : 'no-route', bottleneckId: area.bottleneckId, areaNodeIds };
  }

  // Shared spare-capacity budget per bypass link up to the rejoin link (R3), scaled proportionally.
  const demandOnLink = new Map<string, number>();
  for (const c of candidates) for (const id of c.budgetLinks) demandOnLink.set(id, (demandOnLink.get(id) ?? 0) + c.divertable);
  const scaleOfLink = new Map<string, number>();
  for (const [id, total] of demandOnLink) {
    const budget = SPARE_CAPACITY_SHARE * spareCapacity(g, snap, id);
    scaleOfLink.set(id, total > 0 ? Math.min(1, budget / total) : 1);
  }

  const settings: PanelSetting[] = [];
  const panelPrimaryLinkIds: Record<string, string[]> = {};
  const alternatives: Route[] = [];
  let savedVehSec = 0;
  let divertedTotal = 0;
  for (const c of candidates) {
    let scale = 1;
    for (const id of c.budgetLinks) scale = Math.min(scale, scaleOfLink.get(id) ?? 1);
    const pct =
      c.linkFlow > 0
        ? Math.min(c.panel.maxDiversionPct, Math.max(0, Math.floor(((c.divertable * scale) / c.linkFlow) * 100 + 1e-9)))
        : 0;
    if (pct < MIN_AREA_DIVERSION_PCT) continue;
    const saving = Math.max(0, c.primary.liveSec - c.bypass.liveSec);
    const divertedVehPerMin = (pct / 100) * c.linkFlow;
    savedVehSec += divertedVehPerMin * saving;
    divertedTotal += divertedVehPerMin;
    panelPrimaryLinkIds[c.panel.id] = c.primary.linkIds;
    if (!alternatives.some((r) => r.id === c.bypass.id)) alternatives.push(c.bypass);
    settings.push({
      panelId: c.panel.id,
      diversionPct: pct,
      advertisedRouteId: c.bypass.id,
      message: diversionMessage(c.bypass.name, saving),
      savingSec: Math.round(saving),
      divertedVehPerMin: Math.round(divertedVehPerMin * 100) / 100,
    });
  }

  const main = candidates[0];
  const intoBottleneck =
    main.primary.linkIds.find((id) => (g.links.get(id) as LinkState).toId === area.bottleneckId) ?? main.primary.linkIds[0];
  const reason = settings.length > 0 ? 'ok' : candidates.every((c) => c.divertable <= 0) ? 'no-through-traffic' : 'no-spare-capacity';
  return {
    id: opts.id ?? `area-${area.bottleneckId}-${Math.round(snap.nowSimSec)}`,
    targetLinkId: intoBottleneck,
    primary: main.primary,
    alternatives: alternatives.length > 0 ? alternatives : [main.bypass],
    settings,
    expectedSavingSec: divertedTotal > 0 ? Math.round(savedVehSec / divertedTotal) : 0,
    reason,
    createdAtSimSec: snap.nowSimSec,
    panelPrimaryLinkIds,
    areaBottleneckId: area.bottleneckId,
    areaNodeIds,
  };
}

/** True when `planAroundArea` found no bypass (R6). */
export function isAreaBypassMissing(p: DiversionPlan | AreaBypassMissing): p is AreaBypassMissing {
  return p.reason === 'no-area-bypass' && !('settings' in p);
}

/**
 * Default plan of a panel (R15): its fixed primary and alternative corridors and
 * its current diversion, used whenever no computed plan applies.
 */
export function defaultPlanFor(g: RoadGraph, panel: DynamicMessagePanel, cost: LinkCost): DiversionPlan | null {
  if (!g.links.has(panel.primarySegmentId) || !g.links.has(panel.alternativeSegmentId)) return null;
  const primary = toRoute(g, [panel.primarySegmentId], cost);
  primary.name = panel.primaryLabel;
  const alternative = toRoute(g, [panel.alternativeSegmentId], cost);
  alternative.name = panel.alternativeLabel;
  return {
    id: `default-${panel.id}`,
    targetLinkId: panel.primarySegmentId,
    primary,
    alternatives: [alternative],
    settings: [
      {
        panelId: panel.id,
        diversionPct: panel.diversionPct,
        advertisedRouteId: alternative.id,
        message: panel.activeMessage,
      },
    ],
    expectedSavingSec: Math.max(0, Math.round(primary.liveSec - alternative.liveSec)),
    reason: 'default',
    panelPrimaryLinkIds: { [panel.id]: [panel.primarySegmentId] },
  };
}
