import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { SimulationState } from '../../shared/types.js';
import { planSettingKeys } from '../planner/applier.js';
import type { ActionPlanner } from '../planner/planner.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';
import type { ActuationGateway } from './actuation.js';
import type { Actor } from './audit.js';
import { requestActor } from './auth.js';
import { endpointParams, matchControlEndpoint } from './registers.js';

/**
 * FEAT-010 R4 for REST commands: the audit rule of every control endpoint.
 *
 * Flow (after authentication and body parsing):
 *   previous = AUDIT_RULES[action](affected settings) → gateway context opened for the
 *   handler → on a 2xx response, one chained record {actor, action, params, previous, reason}.
 * A failed command (4xx/5xx) changed nothing and leaves no control record.
 * If the audit store is not writable the command is refused with 503 (fail closed).
 */

export interface AuditContext {
  engine: PalmaTrafficEngine;
  planner: ActionPlanner;
  autopilotEnabled: () => boolean | undefined;
}

type Params = Record<string, string>;
type Body = Record<string, unknown>;
type Rule = (ctx: AuditContext, params: Params, body: Body) => unknown;

const signalOf = (state: SimulationState, id: string) => {
  const node = state.intersections.find((n) => n.id === id);
  return node
    ? {
        greens: Object.fromEntries(node.phases.map((p) => [p.id, p.greenSeconds])),
        cycleOffsetSeconds: node.cycleOffsetSeconds,
        activePhaseIndex: node.activePhaseIndex,
        ...(node.actuation ? { actuation: node.actuation } : {}),
      }
    : null;
};

const panelOf = (state: SimulationState, id: string) => {
  const p = state.panels.find((x) => x.id === id);
  return p ? { diversionPct: p.diversionPct, autoBalance: p.autoBalance, activeMessage: p.activeMessage } : null;
};

const allSignals = (state: SimulationState) =>
  Object.fromEntries(state.intersections.map((n) => [n.id, n.phases.map((p) => p.greenSeconds)]));
const allPanels = (state: SimulationState) =>
  Object.fromEntries(state.panels.map((p) => [p.id, { diversionPct: p.diversionPct, autoBalance: p.autoBalance }]));

/** Values of setting keys (`mode`, `signal:<id>`, `panel:<id>`, `metering:<id>`). */
export function settingValues(engine: PalmaTrafficEngine, keys: string[]): Record<string, unknown> {
  const state = engine.getState();
  const metering = engine.getMetering();
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const id = key.slice(key.indexOf(':') + 1);
    if (key === 'mode') out[key] = { mode: state.mode, greenWaveCorridor: state.greenWaveCorridor };
    else if (key.startsWith('signal:')) out[key] = signalOf(state, id);
    else if (key.startsWith('panel:')) out[key] = panelOf(state, id);
    else if (key.startsWith('metering:')) out[key] = metering[id] ?? null;
  }
  return out;
}

