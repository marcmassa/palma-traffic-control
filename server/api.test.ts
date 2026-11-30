/**
 * FEAT-001 HTTP + WebSocket tests (R9–R13) against an ephemeral server built
 * with `createServer()` on port 0. Google Routes API is always stubbed: these
 * tests never reach the network, whatever key `.env` holds.
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { WebSocket } from 'ws';
import type { LatLng, SimulationState } from '../shared/types.js';
import { createServer, type CreateServerOptions } from './index.js';
import { PalmaTrafficEngine } from './trafficEngine.js';

const ROUTES_HOST = 'routes.googleapis.com';
const realFetch = globalThis.fetch;

interface Running {
  base: string;
  engine: PalmaTrafficEngine;
  close(): Promise<void>;
}

async function start(opts: Partial<CreateServerOptions> = {}): Promise<Running> {
  const engine = opts.engine ?? new PalmaTrafficEngine(false);
  const srv = createServer({ ...opts, engine });
  await new Promise<void>((resolve) => srv.http.listen(0, '127.0.0.1', resolve));
  const { port } = srv.http.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, engine, close: () => srv.close() };
}

async function post(base: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await realFetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** Replaces global fetch: Google Routes calls go to `routes`, everything else is real. */
function stubGoogleFetch(
  routes: (body: Record<string, unknown>) => { status: number; json: unknown }
): { calls: number; restore(): void } {
  const counter = { calls: 0, restore: () => void (globalThis.fetch = realFetch) };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes(ROUTES_HOST)) return realFetch(input, init);
    counter.calls++;
    const { status, json } = routes(JSON.parse(String(init?.body ?? '{}')));
    return new Response(JSON.stringify(json), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return counter;
}

/** Google encoded polyline (precision 5), the inverse of `decodePolyline`. */
function encodePolyline(points: LatLng[]): string {
  let out = '';
  let prevLat = 0;
  let prevLng = 0;
  const enc = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    while (n >= 0x20) {
      out += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    out += String.fromCharCode(n + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * 1e5);
    const lng = Math.round(p.lng * 1e5);
    enc(lat - prevLat);
    enc(lng - prevLng);
    prevLat = lat;
    prevLng = lng;
  }
  return out;
}

const waypoint = (w: unknown): LatLng => {
  const ll = (w as { location: { latLng: { latitude: number; longitude: number } } }).location.latLng;
  return { lat: ll.latitude, lng: ll.longitude };
};

/** Opens a WS client and returns the first state plus a way to await later ones. */
async function connectWs(base: string) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  const queue: SimulationState[] = [];
  const waiters: Array<(s: SimulationState) => void> = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw)) as { type: string; data: SimulationState };
    if (msg.type !== 'state') return;
    const w = waiters.shift();
    if (w) w(msg.data);
    else queue.push(msg.data);
  });
  const next = () =>
    new Promise<SimulationState>((resolve, reject) => {
      const q = queue.shift();
      if (q) return resolve(q);
      const timer = setTimeout(() => reject(new Error('no state message within 3 s')), 3000);
      waiters.push((s) => {
        clearTimeout(timer);
        resolve(s);
      });
    });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return { ws, next };
}

test('R9: a WS client gets the state on connect and after an accepted command', async () => {
  const srv = await start();
  try {
    const a = await connectWs(srv.base);
    const b = await connectWs(srv.base);
    const first = await a.next();
    assert.equal(first.mode, 'manual');
    assert.equal(first.segments.length, 40);
    await b.next();

    const res = await post(srv.base, '/api/mode', { mode: 'adaptive' });
    assert.equal(res.status, 200);
    const [sa, sb] = await Promise.all([a.next(), b.next()]);
    assert.equal(sa.mode, 'adaptive', 'every open client receives the new state');
    assert.equal(sb.mode, 'adaptive');
    a.ws.close();
    b.ws.close();
  } finally {
    await srv.close();
  }
});

test('R9: the ticker broadcasts the state after each simulation tick', async () => {
  const srv = await start({ tick: true });
  try {
    const c = await connectWs(srv.base);
    const first = await c.next();
    const later = await c.next();
    assert.ok(later.tick > first.tick, 'tick advanced between broadcasts');
    c.ws.close();
  } finally {
    await srv.close();
  }
});

