import type { DiversionPlan, DynamicMessagePanel, PanelSetting, Route } from '../../shared/types.js';
import type { LinkState, RoadGraph } from '../network/graph.js';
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
