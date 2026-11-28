import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  ControlMode,
  GreenWaveCorridorId,
  TrafficScenarioId,
} from '../shared/types.js';
import { fetchLiveNetwork } from './googleRoutes.js';
import { PalmaTrafficEngine } from './trafficEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3001);
const GOOGLE_SERVER_KEY =
  process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '';

const app = express();
app.use(cors());
app.use(express.json());

const engine = new PalmaTrafficEngine(Boolean(GOOGLE_SERVER_KEY));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcastState(): void {
  const payload = JSON.stringify({ type: 'state', data: engine.getState() });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'state', data: engine.getState() }));
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'proxffic', tick: engine.getState().tick });
});

app.get('/api/state', (_req, res) => {
  res.json(engine.getState());
});

app.post('/api/intersections/:id/timing', (req, res) => {
  const { phaseDurations, cycleOffsetSeconds, activePhaseIndex } = req.body ?? {};
  const updated = engine.updateIntersectionTiming(req.params.id, {
    phaseDurations,
    cycleOffsetSeconds,
    activePhaseIndex,
  });
  if (!updated) {
    res.status(404).json({ error: 'Intersección no encontrada' });
    return;
  }
  broadcastState();
  res.json({ intersection: updated, state: engine.getState() });
});

app.post('/api/intersections/:id/flush', (req, res) => {
  const updated = engine.triggerBottleneckFlush(req.params.id);
  if (!updated) {
    res.status(404).json({ error: 'Intersección no encontrada' });
    return;
  }
  broadcastState();
  res.json({ intersection: updated, state: engine.getState() });
});

app.post('/api/mode', (req, res) => {
  const { mode, greenWaveCorridor } = req.body as {
    mode?: ControlMode;
    greenWaveCorridor?: GreenWaveCorridorId;
  };
  if (!mode || !['manual', 'adaptive', 'green-wave'].includes(mode)) {
    res.status(400).json({ error: 'Modo de control inválido' });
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
  const { diversionPct, autoBalance, activeMessage } = req.body ?? {};
  const updated = engine.updatePanel(req.params.id, {
    diversionPct,
    autoBalance,
    activeMessage,
  });
  if (!updated) {
    res.status(404).json({ error: 'Panel PMV no encontrado' });
    return;
  }
  broadcastState();
  res.json({ panel: updated, state: engine.getState() });
});

app.post('/api/scenario', (req, res) => {
  const { scenario, speedMultiplier } = req.body as {
    scenario?: TrafficScenarioId;
    speedMultiplier?: 1 | 2 | 5;
  };
  if (
    !scenario ||
    !['morning-peak', 'cruise-port', 'rain-incident', 'weekend-beaches', 'night-flow'].includes(
      scenario
    )
  ) {
    res.status(400).json({ error: 'Escenario inválido' });
    return;
  }
  engine.setScenario(scenario, speedMultiplier);
  broadcastState();
  res.json(engine.getState());
});

app.post('/api/sim/control', (req, res) => {
  const { paused, speedMultiplier } = req.body as {
    paused?: boolean;
    speedMultiplier?: 1 | 2 | 5;
  };
  if (typeof paused === 'boolean') {
    engine.setPaused(paused);
  }
  if (speedMultiplier === 1 || speedMultiplier === 2 || speedMultiplier === 5) {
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
/** Minimum gap between Google syncs: the endpoint is public and each sync is billed per corridor. */
const GOOGLE_SYNC_COOLDOWN_MS = 60_000;
let lastSync: { at: number; result: { applied: number; errors: string[] } } | null = null;

/** Pulls live Google Routes data for every corridor; concurrent calls share one run. */
function syncGoogleTraffic(apiKey: string): Promise<{ applied: number; errors: string[] }> {
  if (!syncInFlight && lastSync && Date.now() - lastSync.at < GOOGLE_SYNC_COOLDOWN_MS) {
    return Promise.resolve(lastSync.result);
  }
  if (!syncInFlight) {
    syncInFlight = fetchLiveNetwork(apiKey, engine.getState().segments, engine.getSchematicPaths())
      .then(({ live, errors }) => {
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
  const apiKey = headerKey || GOOGLE_SERVER_KEY;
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
      res.status(502).json({
        error: `Google Routes API no devolvió datos de tráfico en vivo. Verifica que Routes API esté habilitada en tu proyecto.${
          errors[0] ? ` (${errors[0]})` : ''
        }`,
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

// Automatic live refresh when the server owns a key (GOOGLE_TRAFFIC_REFRESH_SEC=0 disables it)
const GOOGLE_REFRESH_SEC = GOOGLE_SERVER_KEY
  ? Math.max(0, Number(process.env.GOOGLE_TRAFFIC_REFRESH_SEC ?? 300) || 0)
  : 0;
engine.setGoogleAutoRefresh(GOOGLE_REFRESH_SEC, Boolean(GOOGLE_SERVER_KEY));
if (GOOGLE_SERVER_KEY) {
  const runAutoSync = () =>
    syncGoogleTraffic(GOOGLE_SERVER_KEY)
      .then(({ applied, errors }) =>
        console.log(`Google Live: ${applied} corredores sincronizados, ${errors.length} fallos`)
      )
      .catch((err: Error) => console.warn(`Google Live sync falló: ${err.message}`));
  void runAutoSync();
  if (GOOGLE_REFRESH_SEC > 0) {
    setInterval(runAutoSync, Math.max(60, GOOGLE_REFRESH_SEC) * 1000);
  }
}

// Serve built client in production
const clientDist = path.resolve(__dirname, '../../client');
if (process.env.NODE_ENV === 'production' && !process.env.VERCEL) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// Simulation ticker: runs once per second, advancing speedMultiplier simulated seconds
setInterval(() => {
  const { speedMultiplier, paused } = engine.getState();
  if (!paused) {
    for (let i = 0; i < speedMultiplier; i++) {
      engine.step(1);
    }
    broadcastState();
  }
}, 1000);

// On Vercel the platform owns the listener: the function entry (api/index.ts) exports this server.
if (!process.env.VERCEL) {
  server.listen(PORT, () => {
    console.log(`Proxffic API & WebSocket server listening on http://localhost:${PORT}`);
  });
}

export default server;
