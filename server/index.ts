import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  CitizenAdvisory,
  ControlMode,
  GreenWaveCorridorId,
  IntersectionNode,
  TrafficScenarioId,
} from '../shared/types.js';
import {
  buildAdvisoryNotification,
  findNewAdvisories,
  isNotifiable,
  type CitizenTrafficState,
} from '../shared/citizen.js';
import { WS_PROTOCOL_VERSION } from '../shared/wsProtocol.js';
import { fetchLiveNetwork } from './providers/googleRoutes.js';
import { createProviderRegistry, type ProviderRegistry } from './providers/registry.js';
import { createLiveData, registerLiveDataRoutes } from './fusion/liveData.js';
import { createSchemas } from './http/schemas.js';
import { BODY_LIMIT, bodyErrorHandler, checkRequest, sendIssues, validate } from './http/validate.js';
import { Scheduler, type SchedulerClock } from './scheduler.js';
import { Hub } from './ws/hub.js';
import { Autopilot } from './planner/autopilot.js';
import { ActionPlanner } from './planner/planner.js';
import { registerPlannerRoutes } from './planner/routes.js';
import { forecastDirtyMiddleware, registerForecastRoutes } from './forecast/routes.js';
import { ForecastScheduler } from './forecast/scheduler.js';
import { PalmaTrafficEngine } from './trafficEngine.js';
import { cooldownGuard } from './http/controlGuard.js';
import { ActuationGateway, loadAuthorisations, type Authorisation } from './compliance/actuation.js';
import { AuditLog, type Actor } from './compliance/audit.js';
import { buildAuthConfig, controlAuthGuard, type DeniedInfo } from './compliance/auth.js';
import { commandAudit } from './compliance/commands.js';
import { securityHeadersMiddleware } from './compliance/headers.js';
import { trackSimulationOnlyKpis } from './compliance/simulationKpis.js';
import { GOOGLE_CONTENT_MAX_AGE_MS, toNonGoogleSegment } from '../shared/compliance.js';
import { registerRoutingRoutes } from './routing/http.js';
import { type AisProvider, createAisProvider } from './maritime/aisProvider.js';
import { MARITIME_ACTOR } from './maritime/bridge.js';
import { MaritimeService } from './maritime/service.js';
import {
  isAllowedPushEndpoint,
  loadVapidConfig,
  PushSubscriptionStore,
  sendPushWakeups,
} from './webPush.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Minimum gap between Google syncs: the endpoint is public and each sync is billed per corridor. */
const GOOGLE_SYNC_COOLDOWN_MS = 60_000;

// Exhaustive records: adding an id to shared/types.ts without listing it here fails typecheck.
const CONTROL_MODES: Record<ControlMode, true> = {
  manual: true,
  adaptive: true,
  'green-wave': true,
  actuated: true,
};
const GREEN_WAVE_CORRIDORS: Record<GreenWaveCorridorId, true> = {
  'maritim-llevant': true,
  'avingudes-ring': true,
  'arago-manacor': true,
};
const SCENARIOS: Record<TrafficScenarioId, true> = {
  'morning-peak': true,
  'cruise-port': true,
  'rain-incident': true,
  'weekend-beaches': true,
  'night-flow': true,
};
const SPEEDS = new Set([1, 2, 5]);
/** Request schema per endpoint (FEAT-007 R7). */
const SCHEMAS = createSchemas({ modes: CONTROL_MODES, corridors: GREEN_WAVE_CORRIDORS, scenarios: SCENARIOS });

