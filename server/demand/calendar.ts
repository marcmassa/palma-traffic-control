import type { Surge, SurgeType } from '../../shared/types.js';
import type { SimClock } from '../time/simClock.js';
import { localTime, parseSimIso, dayTypeOf } from '../time/simClock.js';
import { profileMultiplier } from './profiles.js';

/** Supported surge types (R5). */
export const SURGE_TYPES: readonly SurgeType[] = [
  'cruise',
  'airport-wave',
  'football',
  'concert',
  'market',
  'rain',
  'custom',
];
/** Overlapping surges combine by product, capped here (R4). */
export const SURGE_PRODUCT_CAP = 3;
export const SURGE_MAX_MULTIPLIER = 3;

export class SurgeValidationError extends Error {}

/** Surge with parsed window and origin set, ready for per-step lookups. */
export interface CompiledSurge {
  startMs: number;
  endMs: number;
  multiplier: number;
  /** Origin ids and node ids it applies to. */
  targets: Set<string>;
}

export type CompiledCalendar = CompiledSurge[];

/**
 * Validates an untrusted surge (R5, design error handling). `knownIds` holds
 * every valid origin id and node id. Throws SurgeValidationError on bad input.
 */
export function validateSurge(input: unknown, knownIds: ReadonlySet<string>, fallbackId?: string): Surge {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new SurgeValidationError('El evento debe ser un objeto');
  }
  const raw = input as Record<string, unknown>;
  if (!SURGE_TYPES.includes(raw.type as SurgeType)) {
    throw new SurgeValidationError(`Tipo de evento desconocido: ${String(raw.type)}`);
  }
  const startMs = parseSimIso(raw.startIso);
  const endMs = parseSimIso(raw.endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    throw new SurgeValidationError('startIso y endIso deben ser fechas ISO-8601 válidas');
  }
  if (endMs <= startMs) throw new SurgeValidationError('endIso debe ser posterior a startIso');
  const multiplier = raw.multiplier;
  if (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier <= 0 || multiplier > SURGE_MAX_MULTIPLIER) {
    throw new SurgeValidationError('multiplier debe estar en (0, 3]');
  }
  if (!Array.isArray(raw.originIds) || raw.originIds.length === 0 || raw.originIds.some((id) => typeof id !== 'string')) {
    throw new SurgeValidationError('originIds debe ser una lista no vacía de ids');
  }
  for (const id of raw.originIds as string[]) {
    if (!knownIds.has(id)) throw new SurgeValidationError(`Origen desconocido: ${id}`);
  }
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : fallbackId;
  if (!id) throw new SurgeValidationError('Falta el id del evento');
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 80) : String(raw.type);
  return {
    id,
    type: raw.type as SurgeType,
    label,
    startIso: String(raw.startIso),
    endIso: String(raw.endIso),
    originIds: [...new Set(raw.originIds as string[])],
    multiplier,
  };
}

export function compileCalendar(surges: readonly Surge[]): CompiledCalendar {
  return surges.map((s) => ({
    startMs: parseSimIso(s.startIso),
    endMs: parseSimIso(s.endIso),
    multiplier: s.multiplier,
    targets: new Set(s.originIds),
  }));
}

/** Node id of an origin id `local:<node>:<phase>`; any other id is taken as a node id. */
export function nodeIdOfOrigin(originId: string): string {
  if (originId.startsWith('local:')) {
    const rest = originId.slice(6);
    const sep = rest.lastIndexOf(':');
    return sep > 0 ? rest.slice(0, sep) : rest;
  }
  return originId;
}

/**
 * Product of the multipliers of surges active at `ms` for an origin, capped at 3
 * (R4). The window is [start, end).
 */
export function surgeMultiplier(calendar: CompiledCalendar, originId: string, nodeId: string, ms: number): number {
  let product = 1;
  for (const s of calendar) {
    if (ms < s.startMs || ms >= s.endMs) continue;
    if (s.targets.has(originId) || s.targets.has(nodeId)) product *= s.multiplier;
  }
  return Math.min(SURGE_PRODUCT_CAP, product);
}

/** Demand multiplier of an origin: profile(dayType, time) × surges(time) (R3, R4). */
export function demandMultiplier(
  originId: string,
  clock: SimClock | number,
  calendar: readonly Surge[] | CompiledCalendar
): number {
  const ms = typeof clock === 'number' ? clock : clock.ms;
  const local = localTime(ms);
  const nodeId = nodeIdOfOrigin(originId);
  const compiled =
    calendar.length > 0 && 'targets' in (calendar[0] as object)
      ? (calendar as CompiledCalendar)
      : compileCalendar(calendar as Surge[]);
  return (
    profileMultiplier(nodeId, dayTypeOf(local.date, local.weekday), local.minuteOfDay) *
    surgeMultiplier(compiled, originId, nodeId, ms)
  );
}

/**
 * Bundled sample calendar (R5, Q1): hand-made events covering every surge type,
 * on dates away from the scenario presets. Real feeds belong to FEAT-008.
 */
export const SAMPLE_CALENDAR: readonly Surge[] = [
  {
    id: 'sample-cruise-0915',
    type: 'cruise',
    label: 'Escala de 3 creuers al Port de Palma',
    startIso: '2026-09-15T08:30:00',
    endIso: '2026-09-15T13:00:00',
    originIds: ['pm-porto-pi', 'pm-gomila', 'pm-auditorium', 'pm-reina'],
    multiplier: 1.5,
  },
  {
    id: 'sample-airport-0801',
    type: 'airport-wave',
    label: "Onada d'arribades a Son Sant Joan",
    startIso: '2026-08-01T10:00:00',
    endIso: '2026-08-01T13:00:00',
    originIds: ['isl-aeroport', 'pm-coll-rabassa'],
    multiplier: 1.45,
  },
  {
    id: 'sample-football-1003',
    type: 'football',
    label: 'RCD Mallorca a Son Moix',
    startIso: '2026-10-03T19:00:00',
    endIso: '2026-10-03T21:30:00',
    originIds: ['pm-son-castello', 'pm-son-rapinya', 'pm-valldemossa'],
    multiplier: 1.6,
  },
  {
    id: 'sample-concert-0718',
    type: 'concert',
    label: 'Concert a Son Fusteret',
    startIso: '2026-07-18T20:00:00',
    endIso: '2026-07-18T23:30:00',
    originIds: ['pm-son-rapinya', 'pm-valldemossa'],
    multiplier: 1.4,
  },
  {
    id: 'sample-market-1107',
    type: 'market',
    label: 'Mercat de Santa Catalina i Rastro',
    startIso: '2026-11-07T08:00:00',
    endIso: '2026-11-07T14:00:00',
    originIds: ['pm-jaume3', 'pm-espanya'],
    multiplier: 1.25,
  },
  {
    id: 'sample-rain-1020',
    type: 'rain',
    label: 'Pluja intensa: més cotxes',
    startIso: '2026-10-20T07:00:00',
    endIso: '2026-10-20T11:00:00',
    originIds: ['pm-espanya', 'pm-arago', 'pm-manacor', 'pm-progres'],
    multiplier: 1.15,
  },
  {
    id: 'sample-custom-1231',
    type: 'custom',
    label: "Cap d'any al Parc de la Mar",
    startIso: '2026-12-31T21:00:00',
    endIso: '2027-01-01T02:00:00',
    originIds: ['pm-reina', 'pm-porta-camp'],
    multiplier: 1.5,
  },
];