/** Audit rule per register action: the previous values of what the command changes. */
export const AUDIT_RULES: Record<string, Rule> = {
  'signal.timing': ({ engine }, p) => signalOf(engine.getState(), p.id),
  'signal.flush': ({ engine }, p) => signalOf(engine.getState(), p.id),
  'signal.mode': ({ engine }) => {
    const s = engine.getState();
    return { mode: s.mode, greenWaveCorridor: s.greenWaveCorridor, signals: allSignals(s) };
  },
  'signal.optimize': ({ engine }) => {
    const s = engine.getState();
    return { mode: s.mode, signals: allSignals(s), panels: allPanels(s) };
  },
  'pmv.auto-overflow': ({ engine }) => ({ panels: allPanels(engine.getState()) }),
  'pmv.set': ({ engine }, p) => panelOf(engine.getState(), p.id),
  'sim.scenario': ({ engine }) => {
    const s = engine.getState();
    return { scenario: s.scenario, speedMultiplier: s.speedMultiplier, simDateTime: s.simDateTime };
  },
  'sim.control': ({ engine }) => {
    const s = engine.getState();
    return { paused: s.paused, speedMultiplier: s.speedMultiplier };
  },
  'diversion.compute': () => null,
  'diversion.apply': ({ engine }, p) => {
    const plan = engine.getPlan(p.id);
    return plan ? settingValues(engine, plan.settings.map((s) => `panel:${s.panelId}`)) : null;
  },
  'diversion.revert': ({ engine }, p) => {
    const plan = engine.getPlan(p.id);
    return plan ? settingValues(engine, plan.settings.map((s) => `panel:${s.panelId}`)) : null;
  },
  'plan.approve': ({ engine, planner }, p) => {
    const plan = planner.findCandidate(p.id);
    return plan ? settingValues(engine, planSettingKeys(engine, plan)) : null;
  },
  'plan.schedule': ({ planner }, p) => ({ scheduled: planner.getState().scheduled.some((s) => s.plan.id === p.id) }),
  'plan.cancel': ({ planner }, p) => {
    const sp = planner.getState().scheduled.find((s) => s.id === p.id);
    return sp ? { status: sp.status, planId: sp.plan.id, startIso: sp.startIso } : null;
  },
  'incident.create': ({ engine }, _p, body) => ({
    incidentsOnLink: engine.getIncidents().filter((i) => i.linkId === body.linkId),
  }),
  'incident.remove': ({ engine }, p) => engine.getIncidents().find((i) => i.id === p.id) ?? null,
  'incident.confirm-suggestion': ({ engine }, p) => engine.getIncidentSuggestions().find((s) => s.id === p.id) ?? null,
  'incident.dismiss-suggestion': ({ engine }, p) => engine.getIncidentSuggestions().find((s) => s.id === p.id) ?? null,
  'autopilot.set': ({ autopilotEnabled }) => ({ enabled: autopilotEnabled() ?? null }),
  'live.google-sync': ({ engine }) => ({ googleTrafficSyncedAt: engine.getState().googleTrafficSyncedAt ?? null }),
  'sim.clock': ({ engine }) => ({ simDateTime: engine.getSimDateTime() }),
  'sim.calendar-add': () => null,
  'sim.calendar-remove': ({ engine }, p) => engine.getState().calendar?.find((c) => c.id === p.id) ?? null,
  'forecast.run': () => null,
};

const MAX_PARAMS_CHARS = 4000;

/** Request data kept in the record: path params and a size-capped body (headers never). */
function recordParams(params: Params, body: unknown): unknown {
  const text = JSON.stringify(body ?? null);
  return { params, body: text.length > MAX_PARAMS_CHARS ? { truncated: true, chars: text.length } : (body ?? null) };
}

function reasonOf(body: Body, method: string, path: string): string {
  const r = body?.reason;
  if (typeof r === 'string' && r.trim()) return r.trim().slice(0, 200);
  return `Orden del operador (${method} ${path})`;
}

export interface CommandAuditOptions {
  gateway: ActuationGateway;
  context: AuditContext;
  /** Actor when the guard did not set one (open local mode). */
  fallbackActor?: Actor;
}

/** Express middleware: previous values, gateway context, one audit record per successful command. */
export function commandAudit(opts: CommandAuditOptions): RequestHandler {
  const { gateway, context } = opts;
  return (req: Request, res: Response, next: NextFunction) => {
    const endpoint = matchControlEndpoint(req.method, req.path);
    if (!endpoint || endpoint.method === 'GET') return next();
    if (!gateway.audit.healthy()) {
      res.status(503).json({ error: 'Registro de auditoría no disponible: las órdenes de control están suspendidas' });
      return;
    }
    const actor: Actor = requestActor(res) ?? opts.fallbackActor ?? { kind: 'system' };
    const params = endpointParams(endpoint, req.path);
    const body = (req.body ?? {}) as Body;
    let previous: unknown = null;
    try {
      previous = AUDIT_RULES[endpoint.action]?.(context, params, body) ?? null;
    } catch {
      previous = null;
    }
    const scope = gateway.begin(actor);
    const end = res.end.bind(res) as (...args: unknown[]) => Response;
    let recorded = false;
    res.end = ((...args: unknown[]) => {
      if (!recorded) {
        recorded = true;
        scope.exit();
        if (res.statusCode < 400) {
          const rec = scope.commit({
            action: endpoint.action,
            params: recordParams(params, req.body),
            previous,
            reason: reasonOf(body, req.method, req.path),
          });
          if (rec) res.setHeader('X-Audit-Seq', String(rec.seq));
        }
      }
      return end(...args);
    }) as Response['end'];
    try {
      next();
    } finally {
      // Synchronous handlers have finished here; async ones (Google sync) mutate no control setting.
      scope.exit();
    }
  };
}