function isOneOf<T extends string>(table: Record<T, true>, value: unknown): value is T {
  return typeof value === 'string' && Object.hasOwn(table, value);
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isSpeed = (v: unknown): v is 1 | 2 | 5 => typeof v === 'number' && SPEEDS.has(v);
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Returns the failing field and message when a timing payload is malformed for `node`, else null. */
function validateTimingPayload(
  body: Record<string, unknown>,
  node: IntersectionNode
): { path: string; message: string } | null {
  const { phaseDurations, cycleOffsetSeconds, activePhaseIndex } = body;
  if (phaseDurations !== undefined) {
    if (!isPlainObject(phaseDurations)) {
      return { path: 'body.phaseDurations', message: 'phaseDurations debe ser un objeto {faseId: segundos}' };
    }
    const phaseIds = new Set(node.phases.map((p) => p.id));
    for (const [phaseId, seconds] of Object.entries(phaseDurations)) {
      const path = `body.phaseDurations.${phaseId}`;
      if (!phaseIds.has(phaseId)) return { path, message: `Fase desconocida en ${node.id}: ${phaseId}` };
      if (!isFiniteNumber(seconds)) return { path, message: `Duración inválida para la fase ${phaseId}` };
    }
  }
  if (cycleOffsetSeconds !== undefined && !isFiniteNumber(cycleOffsetSeconds)) {
    return { path: 'body.cycleOffsetSeconds', message: 'cycleOffsetSeconds debe ser un número' };
  }
  if (
    activePhaseIndex !== undefined &&
    !(Number.isInteger(activePhaseIndex) &&
      (activePhaseIndex as number) >= 0 &&
      (activePhaseIndex as number) < node.phases.length)
  ) {
    return { path: 'body.activePhaseIndex', message: 'activePhaseIndex fuera de rango' };
  }
  // FEAT-003 R12: actuation parameters must be numbers; the engine clamps them.
  for (const key of ['gapSec', 'allRedSec', 'maxRedSec'] as const) {
    if (body[key] !== undefined && !isFiniteNumber(body[key])) {
      return { path: `body.${key}`, message: `${key} debe ser un número` };
    }
  }
  return null;
}

export interface CreateServerOptions {
  engine: PalmaTrafficEngine;
  /** Server-side Google key (Routes API). Without it the server never calls Google. */
  googleKey?: string;
  /** Run the 1 Hz simulation ticker (default false). */
  tick?: boolean;
  /** Clock of the simulation ticker (tests drive the real tick path with a fake clock). */
  schedulerClock?: SchedulerClock;
  /** Sync Google live traffic at start and every `googleRefreshSec` (default false; needs `googleKey`). */
  googleAutoSync?: boolean;
  /** Auto-sync period in seconds (0 = only once at start; minimum 60 otherwise). */
  googleRefreshSec?: number;
  /** Serve the built client from dist (production, not on Vercel). */
  serveClient?: boolean;
  /** Rule-based autopilot (FEAT-006); omitted = no autopilot. */
  autopilot?: Autopilot;
  /** Action planner (FEAT-006); default: one around `engine`. */
  planner?: ActionPlanner;
  /** Evaluate candidate plans after each forecast (FEAT-006); defaults to `tick`. */
  planOnForecast?: boolean;
  /** Scheduled inflow forecast (FEAT-005 R10); defaults to `tick`. */
  forecast?: boolean;
  /** Environment for optional features (VAPID keys); defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /**
   * FEAT-010 R16/R17: role tokens, `role:sha256(token)` comma list (`OPERATOR_TOKENS`).
   * Never read from the environment here, so tests stay hermetic.
   */
  operatorTokens?: string;
  /** Single legacy token, accepted as a supervisor token while `operatorTokens` is empty. */
  controlToken?: string;
  /** Refuse control requests when no token is configured (production). Default false. */
  authRequired?: boolean;
  /** Audit trail (FEAT-010 R4); default: in memory. */
  audit?: AuditLog;
  /** Audit retention in years (R6, default 2). */
  auditRetentionYears?: number;
  /** Push subscription retention in days (R9, default 180). */
  pushRetentionDays?: number;
  /** HTTP client for push wake-ups (tests observe them); defaults to global `fetch`. */
  pushFetch?: typeof fetch;
  /** Throw on a control change that bypasses the actuation gateway (tests). */
  strictActuation?: boolean;
  /** Authorisations for connectors to real equipment (R2); none exist yet. */
  actuationAuthorisations?: Authorisation[];
  /** HTTPS redirect, HSTS and CSP on every response (R18). Default false. */
  production?: boolean;
  /**
   * Every 5 minutes: log the audit chain head (H10-2) and, in memory mode (stateless
   * hosting), the new records too.
   */
  auditExport?: boolean;
  /** Minimum seconds between manual Google syncs (0/omitted = no limit). */
  googleSyncCooldownSec?: number;
  /**
   * Live data providers (FEAT-008), built from the environment by the bootstrap.
   * Omitted: only Google, from `googleKey`, when `googleAutoSync` is on.
   * Providers are polled only with `googleAutoSync`.
   */
  liveProviders?: ProviderRegistry;
  /**
   * FEAT-009 AIS provider (aisstream.io), built from the environment by the bootstrap.
   * Omitted: no AIS connection; the bundled scheduled calls drive arrivals (R15).
   */
  aisProvider?: AisProvider;
  /** Run the maritime service (provider + 10 s monitor); defaults to `tick`. */
  maritime?: boolean;
}

export interface ProxfficServer {
  app: express.Express;
  http: http.Server;
  wss: WebSocketServer;
  /** WebSocket clients: v2 init/delta protocol and legacy full state (FEAT-007). */
  hub: Hub;
  /** Simulation ticker; present when created with `tick: true`. */
  scheduler?: Scheduler;
  /** Action planner: candidates, approvals, scheduled plans (FEAT-006). */
  planner: ActionPlanner;
  /** FEAT-010: the only path of control actions, and its audit trail. */
  gateway: ActuationGateway;
  audit: AuditLog;
  /** FEAT-009: AIS vessels, port monitor and arrival bridge. */
  maritime: MaritimeService;
  /** Sends the current state to every open WebSocket client. */
  broadcastState(): void;
  /** Stops timers, closes WebSocket clients and the HTTP server (if listening). */
  close(): Promise<void>;
}

/**
 * Builds the Express + WebSocket app around one engine. Nothing listens and no
 * timer runs unless asked, so tests can start it on port 0 without the ticker.
 */
export function createServer(opts: CreateServerOptions): ProxfficServer {
  const { engine, autopilot } = opts;
  // FEAT-010 R12 (decision 2026-11-29 b): citizen KPIs come from a twin without live link factors.
  const citizenKpis = trackSimulationOnlyKpis(engine);
  // FEAT-006: one planner and applier, shared with the autopilot.
  const planner = opts.planner ?? new ActionPlanner({ engine });
  autopilot?.attach({ applier: planner.applier, source: () => planner.getGroups() });
  const planOnForecast = opts.planOnForecast ?? Boolean(opts.tick);
  /** Operator commands pause the autopilot for its cooldown (it never overrides them). */
  const noteManual = () => autopilot?.noteManualChange(engine.getState().tick);
  const googleKey = opts.googleKey ?? '';
  const env = opts.env ?? process.env;
  const timers: NodeJS.Timeout[] = [];

  // FEAT-010: actuation gateway + audit trail; every control path goes through them (R1, R4).
  const audit = opts.audit ?? new AuditLog();
  const gateway = new ActuationGateway({ audit, strict: opts.strictActuation });
  // R2 (D10-4): no hardware connector exists yet, so configured authorisations are
  // validated and logged at startup; invalid ones are refused (never kept for a connector).
  const authorisations =
    opts.actuationAuthorisations ??
    (env.ACTUATION_AUTHORISATIONS ? loadAuthorisations(readAuthorisationsFile(env.ACTUATION_AUTHORISATIONS)) : []);
  if (authorisations.length > 0) gateway.validateAuthorisations(authorisations);
  engine.setControlObserver({
    onControlChange: (key) => gateway.observeControlChange(key),
    onAutoBalance: (change) => noteAutoBalance(change),
  });
  /** PMV auto-balance: one record per new target of a panel, not one per 5 % step. */
  const autoBalanceTargets = new Map<string, number>();
  function noteAutoBalance(change: { panelId: string; fromPct: number; toPct: number; targetPct: number }): void {
    if (autoBalanceTargets.get(change.panelId) === change.targetPct) return;
    autoBalanceTargets.set(change.panelId, change.targetPct);
    gateway.note(
      { kind: 'system' },
      {
        action: 'pmv.auto-balance',
        params: { panelId: change.panelId, targetPct: change.targetPct },
        previous: { diversionPct: change.fromPct },
        reason: 'Autoequilibrado del panel hacia el desvío recomendado por la carga',
      }
    );
  }
  // Plans applied, expired or rolled back outside a REST command (autopilot, scheduled plans).
  planner.applier.observer = (event) => {
    const actor: Actor = event.plan.source === 'autopilot' ? { kind: 'autopilot' } : { kind: 'system' };
    gateway.note(actor, {
      action: `plan.${event.kind}`,
      params: {
        instanceId: event.plan.id,
        planId: event.plan.plan.id,
        label: event.plan.plan.label,
        actions: event.plan.plan.actions,
        ...(event.restored ? { restored: event.restored, kept: event.kept } : {}),
      },
      previous: event.previous,
      reason:
        event.reason ??
        (event.kind === 'apply'
          ? `Plan programado por ${event.plan.operator}`
          : event.kind === 'expire'
            ? 'Fin de la duración del plan'
            : 'Plan revertido'),
    });
  };

  // R16/R17: role tokens; a lone CONTROL_TOKEN works as a supervisor token.
  const authConfig = buildAuthConfig(
    { operatorTokens: opts.operatorTokens, controlToken: opts.controlToken || undefined, required: opts.authRequired },
    (m) => console.warn(m)
  );
  /**
   * Denied attempts are audited, at most 30 per minute (a public endpoint must not flood the trail),
   * in the audit's separate, capped denial chain (H10-3), so they never evict control records.
   */
  let deniedWindow = { startMs: 0, count: 0 };
  const onDenied = (d: DeniedInfo) => {
    const nowMs = Date.now();
    if (nowMs - deniedWindow.startMs > 60_000) deniedWindow = { startMs: nowMs, count: 0 };
    if (++deniedWindow.count > 30) return;
    try {
      audit.appendDenial({
        atIso: new Date(nowMs).toISOString(),
        actor: d.actor,
        action: 'denied',
        params: { method: d.method, path: d.path, endpoint: d.endpoint?.action ?? null, status: d.status },
        previous: null,
        reason: d.status === 401 ? 'Credencial ausente o inválida' : 'Rol insuficiente',
      });
    } catch (err) {
      console.error(`[audit] ${(err as Error).message}`);
    }
  };

  const app = express();
  app.use(securityHeadersMiddleware({ production: Boolean(opts.production) }));
  app.use(cors());
  // Checked before the body is parsed: no credential, no work.
  app.use(controlAuthGuard(authConfig, onDenied));
  app.use(express.json({ limit: BODY_LIMIT }));
  app.use(
    commandAudit({
      gateway,
      context: { engine, planner, autopilotEnabled: () => autopilot?.isEnabled() },
    })
  );
  // FEAT-005 R10: forecast runs off the hot path; successful operator commands mark it dirty.
  const autoForecast = opts.forecast ?? Boolean(opts.tick);
  const forecastScheduler = new ForecastScheduler({
    engine,
    onForecast: planOnForecast ? (forecast) => planner.onForecast(forecast) : undefined,
  });
  if (autoForecast) app.use(forecastDirtyMiddleware(() => forecastScheduler));

  // FEAT-009: AIS → store → monitor → arrival bridge (surges, forecast, signals before docking).
  // Advisory only (R16); every maritime action is audited as actor `maritime` (R22).
  const maritime = new MaritimeService({
    engine,
    provider: opts.aisProvider,
    gateway,
    requestForecast: () => forecastScheduler.markDirty(),
    prepareSignals: (req) => {
      planner
        .prepareForArrivalAsync(req)
        .then((groups) => {
          if (groups.length === 0) return;
          gateway.note(MARITIME_ACTOR, {
            action: 'maritime.plan-candidates',
            params: {
              portId: req.portId,
              etaIso: req.dockingIso,
              vesselKind: req.vesselKind,
              nodeIds: groups.map((g) => g.bottleneckNodeId),
              candidates: groups.reduce((n, g) => n + g.candidates.length, 0),
              recommendedPlanIds: groups.flatMap((g) => g.results.filter((r) => r.recommended).map((r) => r.planId)),
            },
            reason: 'Planes semafóricos evaluados para las salidas del puerto antes del atraque',
          });
        })
        .catch((err: Error) => console.warn(`[maritime] Evaluación previa al atraque fallida: ${err.message}`));
    },
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  // Background Web Push for the citizen view: active only with VAPID keys in the environment.
  const vapidConfig = loadVapidConfig(env);
  const pushSubscriptions = new PushSubscriptionStore({ retentionDays: opts.pushRetentionDays });
  // Decision 2026-11-29 (c): wake-ups follow the citizen (twin) advisories, never the fused engine's.
  const announcedAdvisoryIds = new Set(citizenKpis.advisories().map((a) => a.id));

  /** Wakes push subscribers when a diversion or a confirmed provider incident appears. */
  function announceNewAdvisories(advisories: CitizenAdvisory[]): void {
    const fresh = findNewAdvisories(announcedAdvisoryIds, advisories);
    announcedAdvisoryIds.clear();
    for (const advisory of advisories) announcedAdvisoryIds.add(advisory.id);
    if (vapidConfig && pushSubscriptions.size > 0 && fresh.some(isNotifiable)) {
      void sendPushWakeups(pushSubscriptions, vapidConfig, opts.pushFetch);
    }
  }

  // WS protocol v2 with deltas and backpressure; legacy full state without `?v=2` (FEAT-007).
  const hub = new Hub({
    snapshot: () => engine.getState(),
    onBroadcast: () => announceNewAdvisories(citizenKpis.advisories()),
  });

  /** Sends what changed to every client now (after an accepted command). */
  function broadcastState(): void {
    hub.broadcast(true);
  }

  const findIntersection = (id: string) => engine.getState().intersections.find((n) => n.id === id);
  const hasPanel = (id: string) => engine.getState().panels.some((p) => p.id === id);

  wss.on('connection', (ws, req) => {
    const v2 = new URL(req.url ?? '/', 'http://localhost').searchParams.get('v') === String(WS_PROTOCOL_VERSION);
    hub.add(ws, v2);
    ws.on('message', (raw) => hub.handleMessage(ws, String(raw)));
    ws.on('close', () => hub.remove(ws));
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'proxffic', tick: engine.getState().tick });
  });

  app.get('/api/state', (_req, res) => {
    res.json(engine.getState());
  });

  // Citizen view: advisories with ready-made notification texts (also read by the service worker).
  // Decision 2026-11-29 (c): advisories from the simulation twin; no Google `live-jam` (R12).
  app.get('/api/citizen', (_req, res) => {
    const advisories = citizenKpis.advisories();
    res.json({
      pushPublicKey: vapidConfig?.publicKey ?? null,
      advisories,
      notifications: advisories.filter(isNotifiable).map(buildAdvisoryNotification),
    });
  });

  app.get('/api/citizen/state', (_req, res) => {
    const { googleLiveSegments, googleTrafficSyncedAt, segments, providers, weather } = engine.getState();
    const advisories = citizenKpis.advisories();
    const schematic = engine.getSchematicPaths();
    // FEAT-010 R12: the citizen map is not a Google map: schematic geometry, Google-fed links flagged.
    const corridors = segments.map((seg) => toNonGoogleSegment(seg, schematic.get(seg.id)));
    const attributions = new Set<string>();
    for (const seg of segments) for (const src of seg.liveSources ?? []) attributions.add(src);
    if (googleLiveSegments > 0) attributions.add('google');
    if (weather?.source) attributions.add(weather.source);
    for (const p of providers ?? []) if (p.status === 'ok' && p.id !== 'weather') attributions.add(p.id);
    // R13: a confirmed provider incident shown as an advisory carries its provider's attribution.
    for (const a of advisories) if (a.source) attributions.add(a.source);
    // FEAT-009 R19/R20: expected ferry/cruise arrivals only; AIS attribution while the feed drives them.
    const arrivals = maritime.citizenArrivals();
    if (arrivals.length > 0 && maritime.getState().source === 'ais') attributions.add('aisstream');
    const state: CitizenTrafficState = {
      advisories,
      googleLiveSegments,
      googleTrafficSyncedAt,
      // R12 (decision 2026-11-29 b): network figures from the simulation only, never the fused ones.
      kpis: citizenKpis.kpis(),
      kpiSource: 'simulation',
      // R12 (D10-2): Google-derived load and travel time never leave the server for restricted links.
      segments: corridors.map(({ id, name, scope, path, currentLoadPct, travelTimeSec, googleRestricted }) =>
        googleRestricted
          ? { id, name, scope, path, googleRestricted }
          : { id, name, scope, path, currentLoadPct, travelTimeSec }
      ),
      attributions: [...attributions],
      arrivals,
    };
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=10, stale-while-revalidate=20');
    res.json(state);
  });

  app.post('/api/citizen/push-subscriptions', (req, res) => {
    if (!vapidConfig) {
      res.status(503).json({ error: 'Avisos en segundo plano no configurados en este servidor' });
      return;
    }
    if (!checkRequest(SCHEMAS.citizenPushSubscribe, req, res, 'Suscripción push inválida')) return;
    const endpoint = req.body?.endpoint;
    if (!isAllowedPushEndpoint(endpoint)) {
      res.status(400).json({ error: 'Suscripción push inválida' });
      return;
    }
    // R8: endpoint, keys and time only.
    pushSubscriptions.add(endpoint, req.body?.keys);
    res.status(201).json({ ok: true });
  });

  app.delete('/api/citizen/push-subscriptions', validate(SCHEMAS.citizenPushUnsubscribe), (req, res) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint === 'string') pushSubscriptions.remove(endpoint);
    res.status(204).end();
  });

  app.post('/api/intersections/:id/timing', validate(SCHEMAS.intersectionTiming), (req, res) => {
    const node = findIntersection(req.params.id);
    if (!node) {
      res.status(404).json({ error: 'Intersección no encontrada' });
      return;
    }
    const body: unknown = req.body ?? {};
    if (!isPlainObject(body)) {
      res.status(400).json({ error: 'Cuerpo de la petición inválido' });
      return;
    }
    const invalid = validateTimingPayload(body, node);
    if (invalid) {
      sendIssues(res, [invalid], invalid.message);
      return;
    }
    const updated = engine.updateIntersectionTiming(req.params.id, {
      phaseDurations: body.phaseDurations as Record<string, number> | undefined,
      cycleOffsetSeconds: body.cycleOffsetSeconds as number | undefined,
      activePhaseIndex: body.activePhaseIndex as number | undefined,
      gapSec: body.gapSec as number | undefined,
      allRedSec: body.allRedSec as number | undefined,
      maxRedSec: body.maxRedSec as number | undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'Intersección no encontrada' });
      return;
    }
    noteManual();
    broadcastState();
    res.json({ intersection: updated, state: engine.getState() });
  });

  app.post('/api/intersections/:id/flush', validate(SCHEMAS.intersectionFlush), (req, res) => {
    if (!findIntersection(req.params.id)) {
      res.status(404).json({ error: 'Intersección no encontrada' });
      return;
    }
    const updated = engine.triggerBottleneckFlush(req.params.id);
    if (!updated) {
      res.status(404).json({ error: 'Intersección no encontrada' });
      return;
    }
    noteManual();
    broadcastState();
    res.json({ intersection: updated, state: engine.getState() });
  });

  app.post('/api/mode', validate(SCHEMAS.mode, 'Modo de control inválido'), (req, res) => {
    const { mode, greenWaveCorridor } = (req.body ?? {}) as Record<string, unknown>;
    if (!isOneOf(CONTROL_MODES, mode)) {
      res.status(400).json({ error: 'Modo de control inválido' });
      return;
    }
    if (greenWaveCorridor !== undefined && !isOneOf(GREEN_WAVE_CORRIDORS, greenWaveCorridor)) {
      res.status(400).json({ error: 'Corredor de onda verde inválido' });
      return;
    }
    engine.setMode(mode, greenWaveCorridor);
    noteManual();
    broadcastState();
    res.json(engine.getState());
  });

  app.post('/api/panels/auto-overflow', validate(SCHEMAS.panelsAutoOverflow), (_req, res) => {
    const result = engine.autoOverflowPanels();
    noteManual();
    broadcastState();
    res.json({ ...result, state: engine.getState() });
  });

  app.post('/api/panels/:id', validate(SCHEMAS.panel, 'Datos del panel PMV inválidos'), (req, res) => {
    if (!hasPanel(req.params.id)) {
      res.status(404).json({ error: 'Panel PMV no encontrado' });
      return;
    }
    const { diversionPct, autoBalance, activeMessage } = (req.body ?? {}) as Record<string, unknown>;
    if (
      (diversionPct !== undefined && !isFiniteNumber(diversionPct)) ||
      (autoBalance !== undefined && typeof autoBalance !== 'boolean') ||
      (activeMessage !== undefined && typeof activeMessage !== 'string')
    ) {
      res.status(400).json({ error: 'Datos del panel PMV inválidos' });
      return;
    }
    const updated = engine.updatePanel(req.params.id, { diversionPct, autoBalance, activeMessage });
    if (!updated) {
      res.status(404).json({ error: 'Panel PMV no encontrado' });
      return;
    }
    noteManual();
    broadcastState();
    res.json({ panel: updated, state: engine.getState() });
  });

  app.post('/api/scenario', validate(SCHEMAS.scenario, 'Escenario o velocidad inválidos'), (req, res) => {
    const { scenario, speedMultiplier } = (req.body ?? {}) as Record<string, unknown>;
    if (!isOneOf(SCENARIOS, scenario)) {
      res.status(400).json({ error: 'Escenario inválido' });
      return;
    }
    if (speedMultiplier !== undefined && !isSpeed(speedMultiplier)) {
      res.status(400).json({ error: 'Velocidad de simulación inválida (1, 2 o 5)' });
      return;
    }
    engine.setScenario(scenario, speedMultiplier);
    broadcastState();
    res.json(engine.getState());
  });

  app.post('/api/sim/control', validate(SCHEMAS.simControl, 'Control de simulación inválido'), (req, res) => {
    const { paused, speedMultiplier } = (req.body ?? {}) as Record<string, unknown>;
    if (
      (paused !== undefined && typeof paused !== 'boolean') ||
      (speedMultiplier !== undefined && !isSpeed(speedMultiplier))
    ) {
      res.status(400).json({ error: 'Control de simulación inválido' });
      return;
    }
    if (typeof paused === 'boolean') {
      engine.setPaused(paused);
    }
    if (isSpeed(speedMultiplier)) {
      engine.setSpeedMultiplier(speedMultiplier);
    }
    broadcastState();
    res.json(engine.getState());
  });

  app.post('/api/optimize', validate(SCHEMAS.optimize), (_req, res) => {
    const result = engine.optimizeBottlenecks();
    noteManual();
    broadcastState();
    res.json({ ...result, state: engine.getState() });
  });

  // Route guidance, diversion plans and incidents (FEAT-004).
  registerRoutingRoutes(app, {
    engine,
    onChange: () => {
      noteManual();
      broadcastState();
    },
  });

  // FEAT-008: registry → poller → fusion → engine (fused factors, status, suggestions, weather).
  const liveRegistry =
    opts.liveProviders ??
    createProviderRegistry(
      opts.googleAutoSync && googleKey
        ? { GOOGLE_MAPS_API_KEY: googleKey, GOOGLE_POLL_SEC: String(opts.googleRefreshSec ?? 300) }
        : {}
    );
  const liveData = createLiveData({ engine, registry: liveRegistry, onChange: broadcastState });
  registerLiveDataRoutes(app, {
    engine,
    live: () => liveData,
    onChange: () => {
      noteManual();
      broadcastState();
    },
    validateSuggestion: validate(SCHEMAS.incidentSuggestion),
  });

  let syncInFlight: Promise<{ applied: number; errors: string[] }> | null = null;
  let lastSync: { at: number; result: { applied: number; errors: string[] } } | null = null;

  /** Pulls live Google Routes data for every corridor; concurrent calls share one run. */
  function syncGoogleTraffic(apiKey: string): Promise<{ applied: number; errors: string[] }> {
    if (!syncInFlight && lastSync && Date.now() - lastSync.at < GOOGLE_SYNC_COOLDOWN_MS) {
      return Promise.resolve(lastSync.result);
    }
    if (!syncInFlight) {
      syncInFlight = fetchLiveNetwork(apiKey, engine.getState().segments, engine.getSchematicPaths())
        .then(({ live, errors }) => {
          // applyGoogleLiveData leaves every corridor untouched when nothing is usable
          const applied = engine.applyGoogleLiveData(live);
          if (applied > 0) {
            liveData.ingestGoogle(live);
            broadcastState();
            lastSync = { at: Date.now(), result: { applied, errors } };
          }
          return { applied, errors };
        })
        .finally(() => {
          syncInFlight = null;
        });
    }
    return syncInFlight;
  }

  // FEAT-010 R12: schematic geometry for the non-Google vector map (snapped geometry stays on Google maps).
  app.get('/api/network/schematic', (_req, res) => {
    res.json({ paths: Object.fromEntries(engine.getSchematicPaths()) });
  });

  // FEAT-010 R4/R5: audit read-out and integrity check (supervisor; see CONTROL_ENDPOINTS).
  app.get('/api/audit', (req, res) => {
    const afterSeq = Number(req.query.afterSeq ?? 0) || 0;
    // H10-3: denied attempts come from their own chain and never displace control records.
    res.json({
      storage: audit.storage,
      headSeq: audit.headSeq,
      records: audit.list({ afterSeq, limit: 1000 }),
      denials: audit.denials?.list({ limit: 1000 }) ?? [],
    });
  });
  app.get('/api/audit/verify', (_req, res) => {
    const denials = audit.denials;
    res.json({
      ...audit.verify(),
      size: audit.size,
      headSeq: audit.headSeq,
      unmediated: gateway.unmediated,
      denials: denials ? { ...denials.verify(), size: denials.size, headSeq: denials.headSeq } : null,
    });
  });

  app.get('/api/autopilot', (_req, res) => {
    res.json(autopilot?.getStatus() ?? { enabled: false, available: false });
  });

  app.post('/api/autopilot', (req, res) => {
    if (!autopilot) {
      res.status(404).json({ error: 'Piloto automático no disponible en este servidor' });
      return;
    }
    if (env.AUTOPILOT_ALLOWED !== '1') {
      res.status(403).json({ error: 'Activar o desactivar el piloto requiere AUTOPILOT_ALLOWED=1 en el servidor' });
      return;
    }
    if (!checkRequest(SCHEMAS.autopilot, req, res, 'El campo enabled debe ser booleano')) return;
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') {
      res.status(400).json({ error: 'El campo enabled debe ser booleano' });
      return;
    }
    autopilot.setEnabled(enabled);
    engine.setAutopilotStatus(autopilot.getStatus());
    engine.logEvent('info', `Piloto automático ${enabled ? 'activado' : 'desactivado'} por el operador.`);
    broadcastState();
    res.json(autopilot.getStatus());
  });

  // Each manual sync bills one Routes request per corridor: optional global cooldown.
  const syncCooldownSec = opts.googleSyncCooldownSec ?? 0;
  const syncGuards = syncCooldownSec > 0 ? [cooldownGuard(syncCooldownSec)] : [];
  app.post('/api/google-traffic-sync', ...syncGuards, validate(SCHEMAS.googleTrafficSync), async (req, res) => {
    const headerKey = req.header('x-google-maps-key');
    const apiKey = headerKey || googleKey;
    if (!apiKey) {
      res.status(400).json({
        error:
          'Falta la clave de Google Maps API. Configura GOOGLE_MAPS_API_KEY en .env o envíala desde el panel.',
      });
      return;
    }

    try {
      const { applied, errors } = await syncGoogleTraffic(apiKey);
      if (applied === 0) {
        // R13: the provider's first error message, previous corridor data kept
        res.status(502).json({
          error: errors[0]
            ? `Google Routes API no devolvió datos de tráfico en vivo: ${liveRegistry.redact(errors[0].split(apiKey).join('[redacted]'))}`
            : 'Google Routes API no devolvió datos de tráfico en vivo. Verifica que Routes API esté habilitada en tu proyecto.',
          failedSegments: errors.length,
        });
        return;
      }
      res.json({ syncedSegments: applied, failedSegments: errors.length, state: engine.getState() });
    } catch (err) {
      // FEAT-008 R3: never echo a key (server or header) in a client-visible error.
      const message = (err as Error).message.split(apiKey).join('[redacted]');
      res.status(502).json({
        error: `Error conectando con Google Routes API: ${liveRegistry.redact(message)}`,
      });
    }
  });

  // Automatic live refresh (FEAT-008): every configured provider through the poller,
  // each within its own quota and backoff. Google keeps its geometry snapping.
  const autoSync = Boolean(opts.googleAutoSync) && liveRegistry.providers.length > 0;
  const googleProvider = liveRegistry.providers.find((p) => p.id === 'google');
  engine.setGoogleAutoRefresh(autoSync && googleProvider ? googleProvider.pollSec : 0, Boolean(googleKey));
  if (autoSync) {
    console.log(`Datos en vivo: ${liveRegistry.providers.map((p) => p.id).join(', ')}`);
    liveData.start();
  }

  // FEAT-007 R7: schema checks in front of the forecast routes (they keep their semantic checks).
  app.post('/api/clock', validate(SCHEMAS.clock, 'iso debe ser una fecha ISO-8601 válida'));
  app.post('/api/calendar', validate(SCHEMAS.calendarAdd, 'Evento de calendario inválido'));
  app.delete('/api/calendar/:id', validate(SCHEMAS.calendarRemove));
  app.post('/api/forecast', validate(SCHEMAS.forecastRun));
  registerForecastRoutes(app, { engine, scheduler: forecastScheduler, broadcast: () => broadcastState() });
  registerPlannerRoutes(app, {
    planner,
    schemas: SCHEMAS,
    broadcast: () => broadcastState(),
    extra: () => (autopilot ? { autopilot: autopilot.getStatus() } : {}),
  });

  // Serve built client in production
  if (opts.serveClient) {
    const clientDist = path.resolve(__dirname, '../../client');
    app.use(express.static(clientDist));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Simulation ticker: runs once per second, advancing speedMultiplier simulated seconds
  // (FEAT-007 R14, R16): drift-corrected ticks, broadcasts on their own 500 ms timer.
  const scheduler = opts.tick
    ? new Scheduler(
        () => {
          const { speedMultiplier, paused } = engine.getState();
          if (paused) return;
          for (let i = 0; i < speedMultiplier; i++) {
            engine.step(1);
            // FEAT-010: scheduled plans and the autopilot act through the gateway context.
            gateway.run({ kind: 'system' }, () => planner.tick());
            if (autopilot) {
              gateway.run({ kind: 'autopilot' }, () => autopilot.tick(engine));
              engine.setAutopilotStatus(autopilot.getStatus());
            }
          }
          planner.publish();
          if (autoForecast) forecastScheduler.afterTick();
        },
        {
          hz: 1,
          maxLagSec: 5,
          clock: opts.schedulerClock,
          broadcastMs: 500,
          broadcast: () => hub.broadcast(),
          onLag: (lagSec, dropped) => {
            const message = `Simulación retrasada ${Math.round(lagSec)} s respecto al tiempo real: se descartan ${dropped} ticks y continúa desde la hora actual.`;
            console.warn(message);
            engine.logEvent('warning', message);
          },
        }
      )
    : undefined;
  scheduler?.start();
  if (opts.maritime ?? Boolean(opts.tick)) maritime.start();

  // Body-parser failures (R8: > 16 KB → 413; malformed JSON → 400), after every route.
  app.use(bodyErrorHandler);

  // Retention housekeeping (R6 audit, R9 push, R12 Google content); timers never keep the process alive.
  const housekeeping = () => {
    try {
      audit.applyRetention(new Date(), opts.auditRetentionYears ?? 2);
    } catch (err) {
      console.error(`[audit] ${(err as Error).message}`);
    }
    pushSubscriptions.purgeExpired();
    engine.purgeExpiredGoogleContent(GOOGLE_CONTENT_MAX_AGE_MS);
  };
  if (opts.tick) {
    housekeeping();
    const t = setInterval(housekeeping, 60 * 60 * 1000);
    t.unref();
    timers.push(t);
  }
  // Periodic export (design): new records to the log in memory mode (stateless hosting), and
  // the chain head in both modes, so removing records from the end is detectable (H10-2).
  if (opts.auditExport) {
    const t = setInterval(() => {
      try {
        audit.exportToLog((line) => console.log(line));
      } catch (err) {
        console.error(`[audit] ${(err as Error).message}`);
      }
    }, 5 * 60 * 1000);
    t.unref();
    timers.push(t);
  }

  async function close(): Promise<void> {
    for (const t of timers) clearInterval(t);
    timers.length = 0;
    forecastScheduler.stop();
    planner.stop();
    liveData.stop();
    maritime.stop();
    scheduler?.stop();
    for (const client of wss.clients) client.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    if (server.listening) {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  }

  return { app, http: server, wss, hub, scheduler, planner, gateway, audit, maritime, broadcastState, close };
}

/** True when this file is the process entry (`tsx server/index.ts`, `node dist/.../index.js`). */
function isEntryModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(__filename);
  } catch {
    return false;
  }
}

