/**
 * FEAT-007 WebSocket protocol v2 tests: init with geometry once (T14), delta
 * round trip (T15), bandwidth on the snapped reference network (T17) and slow
 * client protection (T18).
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { WebSocket } from 'ws';
import type { DynamicState, LatLng, WsMessage } from '../../shared/types.js';
import type { GoogleSegmentLive } from '../providers/googleRoutes.js';
import { createServer } from '../index.js';
import { SeededRng } from '../network/rng.js';
import { PalmaTrafficEngine } from '../trafficEngine.js';
import { CLOSE_SLOW_CLIENT, Hub, MAX_BUFFERED_BYTES, type HubSocket } from './hub.js';
import { applyPatch, composeState, diff, splitState } from './protocol.js';

/** In-memory socket: records what the hub sends; `bufferedAmount` is settable. */
export class FakeSocket implements HubSocket {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  closed?: { code?: number; reason?: string };
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
    this.readyState = 3;
  }
  messages(): WsMessage[] {
    return this.sent.map((m) => JSON.parse(m) as WsMessage);
  }
}

const roundTrip = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Real-road-like geometry for every corridor, as a Google sync would leave it. */
/** ~90 points per corridor reproduces the measured ~272 KB full state once every corridor is snapped. */
function snapAllCorridors(engine: PalmaTrafficEngine, pointsPerCorridor = 90): number {
  const live: Record<string, GoogleSegmentLive> = {};
  for (const seg of engine.getState().segments) {
    const a = seg.path[0];
    const b = seg.path[seg.path.length - 1];
    const path: LatLng[] = [];
    for (let i = 0; i < pointsPerCorridor; i++) {
      const f = i / (pointsPerCorridor - 1);
      path.push({
        lat: Number((a.lat + (b.lat - a.lat) * f + Math.sin(i) * 1e-4).toFixed(6)),
        lng: Number((a.lng + (b.lng - a.lng) * f + Math.cos(i) * 1e-4).toFixed(6)),
      });
    }
    const third = Math.floor(pointsPerCorridor / 3);
    live[seg.id] = {
      delayFactor: 1.3,
      path,
      spans: [
        { speed: 'NORMAL', path: path.slice(0, third + 1) },
        { speed: 'SLOW', path: path.slice(third, 2 * third + 1) },
        { speed: 'TRAFFIC_JAM', path: path.slice(2 * third) },
      ],
      liveDurationSec: 600,
      staticDurationSec: 420,
      distanceMeters: 5000,
    } as GoogleSegmentLive;
  }
  return engine.applyGoogleLiveData(live);
}

async function startServer(engine = new PalmaTrafficEngine(false, { now: () => 0 })) {
  const srv = createServer({ engine });
  await new Promise<void>((resolve) => srv.http.listen(0, '127.0.0.1', resolve));
  const { port } = srv.http.address() as AddressInfo;
  return { srv, engine, url: `ws://127.0.0.1:${port}/ws` };
}

function collect(ws: WebSocket) {
  const raw: string[] = [];
  const waiters: Array<() => void> = [];
  ws.on('message', (data) => {
    raw.push(String(data));
    waiters.splice(0).forEach((w) => w());
  });
  const waitFor = (n: number) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`expected ${n} messages, got ${raw.length}`)), 3000);
      const check = () => {
        if (raw.length >= n) {
          clearTimeout(timer);
          resolve();
        } else waiters.push(check);
      };
      check();
    });
  return { raw, waitFor };
}

