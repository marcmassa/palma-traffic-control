/**
 * Server side of WebSocket protocol v2 (FEAT-007 R9, R10): the delta between
 * two dynamic states. Entities are compared shallowly field by field; numbers
 * exactly (they are already rounded to display precision by `splitState`),
 * objects and arrays by value.
 */
import type { DeltaPatch, DynamicState, TrafficEvent } from '../../shared/types.js';
import { WS_EVENT_LIMIT } from '../../shared/wsProtocol.js';

export { applyPatch, composeState, isEmptyPatch, splitState } from '../../shared/wsProtocol.js';

type Obj = Record<string, unknown>;

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Changed fields of one entity; `null` marks a removed field. Undefined when nothing changed. */
function diffFields(prev: Obj | undefined, next: Obj): Obj | undefined {
  if (!prev) return { ...next };
  let out: Obj | undefined;
  for (const [key, value] of Object.entries(next)) {
    if (!sameValue(prev[key], value)) (out ??= {})[key] = value;
  }
  for (const key of Object.keys(prev)) {
    if (!(key in next)) (out ??= {})[key] = null;
  }
  return out;
}

function diffEntities(prev: Record<string, Obj>, next: Record<string, Obj>): Record<string, Obj | null> | undefined {
  let out: Record<string, Obj | null> | undefined;
  for (const [id, entity] of Object.entries(next)) {
    const fields = diffFields(prev[id], entity);
    if (fields) (out ??= {})[id] = fields;
  }
  for (const id of Object.keys(prev)) {
    if (!(id in next)) (out ??= {})[id] = null;
  }
  return out;
}

function diffEvents(prev: TrafficEvent[], next: TrafficEvent[]): Pick<DeltaPatch, 'events' | 'eventsAll'> {
  if (sameValue(prev, next)) return {};
  const known = new Set(prev.map((e) => e.id));
  let fresh = 0;
  while (fresh < next.length && !known.has(next[fresh].id)) fresh++;
  const added = next.slice(0, fresh);
  const candidate = [...added, ...prev].slice(0, WS_EVENT_LIMIT);
  if (added.length > 0 && sameValue(candidate, next)) return { events: added };
  return { eventsAll: next };
}

/** Delta that turns `prev` into `next` under `applyPatch` (R10). */
export function diff(prev: DynamicState, next: DynamicState): DeltaPatch {
  const patch: DeltaPatch = {};
  const asRecords = (s: DynamicState, key: 'intersections' | 'segments' | 'panels') =>
    s[key] as unknown as Record<string, Obj>;
  const intersections = diffEntities(asRecords(prev, 'intersections'), asRecords(next, 'intersections'));
  if (intersections) patch.intersections = intersections as DeltaPatch['intersections'];
  const segments = diffEntities(asRecords(prev, 'segments'), asRecords(next, 'segments'));
  if (segments) patch.segments = segments as DeltaPatch['segments'];
  const panels = diffEntities(asRecords(prev, 'panels'), asRecords(next, 'panels'));
  if (panels) patch.panels = panels as DeltaPatch['panels'];
  const kpis = diffFields(prev.kpis as unknown as Obj, next.kpis as unknown as Obj);
  if (kpis) patch.kpis = kpis as DeltaPatch['kpis'];
  Object.assign(patch, diffEvents(prev.events, next.events));
  const meta = diffFields(prev.meta as unknown as Obj, next.meta as unknown as Obj);
  if (meta) patch.meta = meta as DeltaPatch['meta'];
  return patch;
}
