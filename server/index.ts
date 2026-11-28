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
import { Scheduler } from './scheduler.js';
import { Hub } from './ws/hub.js';
import { Autopilot } from './planner/autopilot.js';
import { forecastDirtyMiddleware, registerForecastRoutes } from './forecast/routes.js';
import { ForecastScheduler } from './forecast/scheduler.js';
import { PalmaTrafficEngine } from './trafficEngine.js';
import { registerRoutingRoutes } from './routing/http.js';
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
  /** Sync Google live traffic at start and every `googleRefreshSec` (default false; needs `googleKey`). */
  googleAutoSync?: boolean;
  /** Auto-sync period in seconds (0 = only once at start; minimum 60 otherwise). */
  googleRefreshSec?: number;
  /** Serve the built client from dist (production, not on Vercel). */
  serveClient?: boolean;
  /** Rule-based autopilot (FEAT-006); omitted = no autopilot. */
  autopilot?: Autopilot;
  /** Scheduled inflow forecast (FEAT-005 R10); defaults to `tick`. */
  forecast?: boolean;
  /** Environment for optional features (VAPID keys); defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /**
   * Live data providers (FEAT-008), built from the environment by the bootstrap.
   * Omitted: only Google, from `googleKey`, when `googleAutoSync` is on.
   * Providers are polled only with `googleAutoSync`.
   */
  liveProviders?: ProviderRegistry;
}

export interface ProxfficServer {
  app: express.Express;
  http: http.Server;
  wss: WebSocketServer;
  /** WebSocket clients: v2 init/delta protocol and legacy full state (FEAT-007). */
  hub: Hub;
  /** Simulation ticker; present when created with `tick: true`. */
  scheduler?: Scheduler;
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
  /** Operator commands pause the autopilot for its cooldown (it never overrides them). */
  const noteManual = () => autopilot?.noteManualChange(engine.getState().tick);
  const googleKey = opts.googleKey ?? '';
  const env = opts.env ?? process.env;
  const timers: NodeJS.Timeout[] = [];

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: BODY_LIMIT }));
  // FEAT-005 R10: forecast runs off the hot path; successful operator commands mark it dirty.
  const autoForecast = opts.forecast ?? Boolean(opts.tick);
  const forecastScheduler = new ForecastScheduler({ engine });
  if (autoForecast) app.use(forecastDirtyMiddleware(() => forecastScheduler));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  // Background Web Push for the citizen view: active only with VAPID keys in the environment.
  const vapidConfig = loadVapidConfig(env);
  const pushSubscriptions = new PushSubscriptionStore();
  const announcedAdvisoryIds = new Set(engine.getState().advisories.map((a) => a.id));

  /** Wakes push subscribers when a diversion or a real jam appears. */
  function announceNewAdvisories(advisories: CitizenAdvisory[]): void {
    const fresh = findNewAdvisories(announcedAdvisoryIds, advisories);
    announcedAdvisoryIds.clear();
    for (const advisory of advisories) announcedAdvisoryIds.add(advisory.id);
    if (vapidConfig && pushSubscriptions.size > 0 && fresh.some(isNotifiable)) {
      void sendPushWakeups(pushSubscriptions, vapidConfig);
    }
  }

  // WS protocol v2 with deltas and backpressure; legacy full state without `?v=2` (FEAT-007).
  const hub = new Hub({
    snapshot: () => engine.getState(),
    onBroadcast: (state) => announceNewAdvisories(state.advisories),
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
  app.get('/api/citizen', (_req, res) => {
    const { advisories } = engine.getState();
    res.json({
      pushPublicKey: vapidConfig?.publicKey ?? null,
      advisories,
      notifications: advisories.filter(isNotifiable).map(buildAdvisoryNotification),
    });
  });

  app.get('/api/citizen/state', (_req, res) => {
    const { advisories, googleLiveSegments, googleTrafficSyncedAt, kpis, segments } = engine.getState();
    const state: CitizenTrafficState = {
      advisories,
      googleLiveSegments,
      googleTrafficSyncedAt,
      kpis: {
        activeBottlenecks: kpis.activeBottlenecks,
        avgWaitSeconds: kpis.avgWaitSeconds,
        networkSaturationPct: kpis.networkSaturationPct,
      },
      segments: segments.map(({ id, name, scope, path, currentLoadPct, travelTimeSec }) => ({
        id,
        name,
        scope,
        path,
        currentLoadPct,
        travelTimeSec,
      })),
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
    pushSubscriptions.add(endpoint);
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

  app.post('/api/google-traffic-sync', validate(SCHEMAS.googleTrafficSync), async (req, res) => {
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
            if (autopilot) {
              autopilot.tick(engine);
              engine.setAutopilotStatus(autopilot.getStatus());
            }
          }
          if (autoForecast) forecastScheduler.afterTick();
        },
        {
          hz: 1,
          maxLagSec: 5,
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

  // Body-parser failures (R8: > 16 KB → 413; malformed JSON → 400), after every route.
  app.use(bodyErrorHandler);

  async function close(): Promise<void> {
    for (const t of timers) clearInterval(t);
    timers.length = 0;
    forecastScheduler.stop();
    liveData.stop();
    scheduler?.stop();
    for (const client of wss.clients) client.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    if (server.listening) {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  }

  return { app, http: server, wss, hub, scheduler, broadcastState, close };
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

const defaultEngine = new PalmaTrafficEngine(Boolean(GOOGLE_SERVER_KEY));
// The autopilot runs by default; AUTOPILOT_ENABLED=0 starts it switched off.
const defaultAutopilot = new Autopilot({ enabled: process.env.AUTOPILOT_ENABLED !== '0' });
defaultEngine.setAutopilotStatus(defaultAutopilot.getStatus());

const defaultServer = createServer({
  engine: defaultEngine,
  autopilot: defaultAutopilot,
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