test('R9: a v2 client first gets init with the geometry; later deltas carry no static data', async () => {
  const { srv, engine, url } = await startServer();
  try {
    const ws = new WebSocket(`${url}?v=2`);
    const legacy = new WebSocket(url);
    const v2 = collect(ws);
    const old = collect(legacy);
    await v2.waitFor(1);
    await old.waitFor(1);

    const init = JSON.parse(v2.raw[0]) as Extract<WsMessage, { type: 'init' }>;
    assert.equal(init.type, 'init');
    assert.equal(init.network.segments.length, 40);
    assert.ok(init.network.segments.every((s) => s.path.length >= 2), 'corridor geometry in init');
    assert.ok(init.network.intersections.every((n) => typeof n.name === 'string' && n.phases.length > 0));
    assert.ok(init.network.panels.length > 0);
    assert.equal(Object.keys(init.state.intersections).length, init.network.intersections.length);
    assert.equal(JSON.parse(old.raw[0]).type, 'state', 'legacy clients keep the full state');

    for (let i = 0; i < 5; i++) {
      engine.step(1);
      srv.broadcastState();
    }
    await v2.waitFor(6);
    for (const raw of v2.raw.slice(1)) {
      const msg = JSON.parse(raw) as WsMessage;
      assert.equal(msg.type, 'delta');
      assert.doesNotMatch(raw, /"(path|liveSpans|lat|lng|name|district|description|directionLabel|fromId|toId)"/, 'no static field in a delta');
    }
    const seqs = v2.raw.map((r) => (JSON.parse(r) as { seq: number }).seq);
    assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6], 'consecutive sequence numbers');
    ws.close();
    legacy.close();
  } finally {
    await srv.close();
  }
});

test('R9: a change of static data (Google snapping) sends a fresh init, not a delta', () => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  const hub = new Hub({ snapshot: () => engine.getState() });
  const socket = new FakeSocket();
  hub.add(socket, true);
  engine.step(1);
  hub.broadcast();
  snapAllCorridors(engine, 20);
  hub.broadcast();
  const types = socket.messages().map((m) => m.type);
  assert.deepEqual(types, ['init', 'delta', 'init']);
  const last = socket.messages()[2] as Extract<WsMessage, { type: 'init' }>;
  assert.equal(last.network.segments[0].path.length, 20);
});

test('R10: delta applied to the previous state equals the full state (300 ticks, random commands)', () => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0, seed: 7 });
  const rng = new SeededRng(42);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rng.next() * xs.length)];
  const modes = ['manual', 'adaptive', 'actuated', 'green-wave'] as const;
  let prev = splitState(engine.getState());
  let applied: DynamicState = roundTrip(prev.dynamic);
  for (let tick = 0; tick < 300; tick++) {
    const r = rng.next();
    const state = engine.getState();
    if (r < 0.05) engine.setMode(pick(modes));
    else if (r < 0.1) engine.updatePanel(pick(state.panels).id, { diversionPct: Math.round(rng.next() * 40) });
    else if (r < 0.13) engine.triggerBottleneckFlush(pick(state.intersections).id);
    else if (r < 0.15) engine.setPaused(rng.next() < 0.5);
    else if (r < 0.17) engine.setScenario(pick(['morning-peak', 'night-flow', 'rain-incident'] as const));
    if (r > 0.15) engine.setPaused(false);
    engine.step(1);

    const next = splitState(engine.getState());
    assert.deepEqual(next.network, prev.network, 'static network never changes here');
    const patch = roundTrip(diff(prev.dynamic, next.dynamic));
    applied = applyPatch(applied, patch);
    assert.deepEqual(applied, roundTrip(next.dynamic), `tick ${tick}: applied delta equals the full state`);
    assert.deepEqual(roundTrip(composeState(next.network, applied)), roundTrip(composeState(next.network, next.dynamic)));
    prev = next;
  }
  // The reassembled state carries every field of the engine state.
  const full = roundTrip(engine.getState());
  const composed = roundTrip(composeState(prev.network, applied));
  assert.deepEqual(Object.keys(composed).sort(), Object.keys(full).sort());
  assert.equal(composed.segments[3].path.length, full.segments[3].path.length);
  assert.equal(composed.intersections[2].phases[0].name, full.intersections[2].phases[0].name);
});

