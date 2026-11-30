import type { Incident } from '../../shared/types.js';
import { linkVehicles } from '../network/flow.js';
import type { RoadGraph } from '../network/graph.js';

export interface IncidentInput {
  linkId: string;
  type: 'closure' | 'capacity';
  /** Share of capacity left, 0–1 (forced to 0 for a closure). */
  capacityFactor: number;
  /** Duration in simulated minutes; missing = until removed. */
  durationMin?: number;
  source?: string;
}

/** Plain-data incident store (kept structured-clone friendly for `engine.clone()`). */
export interface IncidentStore {
  seq: number;
  items: Incident[];
}

export function createIncidentStore(): IncidentStore {
  return { seq: 0, items: [] };
}

/** Adds an incident at simulated second `nowSimSec` (R5). */
export function addIncident(store: IncidentStore, input: IncidentInput, nowSimSec: number): Incident {
  const factor = input.type === 'closure' ? 0 : Math.max(0, Math.min(1, input.capacityFactor));
  const incident: Incident = {
    id: `inc-${++store.seq}`,
    linkId: input.linkId,
    type: input.type,
    capacityFactor: factor,
    createdAtSimSec: nowSimSec,
    ...(input.durationMin !== undefined ? { endsAtSimSec: nowSimSec + input.durationMin * 60 } : {}),
    source: input.source ?? 'operator',
  };
  store.items.push(incident);
  return incident;
}

export function removeIncident(store: IncidentStore, id: string): Incident | undefined {
  const idx = store.items.findIndex((i) => i.id === id);
  if (idx < 0) return undefined;
  return store.items.splice(idx, 1)[0];
}

/** Removes and returns the incidents whose end time has passed at `nowSimSec` (R6). */
export function expireIncidents(store: IncidentStore, nowSimSec: number): Incident[] {
  const expired = store.items.filter((i) => i.endsAtSimSec !== undefined && i.endsAtSimSec <= nowSimSec);
  if (expired.length > 0) store.items = store.items.filter((i) => !expired.includes(i));
  return expired;
}

/** Capacity factor left on a link: the smallest of its incidents (1 = no incident). */
export function capacityFactorOf(store: IncidentStore, linkId: string): number {
  let factor = 1;
  for (const i of store.items) if (i.linkId === linkId) factor = Math.min(factor, i.capacityFactor);
  return factor;
}

export function isClosed(store: IncidentStore, linkId: string): boolean {
  return capacityFactorOf(store, linkId) <= 0;
}

export interface IncidentLimiter {
  /** Call right before a phase of `nodeId` discharges (via `FlowContext.movementsFor`). */
  beforeDischarge(nodeId: string): void;
  /** Restores the link storages after the step; vehicle counts are never touched. */
  restore(): void;
}

interface LimitedLink {
  id: string;
  fromId: string;
  storage: number;
  allowance: number;
  movingStart: number;
  arrivingThisStep: number;
}

/**
 * Applies incidents to the flow model for one step of `dtSec` ending at `nowSec`
 * (R5): a link with factor f accepts at most f × capacity × dt vehicles in the
 * step (0 for a closure), so its inflow — and in steady state its outflow —
 * scales by f. Vehicles already on the link still leave.
 *
 * The cap works through the link's free storage: storage is lowered to the
 * vehicles on the link plus what may still enter, and tightened again before each
 * upstream discharge so vehicles leaving the link in the same step do not open
 * extra room.
 */
export function limitIncidentLinks(
  graph: RoadGraph,
  store: IncidentStore,
  nowSec: number,
  dtSec: number
): IncidentLimiter {
  const limited: LimitedLink[] = [];
  const seen = new Set<string>();
  for (const incident of store.items) {
    if (seen.has(incident.linkId)) continue;
    seen.add(incident.linkId);
    const link = graph.links.get(incident.linkId);
    if (!link) continue;
    const factor = capacityFactorOf(store, link.id);
    if (factor >= 1) continue;
    let arriving = 0;
    for (const c of link.cohorts) if (c.readyAtSec <= nowSec) arriving += c.vehicles;
    const entry: LimitedLink = {
      id: link.id,
      fromId: link.fromId,
      storage: link.storageVeh,
      allowance: (factor * link.capacityVehPerMin * dtSec) / 60,
      movingStart: link.movingVeh,
      arrivingThisStep: arriving,
    };
    limited.push(entry);
    link.storageVeh = Math.min(entry.storage, linkVehicles(link) + entry.allowance);
  }
  return {
    beforeDischarge(nodeId: string): void {
      for (const entry of limited) {
        if (entry.fromId !== nodeId) continue;
        const link = graph.links.get(entry.id);
        if (!link) continue;
        // Entered so far = moving now − (moving at start − cohorts that reached the stop line).
        const entered = Math.max(0, link.movingVeh - (entry.movingStart - entry.arrivingThisStep));
        const left = Math.max(0, entry.allowance - entered);
        link.storageVeh = Math.min(entry.storage, linkVehicles(link) + left);
      }
    },
    restore(): void {
      for (const entry of limited) {
        const link = graph.links.get(entry.id);
        if (link) link.storageVeh = entry.storage;
      }
    },
  };
}