test('R10: unknown ids → 404, invalid mode/scenario/payload → 400, state unchanged', async () => {
  const srv = await start();
  try {
    const snapshot = JSON.stringify(srv.engine.getState());
    const node = srv.engine.getState().intersections[0];
    const cases: Array<[string, unknown, number]> = [
      ['/api/intersections/nope/timing', { phaseDurations: {} }, 404],
      ['/api/intersections/nope/flush', {}, 404],
      ['/api/panels/nope', { diversionPct: 40 }, 404],
      ['/api/mode', { mode: 'turbo' }, 400],
      ['/api/mode', {}, 400],
      ['/api/mode', { mode: 'green-wave', greenWaveCorridor: 'nowhere' }, 400],
      ['/api/scenario', { scenario: 'apocalypse' }, 400],
      ['/api/scenario', { scenario: 'night-flow', speedMultiplier: 7 }, 400],
      ['/api/sim/control', { paused: 'yes' }, 400],
      ['/api/sim/control', { speedMultiplier: 3 }, 400],
      [`/api/intersections/${node.id}/timing`, { phaseDurations: { 'not-a-phase': 30 } }, 400],
      [`/api/intersections/${node.id}/timing`, { phaseDurations: { [node.phases[0].id]: 'long' } }, 400],
      [`/api/intersections/${node.id}/timing`, { activePhaseIndex: 99 }, 400],
      [`/api/panels/${srv.engine.getState().panels[0].id}`, { diversionPct: 'all' }, 400],
    ];
    for (const [path, body, status] of cases) {
      const res = await post(srv.base, path, body);
      assert.equal(res.status, status, `${path} ${JSON.stringify(body)}`);
      assert.equal(typeof res.json.error, 'string', `${path}: JSON error message`);
      assert.ok((res.json.error as string).length > 0);
      assert.equal(JSON.stringify(srv.engine.getState()), snapshot, `${path}: state unchanged`);
    }

    // Valid commands are still accepted
    assert.equal((await post(srv.base, '/api/mode', { mode: 'green-wave', greenWaveCorridor: 'avingudes-ring' })).status, 200);
    assert.equal((await post(srv.base, '/api/scenario', { scenario: 'night-flow', speedMultiplier: 2 })).status, 200);
    assert.equal(srv.engine.getState().scenario, 'night-flow');
  } finally {
    await srv.close();
  }
});

test('R11: without a key the sync answers 400 and ticks never call Google', async () => {
  const stub = stubGoogleFetch(() => ({ status: 500, json: {} }));
  const srv = await start({ tick: true, googleAutoSync: true });
  try {
    const state = srv.engine.getState();
    assert.equal(state.serverHasGoogleKey, false);
    assert.equal(state.googleAutoRefreshSec, 0);
    const res = await post(srv.base, '/api/google-traffic-sync');
    assert.equal(res.status, 400);
    assert.equal(typeof res.json.error, 'string');

    const c = await connectWs(srv.base);
    const first = await c.next();
    const later = await c.next();
    assert.ok(later.tick > first.tick, 'the simulation runs offline');
    c.ws.close();
    assert.equal(stub.calls, 0, 'no request reached Google');
  } finally {
    stub.restore();
    await srv.close();
  }
});

