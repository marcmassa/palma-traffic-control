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
  res.json({ ok: true, service: 'palma-traffic-control', tick: engine.getState().tick });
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

app.post('/api/scenario', (req, res) => {
  const { scenario, speedMultiplier } = req.body as {
    scenario?: TrafficScenarioId;
    speedMultiplier?: 1 | 2 | 5;
  };
  if (
    !scenario ||
    !['morning-peak', 'cruise-port', 'rain-incident', 'night-flow'].includes(scenario)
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

  const state = engine.getState();
  const factors: Record<string, number> = {};

  try {
    // Query Google Routes API (TRAFFIC_AWARE) on primary Palma corridors
    const probeSegments = state.segments.slice(0, 4);
    await Promise.all(
      probeSegments.map(async (seg) => {
        const origin = seg.path[0];
        const dest = seg.path[seg.path.length - 1];
        const response = await fetch(
          'https://routes.googleapis.com/directions/v2:computeRoutes',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Goog-Api-Key': apiKey,
              'X-Goog-FieldMask': 'routes.duration,routes.staticDuration',
            },
            body: JSON.stringify({
              origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
              destination: { location: { latLng: { latitude: dest.lat, longitude: dest.lng } } },
              travelMode: 'DRIVE',
              routingPreference: 'TRAFFIC_AWARE',
            }),
          }
        );

        if (!response.ok) return;
        const data = (await response.json()) as {
          routes?: Array<{ duration?: string; staticDuration?: string }>;
        };
        const route = data.routes?.[0];
        if (!route?.duration || !route?.staticDuration) return;
        const liveSec = parseFloat(route.duration.replace('s', ''));
        const staticSec = parseFloat(route.staticDuration.replace('s', ''));
        if (staticSec > 0 && Number.isFinite(liveSec)) {
          factors[seg.id] = liveSec / staticSec;
        }
      })
    );

    if (Object.keys(factors).length === 0) {
      res.status(502).json({
        error:
          'Google Routes API no devolvió datos de tráfico en vivo. Verifica que Routes API esté habilitada en tu proyecto.',
      });
      return;
    }

    engine.applyGoogleDelayFactors(factors);
    broadcastState();
    res.json({ syncedSegments: Object.keys(factors).length, state: engine.getState() });
  } catch (err) {
    res.status(502).json({
      error: `Error conectando con Google Routes API: ${(err as Error).message}`,
    });
  }
});

// Serve built client in production
const clientDist = path.resolve(__dirname, '../../client');
if (process.env.NODE_ENV === 'production') {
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

server.listen(PORT, () => {
  console.log(`PalmaFlow API & WebSocket server listening on http://localhost:${PORT}`);
});
