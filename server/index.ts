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
import { fetchLiveNetwork } from './googleRoutes.js';
import { PalmaTrafficEngine } from './trafficEngine.js';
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

function isOneOf<T extends string>(table: Record<T, true>, value: unknown): value is T {
  return typeof value === 'string' && Object.hasOwn(table, value);
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isSpeed = (v: unknown): v is 1 | 2 | 5 => typeof v === 'number' && SPEEDS.has(v);
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Returns an error message when a timing payload is malformed for `node`, else null. */
function validateTimingPayload(body: Record<string, unknown>, node: IntersectionNode): string | null {
  const { phaseDurations, cycleOffsetSeconds, activePhaseIndex } = body;
  if (phaseDurations !== undefined) {
    if (!isPlainObject(phaseDurations)) return 'phaseDurations debe ser un objeto {faseId: segundos}';
    const phaseIds = new Set(node.phases.map((p) => p.id));
    for (const [phaseId, seconds] of Object.entries(phaseDurations)) {
      if (!phaseIds.has(phaseId)) return `Fase desconocida en ${node.id}: ${phaseId}`;
      if (!isFiniteNumber(seconds)) return `Duración inválida para la fase ${phaseId}`;
    }
  }
  if (cycleOffsetSeconds !== undefined && !isFiniteNumber(cycleOffsetSeconds)) {
    return 'cycleOffsetSeconds debe ser un número';
  }
  if (
    activePhaseIndex !== undefined &&
    !(Number.isInteger(activePhaseIndex) &&
      (activePhaseIndex as number) >= 0 &&
      (activePhaseIndex as number) < node.phases.length)
  ) {
    return 'activePhaseIndex fuera de rango';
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
  /** Environment for optional features (VAPID keys); defaults to `process.env`. */
  env?: Record<string, string | undefined>;
}

export interface ProxfficServer {
  app: express.Express;
  http: http.Server;
  wss: WebSocketServer;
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
  const { engine } = opts;
  const googleKey = opts.googleKey ?? '';
  const env = opts.env ?? process.env;
  const timers: NodeJS.Timeout[] = [];

  const app = express();
  app.use(cors());
  app.use(express.json());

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

  function broadcastState(): void {
    const state = engine.getState();
    announceNewAdvisories(state.advisories);
    const payload = JSON.stringify({ type: 'state', data: state });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  const findIntersection = (id: string) => engine.getState().intersections.find((n) => n.id === id);
  const hasPanel = (id: string) => engine.getState().panels.some((p) => p.id === id);

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'state', data: engine.getState() }));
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
    const endpoint = req.body?.endpoint;
    if (!isAllowedPushEndpoint(endpoint)) {
      res.status(400).json({ error: 'Suscripción push inválida' });
      return;
    }
    pushSubscriptions.add(endpoint);
    res.status(201).json({ ok: true });
  });

  app.delete('/api/citizen/push-subscriptions', (req, res) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint === 'string') pushSubscriptions.remove(endpoint);
    res.status(204).end();
  });

  app.post('/api/intersections/:id/timing', (req, res) => {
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
      res.status(400).json({ error: invalid });
      return;
    }
    const updated = engine.updateIntersectionTiming(req.params.id, {
      phaseDurations: body.phaseDurations as Record<string, number> | undefined,
      cycleOffsetSeconds: body.cycleOffsetSeconds as number | undefined,
      activePhaseIndex: body.activePhaseIndex as number | undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'Intersección no encontrada' });
      return;
    }
    broadcastState();
    res.json({ intersection: updated, state: engine.getState() });
  });

  app.post('/api/intersections/:id/flush', (req, res) => {
    if (!findIntersection(req.params.id)) {
      res.status(404).json({ error: 'Intersección no encontrada' });
      return;
    }
    const updated = engine.triggerBottleneckFlush(req.params.id);
    if (!updated) {
      res.status(404).json({ error: 'Intersección no encontrada' });
      return;
    }
    broadcastState();
    res.json({ intersection: updated, state: engine.getState() });
  });

  app.post('/api/mode', (req, res) => {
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
    broadcastState();
    res.json(engine.getState());
  });

  app.post('/api/panels/auto-overflow', (_req, res) => {
    const result = engine.autoOverflowPanels();
    broadcastState();
    res.json({ ...result, state: engine.getState() });
  });

  app.post('/api/panels/:id', (req, res) => {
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
    broadcastState();
    res.json({ panel: updated, state: engine.getState() });
  });

  app.post('/api/scenario', (req, res) => {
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

  app.post('/api/sim/control', (req, res) => {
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

  app.post('/api/optimize', (_req, res) => {
    const result = engine.optimizeBottlenecks();
    broadcastState();
    res.json({ ...result, state: engine.getState() });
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

  app.post('/api/google-traffic-sync', async (req, res) => {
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
            ? `Google Routes API no devolvió datos de tráfico en vivo: ${errors[0]}`
            : 'Google Routes API no devolvió datos de tráfico en vivo. Verifica que Routes API esté habilitada en tu proyecto.',
          failedSegments: errors.length,
        });
        return;
      }
      res.json({ syncedSegments: applied, failedSegments: errors.length, state: engine.getState() });
    } catch (err) {
      res.status(502).json({
        error: `Error conectando con Google Routes API: ${(err as Error).message}`,
      });
    }
  });

  // Automatic live refresh when the server owns a key (refresh 0 = only once at start)
  const autoSync = Boolean(opts.googleAutoSync && googleKey);
  const refreshSec = autoSync ? Math.max(0, Math.round(opts.googleRefreshSec ?? 300) || 0) : 0;
  engine.setGoogleAutoRefresh(refreshSec, Boolean(googleKey));
  if (autoSync) {
    const runAutoSync = () =>
      syncGoogleTraffic(googleKey)
        .then(({ applied, errors }) =>
          console.log(`Google Live: ${applied} corredores sincronizados, ${errors.length} fallos`)
        )
        .catch((err: Error) => console.warn(`Google Live sync falló: ${err.message}`));
    void runAutoSync();
    if (refreshSec > 0) {
      timers.push(setInterval(runAutoSync, Math.max(60, refreshSec) * 1000));
    }
  }

  // Serve built client in production
  if (opts.serveClient) {
    const clientDist = path.resolve(__dirname, '../../client');
    app.use(express.static(clientDist));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Simulation ticker: runs once per second, advancing speedMultiplier simulated seconds
  if (opts.tick) {
    timers.push(
      setInterval(() => {
        const { speedMultiplier, paused } = engine.getState();
        if (!paused) {
          for (let i = 0; i < speedMultiplier; i++) {
            engine.step(1);
          }
          broadcastState();
        }
      }, 1000)
    );
  }

  async function close(): Promise<void> {
    for (const t of timers) clearInterval(t);
    timers.length = 0;
    for (const client of wss.clients) client.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    if (server.listening) {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  }

  return { app, http: server, wss, broadcastState, close };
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

const defaultServer = createServer({
  engine: new PalmaTrafficEngine(Boolean(GOOGLE_SERVER_KEY)),
  googleKey: GOOGLE_SERVER_KEY,
  tick: RUNTIME,
  googleAutoSync: RUNTIME,
  googleRefreshSec: Number(process.env.GOOGLE_TRAFFIC_REFRESH_SEC ?? 300) || 0,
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