test('R12: snapped reference network, 60 s at 1× → mean WS traffic per client < 30 KB/s', (t) => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  assert.equal(snapAllCorridors(engine), 40, 'every corridor snapped');
  const fullStateBytes = Buffer.byteLength(JSON.stringify({ type: 'state', data: engine.getState() }));
  const hub = new Hub({ snapshot: () => engine.getState() });
  const v2 = new FakeSocket();
  const legacy = new FakeSocket();
  hub.add(v2, true);
  hub.add(legacy, false);
  const initBytes = Buffer.byteLength(v2.sent[0]);
  // Scheduler cadence: one tick per second, broadcasts every 500 ms.
  for (let sec = 0; sec < 60; sec++) {
    engine.step(1);
    hub.broadcast();
    hub.broadcast();
  }
  const bytes = (s: FakeSocket) => s.sent.reduce((acc, m) => acc + Buffer.byteLength(m), 0);
  const v2PerSec = bytes(v2) / 60;
  const deltaPerSec = (bytes(v2) - initBytes) / 60;
  const legacyPerSec = bytes(legacy) / 60;
  t.diagnostic(
    `full state ${Math.round(fullStateBytes / 1024)} KB · v2 ${(v2PerSec / 1024).toFixed(1)} KB/s ` +
      `(deltas ${(deltaPerSec / 1024).toFixed(1)} KB/s, init ${Math.round(initBytes / 1024)} KB) · legacy ${Math.round(legacyPerSec / 1024)} KB/s`
  );
  assert.ok(fullStateBytes > 250 * 1024, `the snapped state (${fullStateBytes} B) is as heavy as the measured ~272 KB`);
  assert.ok(v2PerSec < 30 * 1024, `v2 mean ${Math.round(v2PerSec)} B/s must stay under 30 KB/s (init included)`);
  assert.ok(v2.sent.length <= 121, 'at most one message per broadcast');
});

test('R13: a stalled client is skipped, then closed after 10 broadcasts; others are unaffected', () => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  const hub = new Hub({ snapshot: () => engine.getState() });
  const fast = new FakeSocket();
  const slow = new FakeSocket();
  const flaky = new FakeSocket();
  hub.add(fast, true);
  hub.add(slow, true);
  hub.add(flaky, true);
  slow.bufferedAmount = MAX_BUFFERED_BYTES + 1; // paused socket: > 1 MB unsent
  for (let i = 1; i <= 10; i++) {
    flaky.bufferedAmount = i <= 5 ? 2 * MAX_BUFFERED_BYTES : 0;
    engine.step(1);
    hub.broadcast();
    if (i < 10) {
      assert.equal(slow.closed, undefined, `still open after ${i} skipped broadcasts`);
      assert.equal(hub.stats(slow)?.skipped, i);
    }
  }
  assert.equal(slow.closed?.code, CLOSE_SLOW_CLIENT, 'closed after 10 consecutive skips');
  assert.equal(slow.sent.length, 1, 'only the init was ever sent');
  assert.equal(hub.size, 2);

  const fastSeqs = fast.messages().map((m) => (m as { seq: number }).seq);
  assert.deepEqual(fastSeqs, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 'fast client got every delta');
  assert.equal(flaky.closed, undefined, 'a client that drains in time stays open');
  // The flaky client's next delta covered the skipped broadcasts: its state matches.
  const [init, ...deltas] = flaky.messages() as Array<Extract<WsMessage, { type: 'init' | 'delta' }>>;
  let state = (init as Extract<WsMessage, { type: 'init' }>).state;
  for (const d of deltas) state = applyPatch(state, (d as Extract<WsMessage, { type: 'delta' }>).patch);
  assert.deepEqual(roundTrip(state), roundTrip(splitState(engine.getState()).dynamic));
});

test('design: unknown client messages are ignored, the client is closed after 20', () => {
  const engine = new PalmaTrafficEngine(false, { now: () => 0 });
  const hub = new Hub({ snapshot: () => engine.getState() });
  const socket = new FakeSocket();
  hub.add(socket, true);
  for (let i = 0; i < 19; i++) hub.handleMessage(socket, i % 2 ? 'not json' : '{"type":"hello"}');
  assert.equal(socket.closed, undefined);
  hub.handleMessage(socket, '{"type":"resync"}');
  assert.equal(socket.messages().at(-1)?.type, 'init', 'resync still answered');
  hub.handleMessage(socket, '{}');
  assert.equal(socket.closed?.code, 1008);
});
