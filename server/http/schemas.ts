/**
 * Request schemas, one per REST endpoint (FEAT-007 R7). Each entry validates
 * the parts of the request the endpoint reads (`params`, `body`, `headers`);
 * unknown body keys are stripped, never trusted. Endpoint-specific checks that
 * need engine state (phase ids of a node) stay in the route and answer the
 * same 400 shape through `sendIssues`.
 *
 * Other features add their endpoints' schemas here, next to the route they guard.
 */
import { z } from 'zod';
import type { SurgeType } from '../../shared/types.js';
import { SURGE_MAX_MULTIPLIER, SURGE_TYPES } from '../demand/calendar.js';
import { parseSimIso } from '../time/simClock.js';

/** A request part schema per endpoint. */
export interface RequestSchema {
  params?: z.ZodType;
  body?: z.ZodType;
  headers?: z.ZodType;
  query?: z.ZodType;
}

/** Ids in paths: the network uses kebab-case ids (`~k` suffixes in synthetic networks). */
export const entityId = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9._~:-]+$/, 'id con caracteres no permitidos');

const idParams = z.object({ id: entityId });
/** Simulated local date-time as FEAT-005 parses it. */
const isoDateTime = z
  .string()
  .max(64)
  .refine((v) => Number.isFinite(parseSimIso(v)), 'fecha ISO-8601 inválida');
const finite = z.number().finite();
/** Simulation speeds the UI offers. */
const speed = z.union([z.literal(1), z.literal(2), z.literal(5)]);
/** Body of endpoints that take none: an empty JSON object (what express.json leaves) or extra keys, ignored. */
const noBody = z.object({});

function oneOf(table: Record<string, true>, label: string) {
  const values = Object.keys(table) as [string, ...string[]];
  return z.enum(values, { message: `${label}: valores válidos ${values.join(', ')}` });
}

/** Tables of allowed ids, owned by `server/index.ts` (exhaustive over the shared unions). */
export interface SchemaTables {
  modes: Record<string, true>;
  corridors: Record<string, true>;
  scenarios: Record<string, true>;
}

export function createSchemas(tables: SchemaTables) {
  return {
    citizenPushSubscribe: {
      // A PushSubscription JSON: endpoint required, keys/expirationTime passed through.
      body: z.looseObject({ endpoint: z.string().min(1).max(2048) }),
    },
    citizenPushUnsubscribe: {
      body: z.looseObject({ endpoint: z.string().max(2048).optional() }),
    },
    intersectionTiming: {
      params: idParams,
      body: z.object({
        phaseDurations: z.record(z.string().max(120), finite).optional(),
        cycleOffsetSeconds: finite.optional(),
        activePhaseIndex: z.number().int().min(0).optional(),
        // FEAT-003 R12: actuation parameters; the engine clamps them to their ranges.
        gapSec: finite.optional(),
        allRedSec: finite.optional(),
        maxRedSec: finite.optional(),
      }),
    },
    intersectionFlush: { params: idParams, body: noBody },
    mode: {
      body: z.object({
        mode: oneOf(tables.modes, 'Modo de control'),
        greenWaveCorridor: oneOf(tables.corridors, 'Corredor de onda verde').optional(),
      }),
    },
    panelsAutoOverflow: { body: noBody },
    panel: {
      params: idParams,
      body: z.object({
        diversionPct: finite.optional(),
        autoBalance: z.boolean().optional(),
        activeMessage: z.string().max(200).optional(),
      }),
    },
    scenario: {
      body: z.object({
        scenario: oneOf(tables.scenarios, 'Escenario'),
        speedMultiplier: speed.optional(),
      }),
    },
    simControl: {
      body: z.object({ paused: z.boolean().optional(), speedMultiplier: speed.optional() }),
    },
    optimize: { body: noBody },
    autopilot: { body: z.object({ enabled: z.boolean() }) },
    // FEAT-006 action planner (server/planner/routes.ts): unknown plan → 404, applied → 409 there.
    planApprove: { params: idParams, body: z.object({ operator: z.string().max(60).optional() }) },
    planSchedule: {
      params: idParams,
      body: z.object({ startIso: isoDateTime, operator: z.string().max(60).optional() }),
    },
    planCancel: { params: idParams },
    googleTrafficSync: {
      body: noBody,
      headers: z.looseObject({ 'x-google-maps-key': z.string().max(200).optional() }),
    },
    // FEAT-005 routes (server/forecast/routes.ts): shape here, semantic checks (known ids, end > start) there.
    clock: { body: z.object({ iso: isoDateTime }) },
    calendarAdd: {
      body: z.object({
        id: z.string().max(64).optional(),
        type: z.enum(SURGE_TYPES as [SurgeType, ...SurgeType[]]),
        label: z.string().max(200).optional(),
        startIso: isoDateTime,
        endIso: isoDateTime,
        originIds: z.array(z.string().min(1).max(120)).min(1).max(1000),
        multiplier: z.number().finite().gt(0).max(SURGE_MAX_MULTIPLIER),
      }),
    },
    calendarRemove: { params: z.object({ id: z.string().min(1).max(120) }) },
    forecastRun: { body: noBody },
    // FEAT-008 R14: operator confirms or dismisses a provider incident suggestion.
    incidentSuggestion: { params: idParams, body: noBody },
  } satisfies Record<string, RequestSchema>;
}

export type Schemas = ReturnType<typeof createSchemas>;