test('R12: Routes responses snap every corridor and clamp the delay factor to [0.7, 2.5]', async () => {
  const srv = await start();
  const schematic = srv.engine.getSchematicPaths();
  // Corridors share endpoints, so a request is identified by all its waypoints
  const keyOf = (pts: LatLng[]) => pts.map((p) => `${p.lat},${p.lng}`).join(';');
  const byWaypoints = new Map([...schematic].map(([id, p]) => [keyOf(p), id]));
  assert.equal(byWaypoints.size, schematic.size);
  const ids = [...schematic.keys()];
  // Alternate: heavy jam (6×, clamps to 2.5), very fast (0.5×, clamps to 0.7), in range (1.5×)
  const ratioFor = (id: string) => [6, 0.5, 1.5][ids.indexOf(id) % 3];
  const snapped = new Map<string, LatLng[]>();
  const stub = stubGoogleFetch((body) => {
    const o = waypoint(body.origin);
    const d = waypoint(body.destination);
    const vias = ((body.intermediates as unknown[]) ?? []).map(waypoint);
    const id = byWaypoints.get(keyOf([o, ...vias, d])) ?? 'unknown';
    // "Real road": a dog-leg off the schematic line
    const road = [o, { lat: o.lat + 0.004, lng: d.lng }, d].map((p) => ({
      lat: Math.round(p.lat * 1e5) / 1e5,
      lng: Math.round(p.lng * 1e5) / 1e5,
    }));
    snapped.set(id, road);
    return {
      status: 200,
      json: {
        routes: [
          {
            duration: `${100 * ratioFor(id)}s`,
            staticDuration: '100s',
            distanceMeters: 1234,
            polyline: { encodedPolyline: encodePolyline(road) },
          },
        ],
      },
    };
  });
  try {
    const res = await post(srv.base, '/api/google-traffic-sync', undefined, { 'x-google-maps-key': 'test-key' });
    assert.equal(res.status, 200);
    assert.equal(res.json.syncedSegments, 40);
    assert.equal(stub.calls, 40);
    const state = srv.engine.getState();
    assert.equal(state.googleLiveSegments, 40);
    for (const seg of state.segments) {
      assert.equal(seg.snappedToRoad, true, `${seg.id} snapped`);
      const road = snapped.get(seg.id);
      assert.ok(road, `${seg.id} was requested`);
      assert.equal(seg.path.length, 3, `${seg.id} uses the Routes geometry`);
      seg.path.forEach((p, i) => {
        assert.ok(Math.abs(p.lat - road[i].lat) < 1e-6 && Math.abs(p.lng - road[i].lng) < 1e-6);
      });
      const expected = Math.min(2.5, Math.max(0.7, ratioFor(seg.id)));
      assert.ok(Math.abs((seg.googleDelayFactor ?? Number.NaN) - expected) < 1e-9, `${seg.id} factor`);
    }
    // Schematic vias stay stable for the next request
    assert.notDeepEqual(srv.engine.getSchematicPaths().get(ids[0]), state.segments[0].path);
  } finally {
    stub.restore();
    await srv.close();
  }
});

test('R12: a heavier live/free-flow ratio raises the corridor load', async () => {
  const loadsWith = async (ratio: number) => {
    const srv = await start();
    const stub = stubGoogleFetch((body) => {
      const o = waypoint(body.origin);
      const d = waypoint(body.destination);
      return {
        status: 200,
        json: {
          routes: [
            {
              duration: `${100 * ratio}s`,
              staticDuration: '100s',
              polyline: { encodedPolyline: encodePolyline([o, d]) },
            },
          ],
        },
      };
    });
    try {
      await post(srv.base, '/api/google-traffic-sync', undefined, { 'x-google-maps-key': 'test-key' });
      // Links start empty: let vehicles enter, then compare the loads under each ratio.
      for (let t = 0; t < 120; t++) srv.engine.step(1);
      return srv.engine.getState().segments.reduce((acc, s) => acc + s.currentLoadPct, 0);
    } finally {
      stub.restore();
      await srv.close();
    }
  };
  assert.ok((await loadsWith(2)) > (await loadsWith(0.8)));
});

test('R13: when every corridor fails, sync → 502 with the provider message and data kept', async () => {
  const srv = await start();
  const before = srv.engine.getState().segments;
  const message = 'API key not valid. Please pass a valid API key.';
  const stub = stubGoogleFetch(() => ({ status: 400, json: { error: { code: 400, message } } }));
  try {
    const res = await post(srv.base, '/api/google-traffic-sync', undefined, { 'x-google-maps-key': 'bad-key' });
    assert.equal(res.status, 502);
    assert.equal(typeof res.json.error, 'string');
    assert.ok((res.json.error as string).includes(message), 'carries the provider message');
    assert.equal(stub.calls, 40);
    const after = srv.engine.getState();
    assert.equal(after.googleLiveSegments, 0);
    for (const seg of after.segments) {
      const prior = before.find((s) => s.id === seg.id)!;
      assert.deepEqual(seg.path, prior.path, `${seg.id} path kept`);
      assert.equal(seg.snappedToRoad, prior.snappedToRoad);
      assert.equal(seg.googleDelayFactor, prior.googleDelayFactor);
    }
  } finally {
    stub.restore();
    await srv.close();
  }
});

test('R13: an empty Routes response for every corridor is also a 502', async () => {
  const srv = await start();
  const stub = stubGoogleFetch(() => ({ status: 200, json: {} }));
  try {
    const res = await post(srv.base, '/api/google-traffic-sync', undefined, { 'x-google-maps-key': 'k' });
    assert.equal(res.status, 502);
    assert.ok((res.json.error as string).length > 0);
    assert.ok(srv.engine.getState().segments.every((s) => !s.snappedToRoad));
  } finally {
    stub.restore();
    await srv.close();
  }
});