// Vercel delegates citizen requests to the Express app. The standalone entry
// point also serves the operator API and its WebSocket.
const RUNTIME = Boolean(process.env.VERCEL) || isEntryModule();
const GOOGLE_SERVER_KEY =
  process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '';

const PRODUCTION = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);

/** `ACTUATION_AUTHORISATIONS` is a path to a JSON file of authorisations (R2). */
function readAuthorisationsFile(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    console.error(`[actuation] No se puede leer ACTUATION_AUTHORISATIONS: ${(err as Error).message}`);
    return undefined;
  }
}

const defaultEngine = new PalmaTrafficEngine(Boolean(GOOGLE_SERVER_KEY));
// The autopilot runs by default; AUTOPILOT_ENABLED=0 starts it switched off.
const defaultAutopilot = new Autopilot({ enabled: process.env.AUTOPILOT_ENABLED !== '0' });
defaultEngine.setAutopilotStatus(defaultAutopilot.getStatus());

const defaultServer = createServer({
  engine: defaultEngine,
  autopilot: defaultAutopilot,
  // FEAT-010 R16/R17: OPERATOR_TOKENS (role:sha256), or the legacy CONTROL_TOKEN as supervisor.
  operatorTokens: process.env.OPERATOR_TOKENS || undefined,
  controlToken: process.env.CONTROL_TOKEN || undefined,
  authRequired: PRODUCTION,
  production: PRODUCTION,
  audit: new AuditLog({ filePath: process.env.AUDIT_LOG_PATH || undefined }),
  auditExport: Boolean(process.env.VERCEL) || Boolean(process.env.AUDIT_LOG_PATH),
  auditRetentionYears: Number(process.env.AUDIT_RETENTION_YEARS ?? 2) || 2,
  pushRetentionDays: Number(process.env.PUSH_RETENTION_DAYS ?? 180) || 180,
  // ACTUATION_AUTHORISATIONS (a JSON file) is read and validated by createServer (R2).
  googleSyncCooldownSec: Number(process.env.GOOGLE_SYNC_COOLDOWN_SEC ?? 0) || 0,
  googleKey: GOOGLE_SERVER_KEY,
  tick: RUNTIME,
  googleAutoSync: RUNTIME,
  googleRefreshSec: Number(process.env.GOOGLE_TRAFFIC_REFRESH_SEC ?? 300) || 0,
  // FEAT-008: every provider configured in the environment; TomTom also needs
  // TOMTOM_ENABLED=1 (its free tier is ~2500 requests/day).
  liveProviders: createProviderRegistry(
    { ...process.env, GOOGLE_MAPS_API_KEY: GOOGLE_SERVER_KEY },
    { requireEnableFlag: ['tomtom'] }
  ),
  // FEAT-009: aisstream.io with AISSTREAM_API_KEY (AIS_PROVIDER=aisstream or empty); none = scheduled calls.
  aisProvider: createAisProvider(process.env),
  serveClient: process.env.NODE_ENV === 'production' && !process.env.VERCEL,
});

if (RUNTIME && !process.env.VERCEL) {
  const PORT = Number(process.env.PORT || 3001);
  defaultServer.http.listen(PORT, () => {
    console.log(`Proxffic API & WebSocket server listening on http://localhost:${PORT}`);
  });
}

export const app = defaultServer.app;
export default defaultServer.http;
